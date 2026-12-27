//! Answers what the parts of this server ask each other ([`crate::rpc`]) from
//! [`OwnAnswers`]. The log names what nobody answers.

use std::convert::Infallible;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use bytes::Bytes;
use coc_api::v1::ListReposRequest;
use coc_api::Message;
use futures_util::stream;
use hyper::StatusCode;
use serde_json::{json, Value};

use crate::own_answers::OwnAnswers;
use crate::own_chat_activity;
use crate::proxy::json_answer;
use crate::rpc::Upstream;
use crate::services::project_service::LIST_REPOS;
use crate::services::Answer;

type Answers = State<Arc<OwnAnswers>>;

pub fn answered_by(answers: Arc<OwnAnswers>) -> Upstream {
    let app = Router::new()
        .route("/query/{name}", post(query))
        .route("/event/{name}", post(event))
        .route("/stream/{name}", post(stream))
        .route(&format!("/rpc/{LIST_REPOS}"), post(list_repos))
        .layer(DefaultBodyLimit::disable())
        .with_state(answers);
    Upstream::new(app)
}

fn read(body: &Bytes) -> Value {
    serde_json::from_slice(body).unwrap_or_default()
}

fn result(result: Value) -> Response {
    json_answer(StatusCode::OK, json!({ "result": result }).to_string()).into_response()
}

fn failed(status: StatusCode, error: &str) -> Response {
    json_answer(status, json!({ "error": error }).to_string()).into_response()
}

fn nobody(what: &str) -> Response {
    eprintln!("[coc-server] nobody answers {what}");
    failed(StatusCode::NOT_IMPLEMENTED, &format!("this server has no {what}"))
}

async fn query(State(answers): Answers, Path(name): Path<String>, body: Bytes) -> Response {
    match answers.answer(&name, &read(&body)).await {
        Some(Ok(answer)) => result(answer),
        Some(Err(error)) => {
            eprintln!("[coc-server] answering the query {name} failed: {error}");
            failed(StatusCode::INTERNAL_SERVER_ERROR, &error)
        }
        None => nobody(&format!("query {name}")),
    }
}

async fn event(State(answers): Answers, Path(name): Path<String>, body: Bytes) -> Response {
    match answers.hear(&name, &read(&body)).await {
        true => result(Value::Null),
        false => nobody(&format!("event {name}")),
    }
}

/// Which repos there are, with none of the parts a page asks for.
async fn list_repos(State(answers): Answers, body: Bytes) -> Response {
    let ListReposRequest { ids, all, .. } = match ListReposRequest::decode(body) {
        Ok(request) => request,
        Err(error) => return failed(StatusCode::BAD_REQUEST, &error.to_string()),
    };
    match answers.list_repos(ids, all).await {
        Ok(repos) => repos.encode_to_vec().into_response(),
        Err(Answer::Error(error)) => failed(error.code.status(), &error.message),
        Err(Answer::Message(message)) => message.into_response(),
    }
}

/// A stream of JSON lines.
async fn stream(State(answers): Answers, Path(name): Path<String>, body: Bytes) -> Response {
    let line = |value: Value| Ok::<_, Infallible>(value.to_string() + "\n");
    if name == "changes" {
        // A line for the changes that belong together. It ends for a reader
        // that falls behind, which then knows that it missed some.
        let lines = stream::unfold(answers.changes.follow(), move |mut changes| async move {
            let signals = changes.recv().await.ok()?;
            Some((line(json!(*signals)), changes))
        });
        return Body::from_stream(lines).into_response();
    }
    let Some(lines) = follow(&answers, &name, read(&body)) else {
        return nobody(&format!("stream {name}"));
    };
    let lines =
        stream::unfold(
            lines,
            move |mut lines| async move { Some((line(lines.recv().await?), lines)) },
        );
    Body::from_stream(lines).into_response()
}

fn follow(
    answers: &Arc<OwnAnswers>,
    name: &str,
    body: Value,
) -> Option<tokio::sync::mpsc::UnboundedReceiver<Value>> {
    match name {
        "run-task" => answers.run_task(body),
        "chat-hold" => answers.hold_chat(&body),
        "project-chat-changes" => answers.care.follow(),
        "chat-activity" => own_chat_activity::activity(answers.stores.chats.as_ref()?, &body),
        "chat-reply" => Some(own_chat_activity::replies()),
        "page-updates" | "browser-updates" => answers.browser.follow(name),
        name if name.starts_with("canvas-") => answers.canvases.as_ref()?.follow(name, &body),
        _ => None,
    }
}
