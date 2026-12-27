//! `BatchReads` through a front that has one of the services in it.

use crate::common::Front;
use serde_json::{json, Value};

const PROJECT: &str = "coc.v1.ProjectService/ListRepos";
const LIST: &str = "coc.v1.CommentService/ListComments";

/// The body of one uncompressed envelope.
fn envelope(message: &Value) -> Vec<u8> {
    let message = message.to_string().into_bytes();
    let mut out = vec![0];
    out.extend((message.len() as u32).to_be_bytes());
    out.extend(message);
    out
}

fn batch(methods: &[&str]) -> Vec<u8> {
    let reads: Vec<Value> =
        methods.iter().map(|method| json!({ "method": method, "requestJson": "{}" })).collect();
    envelope(&json!({ "reads": reads }))
}

#[tokio::test]
async fn a_batch_that_cannot_run_is_refused_here() {
    let front = Front::start("CommentService").await;
    let two = [batch(&[LIST]), batch(&[LIST])].concat();
    for (body, error) in [
        (batch(&[LIST; 65]), "a batch carries at most 64 reads (got 65)"),
        (batch(&[LIST])[..9].to_vec(), "protocol error: incomplete envelope"),
        (two, "protocol error: received extra input message for server-streaming method"),
        (envelope(&json!({ "reads": 1 })), "cannot decode field"),
    ] {
        let answer = front.batch(body).await;
        assert!(answer.contains(error), "{answer}");
    }
    // Only that read of a batch fails.
    let change = "coc.v1.CommentService/CreateComment";
    let answer = front.batch(batch(&[change])).await;
    let why = format!("{change} is not a read; a batch runs only Get* and List* calls");
    let refused = format!(r#"{{"errorCode":"invalid_argument","errorMessage":"{why}"}}"#);
    assert!(answer.contains(&refused), "{answer}");
    assert!(answer.ends_with("{}"), "{answer}");
    assert!(front.node_got().is_empty());
}

#[tokio::test]
async fn each_read_of_a_batch_is_answered_by_itself() {
    let front = Front::start("FileService").await;
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("only-here")).unwrap();
    let picker = json!({ "root": { "kind": "ROOT_KIND_SERVER" }, "path": dir.path() });
    let read = |method: &str, request: &str| json!({ "method": method, "requestJson": request });
    let list = "coc.v1.FileService/ListFiles";
    let answer = front
        .batch(envelope(&json!({ "reads": [
            read(PROJECT, "{}"),
            read(list, &picker.to_string()),
            read(list, "not json"),
        ] })))
        .await;
    assert!(answer.contains(r#"{"index":1,"responseJson":"{"#), "{answer}");
    assert!(answer.contains("only-here"), "{answer}");

    let refused = format!(
        r#"{{"index":2,"errorCode":"invalid_argument","errorMessage":"request_json for {list} is not JSON"}}"#
    );
    assert!(answer.contains(&refused), "{answer}");

    // The project list is not served here: that read fails alone.
    let missing =
        format!(r#"{{"errorCode":"unimplemented","errorMessage":"{PROJECT} is not served here"}}"#);
    assert!(answer.contains(&missing), "{answer}");
    assert!(answer.ends_with("{}"), "{answer}");
}
