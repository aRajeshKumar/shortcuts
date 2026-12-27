//! What answers the public port and the phones' ports. [`app`] is the way a
//! request takes: the calls, the plain HTTP routes, the pages and the
//! WebSockets of [`services::Registry`], and a refusal for the rest.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use auth::pairing::gate::Door;
use axum::body::Body;
use axum::extract::{FromRequest, Request, State};
use axum::middleware::{from_fn_with_state, Next};
use axum::response::{IntoResponse, Response as AxumResponse};
use axum::routing::any;
use axum::Router;
use bytes::Bytes;
use coc_native_core::ralph::json::Js;
use http_body_util::{combinators::BoxBody, BodyExt, Full, LengthLimitError, Limited};
use hyper::body::{Body as _, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tower_service::Service;

use crate::live_config::LiveConfig;
use crate::phone_ports::{decoded_path, Gate, PhoneUse};
use crate::services::Route;
use crate::{batch, calls, services, streams, web_pages, websocket};

/// Response body: the upstream's streamed body, or a short local error.
pub type ProxyBody = BoxBody<Bytes, hyper::Error>;

/// How long a body answered locally may take to arrive.
const LOCAL_BODY_TIMEOUT: Duration = Duration::from_secs(30);
/// The bytes a second that a long body may take at most.
const SLOWEST_BODY: u64 = 64 * 1024;

/// Where the server is in its start-up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Readiness {
    Starting,
    /// What it answers is known.
    Ready,
    Failed,
}

/// How long a request that arrives during start-up waits for its end.
pub const READY_WAIT: Duration = Duration::from_secs(60);

/// Hop-by-hop headers (RFC 9110 §7.6.1) a proxy never forwards.
const HOP_BY_HOP: [&str; 8] = [
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
];

struct Shared {
    ready: watch::Receiver<Readiness>,
    /// There once the server is ready.
    local: Arc<OnceLock<services::Registry>>,
    settings: Option<LiveConfig>,
    gate: Gate,
}

impl Shared {
    fn local(&self) -> &services::Registry {
        self.local.get().expect("a server that is ready knows what it answers")
    }
}

/// What answers requests, whichever port they come through: an axum app
/// ([`app`]).
#[derive(Clone)]
pub struct Front {
    app: Router,
}

/// Who sent a request, and through which phones' port.
#[derive(Clone, Copy)]
pub struct Asker {
    pub peer: SocketAddr,
    door: Option<Door>,
}

/// The headers that axum adds to an answer from elsewhere and that are wrong
/// there: the length 0 for a `HEAD` that doesn't say how long the page is, and
/// the methods of the route at that address.
#[derive(Clone)]
struct NotSaid(Vec<HeaderName>);

/// Who sent `req`, as [`Front::serve`] notes in each.
fn asker(req: &Request) -> Asker {
    *req.extensions().get().expect("every request has its sender")
}

impl Front {
    /// `settings` name the pages that may open WebSockets.
    pub fn new(
        ready: watch::Receiver<Readiness>,
        local: Arc<OnceLock<services::Registry>>,
        gate: Gate,
        settings: Option<LiveConfig>,
    ) -> Self {
        Self { app: app(Arc::new(Shared { ready, local, settings, gate })) }
    }

    /// Accept connections on `listener` until `closed`, or until the task is
    /// dropped. Connections then have `grace` to finish the request they are
    /// at, which is why this is no `axum::serve`: that one waits for them
    /// without end. `door` is the phones' port that this is; `None` for the
    /// public one.
    pub async fn serve(
        self,
        listener: TcpListener,
        door: Option<Door>,
        closed: CancellationToken,
        grace: Duration,
    ) {
        loop {
            let accepted = tokio::select! {
                biased;
                () = closed.cancelled() => return,
                accepted = listener.accept() => accepted,
            };
            let (stream, peer) = match accepted {
                Ok(accepted) => accepted,
                Err(error) => {
                    // EMFILE and friends: back off instead of spinning.
                    eprintln!("[coc-server] accept failed: {error}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
            };
            let _ = stream.set_nodelay(true);
            let app = self.app.clone();
            let asker = Asker { peer, door };
            let closed = closed.clone();
            let phone = PhoneUse::default();
            let stream = Held { io: stream, _phone: phone.clone() };
            tokio::spawn(async move {
                let service = hyper::service::service_fn(move |req: hyper::Request<Incoming>| {
                    let mut req = req.map(Body::new);
                    req.extensions_mut().insert(asker);
                    req.extensions_mut().insert(phone.clone());
                    let answer = app.clone().call(req);
                    async move {
                        let mut res = answer.await?;
                        if let Some(NotSaid(names)) = res.extensions_mut().remove() {
                            for name in names {
                                res.headers_mut().remove(name);
                            }
                        }
                        Ok::<_, Infallible>(res)
                    }
                });
                let connection = hyper::server::conn::http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .with_upgrades();
                tokio::pin!(connection);
                tokio::select! {
                    _ = connection.as_mut() => return,
                    () = closed.cancelled() => {}
                }
                connection.as_mut().graceful_shutdown();
                let _ = tokio::time::timeout(grace, connection).await;
            });
        }
    }
}

/// A connection's stream, with the phone that uses it: an upgraded connection
/// keeps the stream, so that lives as long as the connection.
struct Held<T> {
    io: T,
    _phone: PhoneUse,
}

impl<T: AsyncRead + Unpin> AsyncRead for Held<T> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl<T: AsyncWrite + Unpin> AsyncWrite for Held<T> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[std::io::IoSlice<'_>],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.io).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

/// What every request passes, outermost last: it waits until the server is
/// ready, then a phone's passes the gate, then what is for another server, a
/// live connection or a preflight is answered whatever its address, then a
/// route takes it ([`routes`]).
fn app(shared: Arc<Shared>) -> Router {
    let (ready, gate) = (shared.ready.clone(), shared.gate.clone());
    // Known once the server is ready.
    let routed: Arc<OnceLock<Router>> = Arc::default();
    let of_routes = Arc::clone(&shared);
    Router::new()
        .fallback(move |req: Request| {
            let mut routes = routed.get_or_init(|| routes(&of_routes)).clone();
            async move { routes.call(req).await }
        })
        .layer(from_fn_with_state(Arc::clone(&shared), answer_preflights))
        .layer(from_fn_with_state(Arc::clone(&shared), open_sockets))
        .layer(from_fn_with_state(shared, ask_other_servers))
        .layer(from_fn_with_state(gate, pass_gate))
        .layer(from_fn_with_state(ready, once_ready))
}

/// The routes, each a handler of its own; what has none is for [`rest`].
fn routes(shared: &Arc<Shared>) -> Router {
    let for_rest = {
        let shared = Arc::clone(shared);
        move |req: Request| rest(Arc::clone(&shared), req)
    };
    let of_services = shared.local().routes();
    of_services
        .layer(from_fn_with_state(Arc::clone(shared), no_head))
        .route("/rpc/{service}/{method}", any(call).with_state(Arc::clone(shared)))
        .method_not_allowed_fallback(for_rest.clone())
        .fallback(for_rest)
}

/// Hold a request until the server is ready.
async fn once_ready(
    State(ready): State<watch::Receiver<Readiness>>,
    req: Request,
    next: Next,
) -> AxumResponse {
    let (message, starting) = match wait_ready(ready).await {
        Readiness::Ready => return next.run(req).await,
        Readiness::Starting => ("the CoC server is still starting", true),
        Readiness::Failed => ("the CoC server failed to start", false),
    };
    drain_refused(req).await;
    let mut res = local_error(StatusCode::SERVICE_UNAVAILABLE, message);
    if starting {
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    }
    res.into_response()
}

/// Refuse what a phone may not ask.
async fn pass_gate(State(gate): State<Gate>, req: Request, next: Next) -> AxumResponse {
    let Asker { peer, door } = asker(&req);
    let phone = req.extensions().get::<PhoneUse>().cloned().unwrap_or_default();
    let upgrade = is_upgrade(req.headers());
    let refusal = gate.refusal(door, peer, req.uri(), req.headers(), upgrade, &phone);
    match refusal {
        Some(refusal) => {
            drain_refused(req).await;
            refusal.into_response()
        }
        None => next.run(req).await,
    }
}

/// Pass on what a page asks of another server.
async fn ask_other_servers(
    State(shared): State<Arc<Shared>>,
    req: Request,
    next: Next,
) -> AxumResponse {
    let Some(relay) = shared.local().relay(req.uri()) else { return next.run(req).await };
    let (head, upgrades) = (req.method() == Method::HEAD, is_upgrade(req.headers()));
    as_it_is(head, relay.answer(req, upgrades).await.into_response())
}

/// Open the live connections, or refuse them.
async fn open_sockets(State(shared): State<Arc<Shared>>, req: Request, next: Next) -> AxumResponse {
    if !is_upgrade(req.headers()) {
        return next.run(req).await;
    }
    let local = shared.local();
    let allowed = configured_websocket_origins(shared.settings.as_ref());
    let may_open = services::may_open(req.headers(), &allowed);
    if may_open {
        if let Some(accept) = local.socket(req.uri()) {
            return accept(req.map(drop)).into_response();
        }
        if websocket::is_ours(&req) {
            return websocket::accept(local.clone(), req.map(drop)).into_response();
        }
    }
    drain_refused(req).await;
    let refusal = if may_open {
        local_error(StatusCode::NOT_FOUND, "there is no such connection")
    } else {
        local_error(StatusCode::FORBIDDEN, "this page may not connect")
    };
    refusal.into_response()
}

/// Tell browsers what they may send.
async fn answer_preflights(
    State(shared): State<Arc<Shared>>,
    req: Request,
    next: Next,
) -> AxumResponse {
    let answer = shared.local().preflight(req.method(), req.uri(), req.headers());
    let Some(answer) = answer else { return next.run(req).await };
    drain_refused(req).await;
    answer.into_response()
}

/// Leave `HEAD` to [`rest`]: axum gives it to a `GET` route, and only `/mcp`
/// has it.
async fn no_head(State(shared): State<Arc<Shared>>, req: Request, next: Next) -> AxumResponse {
    match req.method() == Method::HEAD && req.uri().path() != web_pages::MCP {
        true => rest(shared, req).await,
        false => next.run(req).await,
    }
}

/// A Connect call: a plain one, a stream or a batch of reads. Its handlers
/// know nothing of HTTP (`services::Registry::register_unary`).
async fn call(State(shared): State<Arc<Shared>>, req: Request) -> AxumResponse {
    let local = shared.local();
    let (method, uri, headers) = (req.method(), req.uri(), req.headers());
    if let Some(route) = local.route(method, uri, headers) {
        let (handler, codec) = match route {
            Route::Call(handler, codec) => (handler, codec),
            Route::Refused(status) => return refuse_call(status, req).await.into_response(),
        };
        let (parts, body) = req.into_parts();
        let bytes = match read_local(body).await {
            Ok(bytes) => bytes,
            Err(refusal) => return refusal.into_response(),
        };
        let answer = match calls::unary_message(&parts.headers, bytes).await {
            Ok(message) => handler(codec, message).await,
            Err(refusal) => services::Answer::Error(refusal),
        };
        let mut res = services::respond(answer, codec, &parts.headers).await;
        for &(name, value) in services::method_headers(parts.uri.path()) {
            res.headers_mut().insert(name, HeaderValue::from_static(value));
        }
        return res.into_response();
    }
    let route = match local.route_stream(method, uri, headers) {
        Some(Route::Call(handler, codec)) => Route::Call(Some(handler), codec),
        Some(Route::Refused(status)) => Route::Refused(status),
        None => match local.route_batch(method, uri, headers) {
            Some(Route::Call((), codec)) => Route::Call(None, codec),
            Some(Route::Refused(status)) => Route::Refused(status),
            None => Route::Refused(StatusCode::NOT_FOUND),
        },
    };
    let (handler, codec) = match route {
        Route::Call(handler, codec) => (handler, codec),
        Route::Refused(status) => return refuse_call(status, req).await.into_response(),
    };
    let (parts, body) = req.into_parts();
    let bytes = match read_local(body).await {
        Ok(bytes) => bytes,
        Err(refusal) => return refusal.into_response(),
    };
    let message = calls::stream_message(&parts.headers, &bytes).await;
    let answer = match (message, handler) {
        (Ok(message), Some(handler)) => Ok(handler(codec, message)),
        (Ok(message), None) => match batch::split(local, &parts.headers, codec, message) {
            Ok(split) => return batch::run(split, &parts.headers).into_response(),
            Err(refusal) => Err(refusal),
        },
        (Err(refusal), _) => Err(refusal),
    };
    let items = answer.unwrap_or_else(|refusal| streams::refused(&refusal));
    streams::respond(items, codec, &parts.headers).into_response()
}

/// The dashboard, and the refusal of what no route has.
async fn rest(shared: Arc<Shared>, req: Request) -> AxumResponse {
    let head = req.method() == Method::HEAD;
    let answer = match shared.local().page(req.method(), req.uri()) {
        Some(mut page) => page.call(req).await.into_response(),
        None => {
            let refusal = no_such_address(&req);
            drain_refused(req).await;
            refusal.into_response()
        }
    };
    as_it_is(head, answer)
}

fn no_such_address(req: &Request) -> Response<ProxyBody> {
    let path = req.uri().path();
    if path.starts_with(services::RPC_PREFIX) {
        return services::refuse(StatusCode::NOT_FOUND, req.headers());
    }
    let (status, error) = match decoded_path(path) {
        None => (StatusCode::BAD_REQUEST, "Invalid request address".to_owned()),
        Some(path) if path.starts_with("/api/") => {
            (StatusCode::NOT_FOUND, format!("API route not found: {path}"))
        }
        Some(_) => (StatusCode::NOT_FOUND, "Not Found".to_owned()),
    };
    let mut res = json_answer(status, serde_json::json!({ "error": error }).to_string());
    let kind = HeaderValue::from_static("application/json; charset=utf-8");
    res.headers_mut().insert(header::CONTENT_TYPE, kind);
    services::add_http_cors(res.headers_mut(), req.headers());
    res.map(|body| body.map_err(|never| match never {}).boxed())
}

pub(crate) fn json_answer(status: StatusCode, body: String) -> Response<Full<Bytes>> {
    let mut res = Response::new(Full::new(body.into()));
    *res.status_mut() = status;
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res
}

/// Keep axum from adding to an answer what is wrong there ([`NotSaid`]).
fn as_it_is(head: bool, mut res: AxumResponse) -> AxumResponse {
    let mut not_said = vec![header::ALLOW];
    if head && res.body().size_hint().exact() == Some(0) {
        // A page's own handler had axum say it already.
        if res.headers().get(header::CONTENT_LENGTH).is_some_and(|length| length == "0") {
            res.headers_mut().remove(header::CONTENT_LENGTH);
        }
        not_said.push(header::CONTENT_LENGTH);
    }
    not_said.retain(|name| !res.headers().contains_key(name));
    res.extensions_mut().insert(NotSaid(not_said));
    res
}

/// A request's whole body, for a route's handler: at most
/// [`services::MAX_BODY`], or the answer that it is too large or did not arrive.
pub struct Whole(pub Bytes);

impl<S: Send + Sync> FromRequest<S> for Whole {
    type Rejection = Response<ProxyBody>;

    async fn from_request(req: Request, _: &S) -> Result<Self, Self::Rejection> {
        read_local(req.into_body()).await.map(Whole)
    }
}

/// Answer a request that is no call of the method it names.
async fn refuse_call(status: StatusCode, req: Request) -> Response<ProxyBody> {
    let headers = req.headers().clone();
    drain_refused(req).await;
    services::refuse(status, &headers)
}

/// The body of a call that may be answered here, or the answer when it is too
/// large or did not arrive whole. One that declares a long body (a recording)
/// gets more time.
async fn read_local(body: Body) -> Result<Bytes, Response<ProxyBody>> {
    let limit = services::MAX_BODY;
    let length = body.size_hint().upper().unwrap_or(limit).min(limit);
    let timeout = LOCAL_BODY_TIMEOUT + Duration::from_secs(length / SLOWEST_BODY);
    match tokio::time::timeout(timeout, Limited::new(body, limit as usize).collect()).await {
        Ok(Ok(collected)) => Ok(collected.to_bytes()),
        Ok(Err(error)) if error.is::<LengthLimitError>() => {
            Err(local_error(StatusCode::PAYLOAD_TOO_LARGE, "the request body is too large"))
        }
        _ => Err(local_error(StatusCode::BAD_REQUEST, "the request body did not arrive")),
    }
}

fn full(bytes: Bytes) -> ProxyBody {
    Full::new(bytes).map_err(|never: Infallible| match never {}).boxed()
}

/// Read and drop the body of a request that is refused, up to
/// 64 KiB. Closing a socket with unread bytes in it resets the connection on
/// macOS, and the client then loses the answer.
pub(crate) async fn drain_refused(req: Request) {
    const LIMIT: usize = 64 * 1024;
    let declared = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|length| length > LIMIT as u64) {
        return;
    }
    let body = Limited::new(req.into_body(), LIMIT).collect();
    let _ = tokio::time::timeout(Duration::from_secs(2), body).await;
}

async fn wait_ready(mut ready: watch::Receiver<Readiness>) -> Readiness {
    let state =
        tokio::time::timeout(READY_WAIT, ready.wait_for(|s| *s != Readiness::Starting)).await;
    match state {
        Ok(Ok(state)) => *state,
        Ok(Err(_)) => Readiness::Failed,
        Err(_) => Readiness::Starting,
    }
}

pub(crate) fn is_upgrade(headers: &HeaderMap) -> bool {
    headers.contains_key(header::UPGRADE)
        && headers.get_all(header::CONNECTION).iter().any(|value| {
            value.to_str().is_ok_and(|v| {
                v.split(',').any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
            })
        })
}

/// Drop hop-by-hop headers, including any the `Connection` header names.
/// `Upgrade` is one too; the upgrade path puts it back. What marks a phone's
/// request stays: a server allows more to a request without it.
pub fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|token| HeaderName::from_bytes(token.trim().as_bytes()).ok())
        .filter(|name| !services::PHONE_HEADERS.contains(&name.as_str()))
        .collect();
    for name in named {
        headers.remove(name);
    }
    for name in HOP_BY_HOP {
        headers.remove(name);
    }
    headers.remove(header::UPGRADE);
}

pub(crate) fn restore_upgrade(headers: &mut HeaderMap, protocol: Option<HeaderValue>) {
    if let Some(protocol) = protocol {
        headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
        headers.insert(header::UPGRADE, protocol);
    }
}

pub fn empty() -> ProxyBody {
    Full::new(Bytes::new()).map_err(|never: Infallible| match never {}).boxed()
}

pub fn text(body: &'static str) -> ProxyBody {
    full(Bytes::from_static(body.as_bytes()))
}

pub(crate) fn local_error(status: StatusCode, message: &str) -> Response<ProxyBody> {
    let body = format!("{{\"error\":\"{message}\"}}");
    let mut res = Response::new(Full::new(Bytes::from(body)).map_err(|n| match n {}).boxed());
    *res.status_mut() = status;
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res
}

fn configured_websocket_origins(settings: Option<&LiveConfig>) -> Vec<String> {
    let Some(snapshot) = settings.and_then(LiveConfig::snapshot) else { return Vec::new() };
    match snapshot.config.prop("serve").prop("webSocketOrigins") {
        Js::Arr(origins) => origins
            .into_iter()
            .filter_map(|origin| match origin {
                Js::Str(origin) => Some(origin),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_hop_by_hop_and_connection_named_headers() {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive, x-private"));
        headers.insert("keep-alive", HeaderValue::from_static("timeout=5"));
        headers.insert("x-private", HeaderValue::from_static("1"));
        headers.insert(header::TRANSFER_ENCODING, HeaderValue::from_static("chunked"));
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
        strip_hop_by_hop(&mut headers);
        assert_eq!(headers.len(), 1);
        assert!(headers.contains_key(header::CONTENT_TYPE));
    }

    #[test]
    fn detects_upgrade_requests() {
        let mut headers = HeaderMap::new();
        headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
        assert!(!is_upgrade(&headers));
        headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive, Upgrade"));
        assert!(is_upgrade(&headers));
    }
}
