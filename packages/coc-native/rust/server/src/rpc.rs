//! What the parts of this server ask of each other by name: queries, events
//! and streams of JSON lines ([`crate::own_answers`] answers them), and the
//! list of repos.
//!
//! A query's typed wrapper (its body, its answer's type) lives in the file
//! that uses it, not here, so a service that adds a query touches only its own
//! files; helpers several files share stay here.

use std::sync::{PoisonError, RwLock};
use std::time::Duration;

use axum::body::Body;
use axum::Router;
use bytes::{Bytes, BytesMut};
use coc_api::v1::{ListReposRequest, ListReposResponse, Repo};
use coc_api::Message;
use coc_base::errors::error_cause_message;
use coc_native_core::ralph::json::Js;
use http_body_util::BodyExt;
use hyper::header;
use hyper::{Request, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio_util::task::AbortOnDropHandle;
use tower_service::Service;

use crate::services::project_service::LIST_REPOS;

const CALL_TIMEOUT: Duration = Duration::from_secs(10);
/// For a query whose answer may take longer.
pub(crate) const SLOW_QUERY_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub enum RpcError {
    /// Connecting, sending or reading failed.
    Transport(String),
    /// The call did not finish within its time limit.
    Timeout(Duration),
    /// The server answered with a Connect error (HTTP status and its body).
    Status(StatusCode, String),
    /// The answer was not a valid message of the expected type.
    Decode(String),
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RpcError::Transport(e) => write!(f, "transport: {e}"),
            RpcError::Timeout(limit) => write!(f, "no answer within {limit:?}"),
            RpcError::Status(status, body) => write!(f, "{status}: {body}"),
            RpcError::Decode(e) => write!(f, "undecodable response: {e}"),
        }
    }
}

/// Who answers: an app with `/query/<name>`, `/event/<name>` and
/// `/stream/<name>`, which take JSON, and `/rpc/<method>`, which takes Protobuf.
/// It is called in this process, with no connection in between.
#[derive(Clone, Debug)]
pub struct Upstream(Router);

impl Upstream {
    pub fn new(app: Router) -> Self {
        Self(app)
    }

    /// One call, in a task of its own: a panic there is this call's error, and
    /// a caller that goes away ends it.
    async fn post(
        &self,
        path: &str,
        kind: &str,
        body: Vec<u8>,
    ) -> Result<Response<Body>, RpcError> {
        let request = Request::post(path)
            .header(header::CONTENT_TYPE, kind)
            .body(Body::from(body))
            .map_err(transport)?;
        let mut app = self.0.clone();
        let answer = AbortOnDropHandle::new(tokio::spawn(async move { app.call(request).await }));
        let Ok(answer) = answer.await.map_err(transport)?;
        Ok(answer)
    }

    /// [`Self::post`] for one whole answer.
    async fn ask(
        &self,
        path: &str,
        kind: &str,
        body: Vec<u8>,
        limit: Duration,
    ) -> Result<Bytes, RpcError> {
        let call = async { read(self.post(path, kind, body).await?).await };
        tokio::time::timeout(limit, call).await.map_err(|_| no_answer(limit))?
    }
}

fn transport(error: impl std::error::Error + 'static) -> RpcError {
    RpcError::Transport(with_causes(&error))
}

/// An error with its causes: a client's own text leaves out what went wrong.
pub(crate) fn with_causes(error: &(dyn std::error::Error + 'static)) -> String {
    error_cause_message(error, usize::MAX)
}

fn no_answer(limit: Duration) -> RpcError {
    RpcError::Timeout(limit)
}

/// The whole body of a successful answer.
async fn read(res: Response<Body>) -> Result<Bytes, RpcError> {
    let status = res.status();
    let body = res.into_body().collect().await.map_err(transport)?.to_bytes();
    if !status.is_success() {
        return Err(RpcError::Status(status, String::from_utf8_lossy(&body).into_owned()));
    }
    Ok(body)
}

/// One question or event; answers its result.
async fn internal_call(
    node: &Upstream,
    route: &str,
    body: &Value,
    limit: Duration,
) -> Result<Value, RpcError> {
    let body = body.to_string().into_bytes();
    let answer = node.ask(&format!("/{route}"), "application/json", body, limit).await?;
    let mut answer: Value =
        serde_json::from_slice(&answer).map_err(|e| RpcError::Decode(e.to_string()))?;
    match answer.get_mut("result") {
        Some(result) => Ok(result.take()),
        None => Err(RpcError::Decode("the answer has no result".into())),
    }
}

/// Tell the other parts that something has happened. Returns once they have
/// acted on it, and whether they did. A failure is logged here: the work it
/// reports is already done.
pub async fn send_event(node: &Upstream, name: &str, body: &Value) -> bool {
    let sent = internal_call(node, &format!("event/{name}"), body, CALL_TIMEOUT).await;
    if let Err(error) = &sent {
        eprintln!("[coc-server] the event {name} was not taken: {error}");
    }
    sent.is_ok()
}

/// Ask for something that another part knows. Ask on every request and never
/// keep the answer.
pub async fn query(node: &Upstream, name: &str, body: &Value) -> Result<Value, RpcError> {
    internal_call(node, &format!("query/{name}"), body, CALL_TIMEOUT).await
}

/// [`query`] for work that may take up to `limit`.
pub async fn query_within(
    node: &Upstream,
    name: &str,
    body: &Value,
    limit: Duration,
) -> Result<Value, RpcError> {
    internal_call(node, &format!("query/{name}"), body, limit).await
}

/// [`query`] for an answer that can take minutes.
pub async fn slow_query(node: &Upstream, name: &str, body: &Value) -> Result<Value, RpcError> {
    internal_call(node, &format!("query/{name}"), body, SLOW_QUERY_TIMEOUT).await
}

/// [`query`] for a call that changes something and must not be left in doubt: it
/// waits however long it takes, and fails only when it is refused.
pub async fn query_and_wait(node: &Upstream, name: &str, body: &Value) -> Result<Value, RpcError> {
    internal_call(node, &format!("query/{name}"), body, Duration::MAX).await
}

/// A stream of JSON lines.
pub struct Lines {
    body: Body,
    buffer: BytesMut,
}

/// Open the stream `name`. Once this answers, the other part is listening for
/// what the stream reports; dropping it ends that.
pub async fn stream(node: &Upstream, name: &str, body: &Value) -> Result<Lines, RpcError> {
    open_lines(node, name, body, CALL_TIMEOUT).await
}

/// [`stream`] for one that starts something, as [`query_and_wait`].
pub async fn stream_and_wait(node: &Upstream, name: &str, body: &Value) -> Result<Lines, RpcError> {
    open_lines(node, name, body, Duration::MAX).await
}

async fn open_lines(
    node: &Upstream,
    name: &str,
    body: &Value,
    limit: Duration,
) -> Result<Lines, RpcError> {
    let path = format!("/stream/{name}");
    let call = async {
        let res = node.post(&path, "application/json", body.to_string().into_bytes()).await?;
        if !res.status().is_success() {
            return Err(read(res).await.err().unwrap_or_else(|| no_answer(limit)));
        }
        Ok(Lines { body: res.into_body(), buffer: BytesMut::new() })
    };
    tokio::time::timeout(limit, call).await.map_err(|_| no_answer(limit))?
}

/// Set once the server stops. Its streams end with it, which is no news, and the log's last line is left to the reason the server
/// stopped (a start the user must put right says why on that line).
static STOPPING: RwLock<bool> = RwLock::new(false);

/// The server stops: from now on, a stream ends quietly and is not tried again. Once this answers, no stream logs any more.
pub fn stop_following() {
    *STOPPING.write().unwrap_or_else(PoisonError::into_inner) = true;
}

/// After a stream ended with `error`: log it, and wait `delay` before the next
/// try. There is none for a stream that nobody has, and once the server stops
/// ([`stop_following`]) neither, so then this never returns.
pub async fn before_reconnect(what: &str, error: &RpcError, delay: Duration) {
    let stopping = {
        // Held while logging, so that nothing logs after `stop_following`.
        let stopping = STOPPING.read().unwrap_or_else(PoisonError::into_inner);
        if !*stopping {
            eprintln!("[coc-server] {what} ended: {error}");
        }
        *stopping
    };
    if stopping || matches!(error, RpcError::Status(StatusCode::NOT_IMPLEMENTED, _)) {
        std::future::pending::<()>().await;
    }
    tokio::time::sleep(delay).await;
}

impl Lines {
    /// The next line. A stream has no end of its own, so its close is an
    /// error.
    pub async fn next<T: DeserializeOwned>(&mut self) -> Result<T, RpcError> {
        let line = self.line().await?;
        serde_json::from_slice(&line).map_err(|e| RpcError::Decode(e.to_string()))
    }

    /// The next line, its fields in the order they were written.
    pub async fn next_js(&mut self) -> Result<Js, RpcError> {
        let line = self.line().await?;
        let line = std::str::from_utf8(&line).ok().and_then(Js::parse);
        line.ok_or_else(|| RpcError::Decode("not a line of JSON".to_owned()))
    }

    async fn line(&mut self) -> Result<BytesMut, RpcError> {
        let closed = || RpcError::Transport("the stream closed".into());
        // How much of the buffer is known to hold no line end.
        let mut searched = 0;
        loop {
            if let Some(end) = self.buffer[searched..].iter().position(|byte| *byte == b'\n') {
                return Ok(self.buffer.split_to(searched + end + 1));
            }
            searched = self.buffer.len();
            let frame = self.body.frame().await.ok_or_else(closed)?;
            if let Ok(data) = frame.map_err(transport)?.into_data() {
                self.buffer.extend_from_slice(&data);
            }
        }
    }
}

/// [`query`] with a typed answer.
pub async fn query_as<T: DeserializeOwned>(
    node: &Upstream,
    name: &str,
    body: &Value,
) -> Result<T, RpcError> {
    let answer = query(node, name, body).await?;
    serde_json::from_value(answer).map_err(|e| RpcError::Decode(e.to_string()))
}

/// The folder of registered repo `id`, or `None` for an id that is not on the
/// list of workspaces, as a sandbox checkout's. Asked on every call and never
/// kept: a repo can move or go away at any time.
pub async fn registered_repo_root(node: &Upstream, id: &str) -> Result<Option<String>, RpcError> {
    let repo = registered_repo(node, id, false).await?;
    Ok(repo.map(|repo| repo.root_path).filter(|root| !root.is_empty()))
}

/// Workspace `id` as `ProjectService.ListRepos` names it, or `None` when it is
/// not on the list (as [`registered_repo_root`]). With `all`, the row also says
/// whether it is `virtual` and in WSL.
pub async fn registered_repo(
    node: &Upstream,
    id: &str,
    all: bool,
) -> Result<Option<Repo>, RpcError> {
    let repos = registered_repos(node, vec![id.to_owned()], all).await?;
    Ok(repos.into_iter().find(|repo| repo.id == id))
}

/// The workspaces of `ids` that are on the list, as [`registered_repo`].
pub async fn registered_repos(
    node: &Upstream,
    ids: Vec<String>,
    all: bool,
) -> Result<Vec<Repo>, RpcError> {
    let request = ListReposRequest { ids, all, ..Default::default() }.encode_to_vec();
    let path = format!("/rpc/{LIST_REPOS}");
    let body = node.ask(&path, "application/proto", request, CALL_TIMEOUT).await?;
    let answer = ListReposResponse::decode(body).map_err(|e| RpcError::Decode(e.to_string()))?;
    Ok(answer.repos)
}

#[cfg(test)]
mod tests {
    use axum::routing::post;

    use super::*;

    #[tokio::test]
    async fn a_question_that_breaks_or_takes_too_long_is_an_error_of_its_own() {
        let app = Router::new()
            .route("/query/breaks", post(|| async { panic!("broken") as StatusCode }))
            .route("/query/waits", post(std::future::pending::<()>))
            .route("/query/known", post(|| async { r#"{"result":1}"# }));
        let node = Upstream::new(app);
        let body = Value::Null;
        assert!(matches!(query(&node, "breaks", &body).await, Err(RpcError::Transport(_))));
        let limit = Duration::from_millis(20);
        let late = query_within(&node, "waits", &body, limit).await;
        assert!(matches!(late, Err(RpcError::Timeout(_))));
        assert_eq!(query(&node, "known", &body).await.unwrap(), 1);
        let nobody = query(&node, "nobody", &body).await;
        assert!(matches!(nobody, Err(RpcError::Status(StatusCode::NOT_FOUND, _))));
    }
}
