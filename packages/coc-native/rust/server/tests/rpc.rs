//! How the parts of the server ask each other (`rpc`).

use std::time::Duration;

use axum::http::{StatusCode, Uri};
use axum::Router;
use coc_server::rpc::{query, query_within, send_event, stream, RpcError, Upstream};
use serde_json::{json, Value};

/// Answers a question with its address and body.
async fn echo(uri: Uri, body: String) -> String {
    json!({ "result": [uri.path(), body] }).to_string()
}

fn answering(answer: (StatusCode, &'static str)) -> Upstream {
    Upstream::new(Router::new().fallback(move || async move { answer }))
}

async fn ask(node: &Upstream) -> Result<Value, RpcError> {
    query(node, "x", &json!({ "a": 1 })).await
}

#[tokio::test]
async fn a_question_gets_its_result() {
    let node = Upstream::new(Router::new().fallback(echo));
    assert_eq!(ask(&node).await.unwrap(), json!(["/query/x", r#"{"a":1}"#]));
    assert!(send_event(&node, "y", &json!({})).await);
}

#[tokio::test]
async fn a_refusal_comes_back_as_its_status() {
    let node = answering((StatusCode::NOT_FOUND, r#"{"error":"none"}"#));
    let Err(RpcError::Status(status, body)) = ask(&node).await else { panic!("no refusal") };
    assert_eq!((status, body.as_str()), (StatusCode::NOT_FOUND, r#"{"error":"none"}"#));
    assert!(!send_event(&node, "y", &json!({})).await);
    let refused = stream(&node, "z", &json!({})).await.err();
    assert!(matches!(refused, Some(RpcError::Status(StatusCode::NOT_FOUND, _))));
}

#[tokio::test]
async fn an_answer_without_a_result_is_rejected() {
    for text in ["{}", "no JSON"] {
        let node = answering((StatusCode::OK, text));
        assert!(matches!(ask(&node).await, Err(RpcError::Decode(_))), "{text}");
    }
}

#[tokio::test]
async fn a_panic_is_only_that_calls_error() {
    let app = Router::new()
        .route(
            "/query/x",
            axum::routing::post(|| async { std::panic::resume_unwind(Box::new(())) as () }),
        )
        .fallback(echo);
    let node = Upstream::new(app);
    assert!(matches!(ask(&node).await, Err(RpcError::Transport(_))));
    assert!(query(&node, "other", &json!({})).await.is_ok());
}

#[tokio::test]
async fn a_call_ends_at_its_limit() {
    let node = Upstream::new(Router::new().fallback(std::future::pending::<()>));
    let limit = Duration::from_millis(20);
    let late = query_within(&node, "x", &json!({}), limit).await;
    assert!(matches!(late, Err(RpcError::Timeout(after)) if after == limit));
}
