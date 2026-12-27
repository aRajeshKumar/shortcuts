//! What tests make the stores behind a [`Front`] do, by name, as the other
//! parts of the server do with their methods.

use coc_native_core::ralph::json::Js;
use coc_server::agent_tools::Tool;
use coc_server::chat_skills::Place;
use coc_server::internal::{ChannelError, ErrorCode};
use coc_server::services::sandbox_service::Context;
use coc_server::services::{skills, Answer};
use coc_server::stores::Stores;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::Front;

fn failed(error: impl std::fmt::Display) -> ChannelError {
    ChannelError::new(ErrorCode::Internal, error.to_string())
}

fn refused(error: impl std::fmt::Debug) -> ChannelError {
    ChannelError::new(ErrorCode::Internal, format!("{error:?}"))
}

fn plain(value: &Js) -> Value {
    value.stringify().map_or(Value::Null, |text| serde_json::from_str(&text).unwrap())
}

/// `{ queue, repoId, rootPath, op, args }`, the arguments as JSON text.
fn change_queue(stores: &Stores, change: &Value) -> Result<(), String> {
    let queues = stores.queue.as_ref().unwrap();
    let queue = change["queue"].as_u64().unwrap();
    let text = |key: &str| change[key].as_str().unwrap();
    let Some(Js::Arr(args)) = Js::parse(text("args")) else { panic!("no arguments: {change}") };
    queues.place(queue, text("repoId"), text("rootPath"))?;
    queues.make(queue, text("op"), &args).map(drop)
}

/// The chat agent's address: `{ token, endpoint, mcpUrl }`.
fn offer_tools(stores: &Stores, body: &Value) -> Result<Value, ChannelError> {
    let tools: Vec<Tool> = serde_json::from_value(body["tools"].clone()).unwrap();
    let (chat, turn) = (body["id"].as_str().unwrap(), body["turn"].as_str().unwrap());
    let offering = stores.agent_tools.as_ref().unwrap();
    let made = offering.offer(chat, turn, tools, &CancellationToken::new()).map_err(failed)?;
    Ok(json!({ "token": made.token, "endpoint": made.endpoint, "mcpUrl": made.mcp_url }))
}

pub async fn act(front: &Front, op: &str, body: Value) -> Result<Value, ChannelError> {
    let stores = &front.stores;
    let text = |key: &str| body[key].as_str().unwrap_or_default().to_owned();
    match op {
        "queue/apply" => {
            for change in body["ops"].as_array().unwrap() {
                change_queue(stores, change).map_err(failed)?;
            }
        }
        "agent_tools/offer" => return offer_tools(stores, &body),
        "agent_tools/end" => {
            stores.agent_tools.as_ref().unwrap().end(&text("id"), &text("turn"));
        }
        "agent_tools/run" => {
            let tools = stores.agent_tools.as_ref().unwrap();
            let (args, context) = (Js::from_value(&body["args"]), Js::from_value(&body["context"]));
            return Ok(match tools.run_shared(&text("tool"), &args, context).await {
                Ok(value) => json!({ "ok": value.stringify() }),
                Err(error) => json!({ "error": error.message }),
            });
        }
        "remote_servers/open" => {
            stores.remote_servers.as_ref().unwrap().open_here().await.map_err(failed)?;
        }
        "remote_servers/create" => {
            let servers = stores.remote_servers.as_ref().unwrap();
            let made = servers.create(Js::from_value(&body["input"])).await.map_err(refused)?;
            return Ok(json!({ "value": plain(&made) }));
        }
        "remote_servers/update" => {
            let servers = stores.remote_servers.as_ref().unwrap();
            let input = Js::from_value(&body["input"]);
            servers.update(&text("id"), input).await.map_err(refused)?;
        }
        "remote_servers/health" => {
            let servers = stores.remote_servers.as_ref().unwrap();
            servers.health(&text("id")).await.map_err(refused)?;
        }
        "chat_delivery/receive" => {
            let delivery = stores.chat_delivery.as_ref().unwrap();
            let received = delivery
                .receive_from_peer(
                    &text("workspaceId"),
                    &text("chatId"),
                    &text("receipt"),
                    &text("content"),
                )
                .await
                .map_err(failed)?;
            return Ok(json!({ "refused": received.err() }));
        }
        "chat_delivery/thread-result" => {
            let results = stores.thread_results.as_ref().unwrap();
            let part = |key: &str| Js::parse(&text(key)).unwrap();
            let outcome = results.offer(&part("report"), &part("settings")).await?;
            return Ok(plain(&outcome));
        }
        "chat_delivery/thread-results-end" => {
            let results = stores.thread_results.as_ref().unwrap();
            results.end_round(&Js::parse(&text("settings")).unwrap()).await?;
        }
        "chat_skills/pick" => {
            let place: Place = serde_json::from_value(body).unwrap();
            let picked = skills::for_chat(&front.node, place).await;
            let picked = picked.map_err(|answer| match answer {
                Answer::Error(error) => failed(error.message),
                Answer::Message(_) => panic!("not an error"),
            })?;
            return Ok(serde_json::to_value(picked).unwrap());
        }
        "language_servers/states" => {
            let servers = stores.language_servers.as_ref().unwrap();
            return servers.states(&text("repoId")).await.map(Value::from).map_err(failed);
        }
        "language_servers/retry" => {
            let servers = stores.language_servers.as_ref().unwrap();
            let retried = servers.retry(&text("repoId"), &text("sessionId")).await;
            return retried.map(Value::from).map_err(failed);
        }
        "language_servers/dispose" => {
            let servers = stores.language_servers.as_ref().unwrap();
            servers.dispose_workspace(&text("repoId")).await.map_err(failed)?;
        }
        // `{ ok? }` or `{ error }`, as the engine has it.
        "sandboxes/call" => {
            let engine = stores.sandboxes.as_ref().unwrap().engine(&text("dataDir"))?;
            let args = Js::parse(&text("args")).unwrap();
            return Ok(match engine.call(&text("op"), args).await {
                Ok(value) => json!({ "ok": plain(&value) }),
                Err(refusal) => json!({ "error": plain(&refusal.to_js()) }),
            });
        }
        "sandboxes/ask-thread" => {
            let starts = stores.thread_starts.as_ref().unwrap();
            let refused = starts.ask_first(&text("projectId"), &text("id")).await;
            return Ok(match refused.map_err(failed)? {
                Some(refused) => json!({ "status": refused.status, "message": refused.message }),
                None => json!({}),
            });
        }
        "sandboxes/release-finished" => {
            let reads = stores.sandboxes.as_ref().unwrap().reads().await?;
            return reads.release_finished().await.map(|ids| json!(ids)).map_err(refused);
        }
        "sandboxes/disk-warnings" => {
            let reads = stores.sandboxes.as_ref().unwrap().reads().await?;
            let context = Context::ask(&front.node, &Default::default()).await.map_err(refused)?;
            let free = Js::from_value(&body["freeBytes"]);
            return reads
                .disk_warnings(&context, &free)
                .await
                .map(|told| plain(&told))
                .map_err(refused);
        }
        "messaging/restore" => {
            stores.messaging.as_ref().unwrap().restore().await.map_err(failed)?;
        }
        "pull_requests/checks" => {
            let actions = stores.pull_requests.get().unwrap();
            return actions.current_checks(body).await;
        }
        "pull_requests/read-ahead" => {
            let repos = serde_json::from_value(body["repoIds"].clone()).unwrap();
            stores.pull_requests.get().unwrap().read_ahead(repos);
        }
        "sandboxes/open" => {
            stores.sandboxes.as_ref().unwrap().recover(&text("dataDir")).await.map_err(failed)?;
        }
        _ => panic!("no test acts as {op}"),
    }
    Ok(Value::Null)
}
