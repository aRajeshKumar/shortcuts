//! `ServerService.BatchReads`.
//!
//! The dashboard sends reads that start together as one batch. As in coc-api's
//! `batch-reads.ts`, each answer is sent as soon as it is ready, tagged with
//! its index, whatever the order. A read that is not served here fails alone.

use std::sync::Arc;

use bytes::Bytes;
use coc_api::v1::{BatchRead, BatchReadsRequest, BatchReadsResponse};
use coc_native_core::transcripts::json::Json;
use hyper::header::HeaderMap;
use hyper::Response;
use tokio::task::JoinSet;

use crate::proxy::ProxyBody;
use crate::services::{self, Answer, Code, Codec, ConnectError, Handler, Registry};
use crate::streams::{self, Out, END_STREAM};

pub const METHOD: &str = "coc.v1.ServerService/BatchReads";
/// coc-api's `MAX_BATCH_READS`.
const MAX_READS: usize = 64;

/// A batch's reads, each with its index in the client's request.
pub struct Split {
    codec: Codec,
    reads: Vec<(u32, Handler, BatchRead)>,
    /// Calls that a batch may not run, or that nothing answers.
    refused: Vec<(u32, ConnectError)>,
}

/// The reads in `message`.
pub fn split(
    registry: &Registry,
    headers: &HeaderMap,
    codec: Codec,
    message: Bytes,
) -> Result<Split, ConnectError> {
    let request: BatchReadsRequest = services::decode(codec, message)?;
    let count = request.reads.len();
    if count > MAX_READS {
        let why = format!("a batch carries at most {MAX_READS} reads (got {count})");
        return Err(ConnectError::new(Code::InvalidArgument, why));
    }
    let mut split = Split { codec, reads: Vec::new(), refused: Vec::new() };
    for (index, read) in (0..).zip(request.reads) {
        let method = &read.method;
        let handler = registry.handler_for(method, headers);
        let (code, why) = match handler {
            Some(handler) if is_read(method) => {
                split.reads.push((index, handler, read));
                continue;
            }
            None if registry.stream(method).is_none() => {
                (Code::Unimplemented, format!("{method} is not served here"))
            }
            _ => {
                let why = format!("{method} is not a read; a batch runs only Get* and List* calls");
                (Code::InvalidArgument, why)
            }
        };
        split.refused.push((index, ConnectError::new(code, why)));
    }
    Ok(split)
}

/// coc-api's `READ_NAME`: `Get` or `List`, then a capital.
fn is_read(method: &str) -> bool {
    let name = method.rsplit('/').next().unwrap_or(method);
    let rest = name.strip_prefix("Get").or_else(|| name.strip_prefix("List"));
    rest.is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_uppercase()))
}

/// Run a split batch, for a request with these headers.
pub fn run(split: Split, headers: &HeaderMap) -> Response<ProxyBody> {
    let (out, res) = Out::open(streams::content_type(split.codec), headers);
    let batch = Arc::new(Batch { codec: split.codec, out });
    tokio::spawn(async move {
        let mut reads = JoinSet::new();
        for (index, refusal) in split.refused {
            let batch = Arc::clone(&batch);
            reads.spawn(async move { batch.refuse(index, refusal).await });
        }
        for (index, handler, read) in split.reads {
            let batch = Arc::clone(&batch);
            reads.spawn(async move { batch.answer(index, handler, read).await });
        }
        let mut end = Bytes::from_static(b"{}");
        loop {
            tokio::select! {
                read = reads.join_next() => match read {
                    Some(Ok(())) => {}
                    Some(Err(_)) => end = streams::end(Code::Internal, "a read of the batch failed"),
                    None => break,
                },
                // The client is gone: dropping the set ends every read.
                () = batch.out.closed() => return,
            }
        }
        batch.out.message(END_STREAM, end).await;
    });
    res
}

struct Batch {
    codec: Codec,
    out: Out,
}

impl Batch {
    async fn answer(&self, index: u32, handler: Handler, read: BatchRead) {
        // Blank text is an empty request.
        let blank = read.request_json.trim().is_empty();
        if !blank && Json::parse(&read.request_json).is_none() {
            let why = format!("request_json for {} is not JSON", read.method);
            return self.refuse(index, ConnectError::new(Code::InvalidArgument, why)).await;
        }
        let body = if blank { "{}".to_owned() } else { read.request_json };
        match handler(Codec::Json, body.into()).await {
            Answer::Message(bytes) => {
                let response_json = String::from_utf8_lossy(&bytes).into_owned();
                self.send(&BatchReadsResponse { index, response_json, ..Default::default() }).await;
            }
            Answer::Error(error) => self.refuse(index, error).await,
        }
    }

    /// Tell the client that one of its reads failed.
    async fn refuse(&self, index: u32, error: ConnectError) {
        let answer = BatchReadsResponse {
            index,
            error_code: error.code.as_str().to_owned(),
            error_message: error.message,
            ..Default::default()
        };
        self.send(&answer).await;
    }

    async fn send(&self, answer: &BatchReadsResponse) {
        self.out.message(0, services::encode(self.codec, answer)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_that_nobody_answers_fails_alone() {
        let read = BatchRead { method: "coc.v1.Nope/GetIt".into(), ..Default::default() };
        let asked = services::encode(Codec::Json, &BatchReadsRequest { reads: vec![read] });
        let split = split(&Registry::default(), &HeaderMap::new(), Codec::Json, asked).unwrap();
        let (index, error) = &split.refused[0];
        assert_eq!((*index, error.code), (0, Code::Unimplemented));
        assert_eq!(error.message, "coc.v1.Nope/GetIt is not served here");
    }

    #[test]
    fn only_get_and_list_are_reads() {
        for method in ["coc.v1.GitService/GetOperation", "coc.v1.FileService/ListFiles"] {
            assert!(is_read(method), "{method}");
        }
        for method in ["coc.v1.GitService/Compare", "coc.v1.X/Getaway", "coc.v1.X/List", ""] {
            assert!(!is_read(method), "{method}");
        }
    }
}
