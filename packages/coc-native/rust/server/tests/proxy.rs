//! The way of a request through the front: bodies, streams, keep-alive,
//! lengths, refused upgrades and the wait for the server's start.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use crate::common::{self, front_of, front_when};
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use coc_server::proxy::{Readiness, Whole};
use coc_server::services::Registry;
use futures_util::stream;
use http_body_util::BodyExt;
use hyper::body::Incoming;
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch, Notify};

const STEP: Duration = Duration::from_secs(10);

/// `/api/echo` answers a body with itself, and `/api/stream` sends one chunk,
/// waits for `release`, then sends the last one.
fn registry(release: Arc<Notify>) -> Registry {
    let mut registry = Registry::default();
    registry.serve(Method::POST, "/api/echo", |Whole(body): Whole| async move { body }, ());
    let two_chunks = |State(release): State<Arc<Notify>>| async move {
        chunks(stream::unfold(0, move |sent| {
            let release = Arc::clone(&release);
            async move {
                match sent {
                    0 => Some((Bytes::from_static(b"first;"), 1)),
                    1 => {
                        release.notified().await;
                        Some((Bytes::from_static(b"last"), 2))
                    }
                    _ => None,
                }
            }
        }))
    };
    registry.serve(Method::GET, "/api/stream", two_chunks, release);
    registry
}

fn chunks(chunks: impl stream::Stream<Item = Bytes> + Send + 'static) -> Body {
    use futures_util::StreamExt;
    Body::from_stream(chunks.map(Ok::<_, Infallible>))
}

async fn front() -> SocketAddr {
    front_of(registry(Arc::default())).await
}

type Sender = hyper::client::conn::http1::SendRequest<Body>;

async fn connect(addr: SocketAddr) -> Sender {
    let stream = TcpStream::connect(addr).await.unwrap();
    let (sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.unwrap();
    tokio::spawn(conn);
    sender
}

async fn text(res: hyper::Response<Incoming>) -> String {
    String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap()
}

fn post(path: &str, body: Body) -> Request<Body> {
    Request::post(path).header("host", "front.example:4000").body(body).unwrap()
}

#[tokio::test]
async fn bodies_and_keep_alive() {
    let mut sender = connect(front().await).await;
    for i in 0..3 {
        let payload = format!("{{\"n\":{i}}}").repeat(1000);
        sender.ready().await.unwrap();
        let sent = post("/api/echo", Body::from(payload.clone()));
        let res = sender.send_request(sent).await.unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(text(res).await, payload, "request {i}");
    }
}

#[tokio::test]
async fn streamed_request_body() {
    let mut sender = connect(front().await).await;
    let (tx, rx) = mpsc::channel::<Bytes>(4);
    let parts = stream::unfold(rx, |mut rx| async move { Some((rx.recv().await?, rx)) });
    let sent = post("/api/echo", chunks(parts));
    let pending = tokio::spawn(async move { sender.send_request(sent).await });
    for part in ["one,", "two,", "three"] {
        tx.send(Bytes::from(part)).await.unwrap();
    }
    drop(tx);
    let res = tokio::time::timeout(STEP, pending).await.unwrap().unwrap().unwrap();
    assert_eq!(text(res).await, "one,two,three");
}

#[tokio::test]
async fn streaming_response_arrives_chunk_by_chunk() {
    let release = Arc::new(Notify::new());
    let mut sender = connect(front_of(registry(Arc::clone(&release))).await).await;
    let asked = Request::get("/api/stream").header("host", "h").body(Body::empty()).unwrap();
    let res = tokio::time::timeout(STEP, sender.send_request(asked)).await.unwrap().unwrap();
    let mut body = res.into_body();
    // The last chunk is held until this one has been seen, so a front that
    // buffers times out here.
    let first = tokio::time::timeout(STEP, body.frame()).await.expect("first chunk before the end");
    assert_eq!(first.unwrap().unwrap().into_data().unwrap(), "first;");
    release.notify_one();
    let rest = tokio::time::timeout(STEP, body.collect()).await.unwrap().unwrap().to_bytes();
    assert_eq!(rest, "last");
}

async fn read_head(stream: &mut TcpStream) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let n = tokio::time::timeout(STEP, stream.read(&mut byte)).await.unwrap().unwrap();
        assert_eq!(n, 1, "connection closed inside the response head");
        head.push(byte[0]);
    }
    String::from_utf8(head).unwrap().to_ascii_lowercase()
}

#[tokio::test]
async fn an_unknown_upgrade_is_refused() {
    let addr = front().await;
    for (origin, status) in [("", "404"), ("Origin: https://other.example\r\n", "403")] {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let ask = format!(
            "GET /ws HTTP/1.1\r\nHost: x\r\n{origin}Connection: Upgrade\r\n\
             Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: k\r\n\r\n"
        );
        stream.write_all(ask.as_bytes()).await.unwrap();
        let head = read_head(&mut stream).await;
        assert!(head.starts_with(&format!("http/1.1 {status}")), "{head}");
    }
}

#[tokio::test]
async fn head_answers_have_the_length_they_say() {
    let mut registry = Registry::default();
    let page = |uri: Uri| async move {
        let answer: Response = match uri.path() {
            "/long" => [(header::CONTENT_LENGTH, "5")].into_response(),
            "/same" => (StatusCode::NOT_MODIFIED, [(header::ETAG, "x")]).into_response(),
            "/none" => StatusCode::NO_CONTENT.into_response(),
            _ => ().into_response(),
        };
        answer
    };
    registry.serve_pages(page, ());
    let addr = front_of(registry).await;
    for (path, length) in
        [("/unsaid", None), ("/long", Some("5")), ("/same", None), ("/none", None)]
    {
        let mut sender = connect(addr).await;
        let asked = Request::head(path).header("host", "h").body(Body::empty()).unwrap();
        let res = sender.send_request(asked).await.unwrap();
        let said = res.headers().get("content-length").map(|v| v.to_str().unwrap());
        assert_eq!(said, length, "{path}");
    }
}

#[tokio::test]
async fn requests_wait_for_readiness() {
    let (tx, ready) = watch::channel(Readiness::Starting);
    let addr = front_when(ready, registry(Arc::default()), None).await;
    let mut sender = connect(addr).await;
    let pending =
        tokio::spawn(async move { sender.send_request(post("/api/echo", "early".into())).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!pending.is_finished(), "held while the server starts");
    tx.send(Readiness::Ready).unwrap();
    let res = tokio::time::timeout(STEP, pending).await.unwrap().unwrap().unwrap();
    assert_eq!((res.status(), text(res).await.as_str()), (StatusCode::OK, "early"));
}

#[tokio::test]
async fn failed_start_is_503() {
    let (tx, ready) = watch::channel(Readiness::Starting);
    let addr = common::front_when(ready, Registry::default(), None).await;
    tx.send(Readiness::Failed).unwrap();
    let mut sender = connect(addr).await;
    let res = sender.send_request(post("/api/echo", Body::empty())).await.unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
}
