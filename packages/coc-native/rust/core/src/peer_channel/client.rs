//! PeerService calls to a peer at a base URL (`http://127.0.0.1:<port>` for a
//! tunnel or SSH forward, or a remote's own URL), with `coc-api` messages in
//! Connect's binary format. Answers are asked for packed with gzip, as the
//! line to another computer may be slow. Requests go packed too, to a peer
//! that has packed an answer to this one, which shows that it reads gzip: so
//! the answers of a peer that dials in (`Answer`) and its events (`Deliver`)
//! cross packed as well.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use bytes::Bytes;
use reqwest::header::{HeaderValue, ACCEPT_ENCODING, CONTENT_ENCODING};

use coc_api::v1::{
    PeerServiceAckRequest, PeerServiceAckResponse, PeerServiceAnswerRequest,
    PeerServiceAnswerResponse, PeerServiceDeliverRequest, PeerServiceDeliverResponse,
    PeerServiceFetchRequest, PeerServiceFetchResponse, PeerServicePutRequest,
    PeerServicePutResponse, PeerServiceStreamRequest, PeerServiceStreamResponse,
};
use coc_api::Message;

use super::wire::{self, ConnectError, Decoder, Frame};

const SERVICE_PATH: &str = "/rpc/coc.v1.PeerService";
const UNARY_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CallError {
    /// The peer has no PeerService (an older CoC).
    Unimplemented,
    /// The peer answered with a Connect error.
    Status(ConnectError),
    /// Connecting, sending or reading failed.
    Transport(String),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CallError::Unimplemented => write!(f, "the peer has no event channel (older CoC)"),
            CallError::Status(e) => write!(f, "{}: {}", e.code, e.message),
            CallError::Transport(e) => write!(f, "{e}"),
        }
    }
}

fn status_error(status: reqwest::StatusCode, body: &[u8]) -> CallError {
    match wire::parse_error(body) {
        Some(e) if e.code == "unimplemented" => CallError::Unimplemented,
        Some(e) => CallError::Status(e),
        // A server without the route answers its own 404 page.
        None if status == reqwest::StatusCode::NOT_FOUND => CallError::Unimplemented,
        None => CallError::Transport(format!("HTTP {status}")),
    }
}

#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    /// Per peer (base URL) that packed an answer, whether it reads packed
    /// requests: false once it refused one.
    packs: Arc<Mutex<HashMap<String, bool>>>,
}

impl Default for Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Client {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self { http, packs: Arc::default() }
    }

    fn url(base: &str, method: &str) -> String {
        format!("{}{SERVICE_PATH}/{method}", base.trim_end_matches('/'))
    }

    async fn unary<Req: Message, Res: Message + Default>(
        &self,
        base: &str,
        method: &str,
        req: &Req,
    ) -> Result<Res, CallError> {
        let (body, packed) = self.pack(base, req.encode_to_vec()).await;
        let (status, res) = match packed {
            None => self.send(base, method, body, false).await?,
            Some(packed) => match self.send(base, method, packed, true).await? {
                // A peer that packs its answers but does not read packed
                // requests: the same request once more, as it is.
                (status, res) if !status.is_success() && self.refused_packing(base, &res) => {
                    self.send(base, method, body, false).await?
                }
                sent => sent,
            },
        };
        if !status.is_success() {
            return Err(status_error(status, &res));
        }
        Res::decode(res).map_err(|e| CallError::Transport(format!("undecodable answer: {e}")))
    }

    /// `body`, and the same packed when `base` reads gzip and that is smaller.
    async fn pack(&self, base: &str, body: Vec<u8>) -> (Vec<u8>, Option<Vec<u8>>) {
        if body.len() < wire::PACK_MIN_BYTES || self.packs.lock().get(key(base)) != Some(&true) {
            return (body, None);
        }
        let shown = body.clone();
        let packed = tokio::task::spawn_blocking(move || wire::gzip(&shown)).await;
        let packed = packed.ok().and_then(Result::ok).filter(|packed| packed.len() < body.len());
        (body, packed)
    }

    /// Whether `base` refused a packed request, after which it gets none.
    fn refused_packing(&self, base: &str, answer: &[u8]) -> bool {
        let refused = wire::parse_error(answer)
            .is_some_and(|e| e.code == "unimplemented" && e.message.contains("compression"));
        if refused {
            self.packs.lock().insert(key(base).to_owned(), false);
        }
        refused
    }

    /// One unary call: its status and unpacked answer. A packed answer shows
    /// that `base` reads packed requests.
    async fn send(
        &self,
        base: &str,
        method: &str,
        body: Vec<u8>,
        packed: bool,
    ) -> Result<(reqwest::StatusCode, Bytes), CallError> {
        let mut asked = self
            .http
            .post(Self::url(base, method))
            .header("content-type", "application/proto")
            .header("connect-protocol-version", "1")
            .header(ACCEPT_ENCODING, wire::GZIP)
            .timeout(UNARY_TIMEOUT);
        if packed {
            asked = asked.header(CONTENT_ENCODING, wire::GZIP);
        }
        let res = asked.body(body).send().await.map_err(|e| CallError::Transport(e.to_string()))?;
        self.learn(base, res.headers(), CONTENT_ENCODING.as_str());
        let status = res.status();
        let body = unpacked(res).await.map_err(CallError::Transport)?;
        Ok((status, body))
    }

    /// Notes that `base` reads gzip when its answer came packed (`header`).
    fn learn(&self, base: &str, headers: &reqwest::header::HeaderMap, header: &str) {
        let packed = headers.get(header).and_then(|name| name.to_str().ok());
        if packed.is_some_and(|name| name.trim().eq_ignore_ascii_case(wire::GZIP)) {
            self.packs.lock().entry(key(base).to_owned()).or_insert(true);
        }
    }

    pub async fn deliver(
        &self,
        base: &str,
        req: &PeerServiceDeliverRequest,
    ) -> Result<PeerServiceDeliverResponse, CallError> {
        self.unary(base, "Deliver", req).await
    }

    pub async fn ack(&self, base: &str, req: &PeerServiceAckRequest) -> Result<(), CallError> {
        self.unary::<_, PeerServiceAckResponse>(base, "Ack", req).await.map(|_| ())
    }

    pub async fn fetch(
        &self,
        base: &str,
        req: &PeerServiceFetchRequest,
    ) -> Result<PeerServiceFetchResponse, CallError> {
        self.unary(base, "Fetch", req).await
    }

    pub async fn put(
        &self,
        base: &str,
        req: &PeerServicePutRequest,
    ) -> Result<PeerServicePutResponse, CallError> {
        self.unary(base, "Put", req).await
    }

    /// Answer a request `base` sent on its stream.
    pub async fn answer(
        &self,
        base: &str,
        req: &PeerServiceAnswerRequest,
    ) -> Result<(), CallError> {
        self.unary::<_, PeerServiceAnswerResponse>(base, "Answer", req).await.map(|_| ())
    }

    /// Open the stream of events `base` keeps for this server.
    pub async fn stream(
        &self,
        base: &str,
        req: &PeerServiceStreamRequest,
    ) -> Result<EventStream, CallError> {
        let res = self
            .http
            .post(Self::url(base, "Stream"))
            .header("content-type", "application/connect+proto")
            .header("connect-protocol-version", "1")
            // Each message packed on its own: none waits for the next.
            .header("connect-accept-encoding", wire::GZIP)
            .body(wire::envelope(&req.encode_to_vec()))
            .send()
            .await
            .map_err(|e| CallError::Transport(e.to_string()))?;
        let status = res.status();
        if !status.is_success() {
            let body = unpacked(res).await.unwrap_or_default();
            return Err(status_error(status, &body));
        }
        // Its messages are packed: it reads packed requests, as answers to them.
        self.learn(base, res.headers(), "connect-content-encoding");
        Ok(EventStream { res, decoder: Decoder::default(), ended: false })
    }
}

/// A peer as the client keeps what it knows of it.
fn key(base: &str) -> &str {
    base.trim_end_matches('/')
}

/// The body of another CoC server's answer, unpacked when it came packed
/// (asked for with `accept-encoding: gzip`).
pub async fn unpacked(res: reqwest::Response) -> Result<Bytes, String> {
    let encoding = res.headers().get(CONTENT_ENCODING).cloned();
    unpack(encoding.as_ref(), res.bytes().await.map_err(|e| e.to_string())?)
}

/// `body` as it was before the server packed it as `encoding`
/// (its `content-encoding`).
pub fn unpack(encoding: Option<&HeaderValue>, body: Bytes) -> Result<Bytes, String> {
    match encoding.map(|name| name.to_str().unwrap_or_default().trim()) {
        None | Some("") | Some("identity") => Ok(body),
        Some(name) if name.eq_ignore_ascii_case(wire::GZIP) => {
            wire::gunzip(&body, wire::MAX_UNPACKED).map(Bytes::from)
        }
        Some(name) => Err(format!("an answer packed as \"{name}\", which was not asked for")),
    }
}

/// An open `PeerService.Stream`.
pub struct EventStream {
    res: reqwest::Response,
    decoder: Decoder,
    ended: bool,
}

impl EventStream {
    /// The next item; `Ok(None)` when the stream ended cleanly.
    pub async fn next(&mut self) -> Result<Option<PeerServiceStreamResponse>, CallError> {
        loop {
            if self.ended {
                return Ok(None);
            }
            match self.decoder.next_frame().map_err(CallError::Transport)? {
                Some(Frame::Message(bytes)) => {
                    return PeerServiceStreamResponse::decode(bytes)
                        .map(Some)
                        .map_err(|e| CallError::Transport(format!("undecodable event: {e}")));
                }
                Some(Frame::End(error)) => {
                    self.ended = true;
                    return match error {
                        None => Ok(None),
                        Some(e) if e.code == "unimplemented" => Err(CallError::Unimplemented),
                        Some(e) => Err(CallError::Status(e)),
                    };
                }
                None => {}
            }
            match self.res.chunk().await.map_err(|e| CallError::Transport(e.to_string()))? {
                Some(chunk) => self.decoder.push(&chunk),
                None => {
                    return Err(CallError::Transport("the stream closed without an end".into()))
                }
            }
        }
    }
}
