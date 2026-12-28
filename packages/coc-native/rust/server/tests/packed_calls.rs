//! What a coc-server asks of another CoC server comes back packed with gzip
//! and is read as it was: a whole answer, and each message of a stream on
//! its own, so that none is held back. Its requests go packed to a server
//! that packed an answer to it, so the answers of a server that dials in
//! (`Answer`) cross packed too.

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::response::Response;
use coc_api::v1::peer_service_stream_response::Item;
use coc_api::v1::{
    PeerEvent, PeerEventResult, PeerServiceAnswerRequest, PeerServiceDeliverRequest,
    PeerServiceDeliverResponse, PeerServiceStreamRequest, PeerServiceStreamResponse,
};
use coc_api::Message;
use coc_native_core::peer_channel::client::Client;
use coc_server::streams::Out;

const STEP: Duration = Duration::from_secs(5);

type Seen = Arc<Mutex<Vec<String>>>;

fn gzip(data: &[u8]) -> Vec<u8> {
    let mut packer = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    packer.write_all(data).unwrap();
    packer.finish().unwrap()
}

fn gunzip(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(data).read_to_end(&mut out).unwrap();
    out
}

/// A long answer, as a listing of many sandboxes is.
fn long() -> String {
    r#"{"sandboxes":[{"id":"sb1","status":"parked"}]}"#.repeat(200)
}

fn event(payload: String) -> PeerEvent {
    PeerEvent {
        id: "e1".into(),
        r#type: "rpc.call".into(),
        payload_json: payload,
        ..Default::default()
    }
}

fn delivered(payload: String) -> PeerServiceDeliverRequest {
    PeerServiceDeliverRequest {
        from: "here".into(),
        events: vec![event(payload)],
        to: "there".into(),
    }
}

/// The other server: it notes how each call came and what it read, packs its
/// answers, and its stream sends one event and stays open. One that
/// `refuses` packed requests answers them as a server that cannot read them.
async fn far(refuses: bool) -> (String, Seen) {
    let seen = Seen::default();
    let noted = seen.clone();
    let app = axum::Router::new().fallback(move |req: Request| {
        let noted = noted.clone();
        async move {
            // Owned, so that no borrow of the request lives across an await.
            let headers = req.headers().clone();
            let header = |name: &str| {
                let value = headers.get(name).and_then(|value| value.to_str().ok());
                value.unwrap_or("-").to_owned()
            };
            let (accepts, packed) = (header("accept-encoding"), header("content-encoding"));
            let method = req.uri().path().rsplit('/').next().unwrap_or_default().to_owned();
            if method == "Stream" {
                noted.lock().unwrap().push(format!("Stream {}", header("connect-accept-encoding")));
                // As coc-server's own streams send their messages.
                let (out, answer) = Out::open("application/connect+proto", &headers);
                tokio::spawn(async move {
                    let item = PeerServiceStreamResponse { item: Some(Item::Event(event(long()))) };
                    out.message(0, Bytes::from(item.encode_to_vec())).await;
                    // Open until the asker leaves.
                    out.closed().await;
                });
                return answer;
            }
            if refuses && packed == "gzip" {
                noted.lock().unwrap().push(format!("{method} refused"));
                let why = r#"{"code":"unimplemented","message":"unknown compression \"gzip\": supported encodings are "}"#;
                let answer = Response::builder().status(404).header("content-type", "application/json");
                return answer.body(Body::from(why)).unwrap();
            }
            let body = axum::body::to_bytes(req.into_body(), usize::MAX).await.unwrap();
            let body = if packed == "gzip" { gunzip(&body) } else { body.to_vec() };
            let answer = match method.as_str() {
                "Deliver" => {
                    let asked = PeerServiceDeliverRequest::decode(body.as_slice()).unwrap();
                    let read: usize = asked.events.iter().map(|event| event.payload_json.len()).sum();
                    noted.lock().unwrap().push(format!("Deliver {accepts} {packed} {read}"));
                    let results = asked.events.into_iter().map(|event| PeerEventResult {
                        id: event.id,
                        accepted: true,
                        result_json: long(),
                        error: String::new(),
                    });
                    PeerServiceDeliverResponse { results: results.collect() }.encode_to_vec()
                }
                "Answer" => {
                    let asked = PeerServiceAnswerRequest::decode(body.as_slice()).unwrap();
                    let read = asked.result.map_or(0, |result| result.result_json.len());
                    noted.lock().unwrap().push(format!("Answer {packed} {read}"));
                    vec![]
                }
                _ => return Response::builder().status(404).body(Body::empty()).unwrap(),
            };
            Response::builder()
                .header("content-type", "application/proto")
                .header("content-encoding", "gzip")
                .body(Body::from(gzip(&answer)))
                .unwrap()
        }
    });
    let address = crate::common::serve(app).await;
    (format!("http://{address}"), seen)
}

fn notes(seen: &Seen) -> Vec<String> {
    std::mem::take(&mut *seen.lock().unwrap())
}

#[tokio::test]
async fn a_far_server_is_asked_for_gzip_and_its_packed_answer_is_read() {
    let (url, seen) = far(false).await;
    let answer = Client::new().deliver(&url, &delivered(String::new())).await.unwrap();
    assert_eq!(answer.results.len(), 1);
    assert_eq!(answer.results[0].id, "e1");
    assert_eq!(answer.results[0].result_json, long());
    assert_eq!(notes(&seen), ["Deliver gzip - 0"]);
}

/// Requests go plain until the server has packed an answer; then large ones
/// go packed and are read right, small ones as they are.
#[tokio::test]
async fn requests_go_packed_once_the_server_packed_an_answer() {
    let (url, seen) = far(false).await;
    let client = Client::new();
    let size = long().len();
    client.deliver(&url, &delivered(long())).await.unwrap();
    client.deliver(&url, &delivered(long())).await.unwrap();
    client.deliver(&url, &delivered("{}".into())).await.unwrap();
    let first = format!("Deliver gzip - {size}");
    let packed = format!("Deliver gzip gzip {size}");
    assert_eq!(notes(&seen), [first, packed, "Deliver gzip - 2".to_owned()]);
}

/// A server that dials in hears this one's requests on the stream it holds
/// open, and answers each with `Answer`: packed, once the stream showed that
/// this one reads gzip.
#[tokio::test]
async fn the_answers_of_a_server_that_dials_in_go_packed() {
    let (url, seen) = far(false).await;
    let client = Client::new();
    let asked =
        PeerServiceStreamRequest { peer: "there".into(), to: "here".into(), ..Default::default() };
    let mut stream = client.stream(&url, &asked).await.unwrap();
    tokio::time::timeout(STEP, stream.next()).await.unwrap().unwrap().unwrap();
    let result = PeerEventResult {
        id: "r1".into(),
        accepted: true,
        result_json: long(),
        error: String::new(),
    };
    let answer =
        PeerServiceAnswerRequest { from: "there".into(), result: Some(result), to: "here".into() };
    client.answer(&url, &answer).await.unwrap();
    assert_eq!(notes(&seen), ["Stream gzip".to_owned(), format!("Answer gzip {}", long().len())]);
}

/// A server that packs its answers but cannot read packed requests gets the
/// request again as it is, and no packed one after.
#[tokio::test]
async fn a_server_that_refuses_packed_requests_gets_them_plain() {
    let (url, seen) = far(true).await;
    let client = Client::new();
    let size = long().len();
    client.deliver(&url, &delivered(String::new())).await.unwrap();
    let answer = client.deliver(&url, &delivered(long())).await.unwrap();
    assert_eq!(answer.results[0].result_json, long());
    client.deliver(&url, &delivered(long())).await.unwrap();
    let plain = format!("Deliver gzip - {size}");
    let expected = ["Deliver gzip - 0".to_owned(), "Deliver refused".into(), plain.clone(), plain];
    assert_eq!(notes(&seen), expected);
}

#[tokio::test]
async fn a_streams_first_event_arrives_at_once_and_packed() {
    let (url, seen) = far(false).await;
    let asked =
        PeerServiceStreamRequest { peer: "here".into(), to: "there".into(), ..Default::default() };
    let mut stream = Client::new().stream(&url, &asked).await.unwrap();
    // The stream stays open: the event comes before any end.
    let first = tokio::time::timeout(STEP, stream.next()).await.unwrap().unwrap().unwrap();
    let Some(Item::Event(event)) = first.item else { panic!("not an event") };
    assert_eq!(event.payload_json, long());
    assert_eq!(notes(&seen), ["Stream gzip"]);

    // It came packed, as one message of its own.
    let raw = reqwest::Client::new()
        .post(format!("{url}/rpc/coc.v1.PeerService/Stream"))
        .header("connect-accept-encoding", "gzip")
        .body(Vec::<u8>::new());
    let mut raw = raw.send().await.unwrap();
    assert_eq!(raw.headers()["connect-content-encoding"], "gzip");
    let mut head = Vec::new();
    while head.len() < 5 {
        let chunk = tokio::time::timeout(STEP, raw.chunk()).await.unwrap().unwrap().unwrap();
        head.extend_from_slice(&chunk);
    }
    assert_eq!(head[0], 1, "the message is flagged packed");
    let length = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    assert!(length < long().len() / 4, "{length}");
}
