//! The tools for the machines of a project, and what else they change here: other
//! servers are asked over the event channel, and the rest of the server is asked
//! nothing. What an agent reads is recorded in coc's
//! `test/conformance/rust-front-agent-machines.conformance.test.ts`.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::common;
use crate::common::remote::Remote;
use crate::common::{Answers, Front};
use base64::prelude::{Engine, BASE64_STANDARD};
use coc_api::v1::PeerEvent;
use coc_native_core::chat_tools::thread_resolve::ThreadResolveRequests;
use coc_native_core::peer_channel::{HandleFuture, Inbound, Options, Peer, PeerChannel};
use coc_native_core::store::process_ops::{insert_process_json, register_workspace_json};
use coc_server::agent_tools::{AgentTools, Machines};
use coc_server::chat_database::ChatDatabase;
use coc_server::peer_links::PeerLinks;
use coc_server::remote_servers::RemoteServers;
use coc_server::sandboxes::Sandboxes;
use coc_server::stores::Stores;
use coc_server::workspace_directory::{Directory, Failed, Waits};
use serde_json::{json, Value};

/// The other server: `GetSandboxCapacity` is one an older CoC does not take.
struct There;

impl Inbound for There {
    fn handle(&self, _: &str, event: PeerEvent) -> HandleFuture {
        assert_eq!(event.r#type, "rpc.call");
        let call: Value = serde_json::from_str(&event.payload_json).unwrap();
        let body = BASE64_STANDARD.decode(call["body"].as_str().unwrap()).unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        let method = call["path"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
        let git = json!({ "isGitRepo": true, "branch": "main", "dirty": true });
        let (status, answer) = match method.as_str() {
            "ListRepos" if body["git"] == true => {
                (200, json!({ "repos": [{ "id": "far", "git": git }] }))
            }
            "ListRepos" => (
                200,
                json!({ "repos": [
                    { "id": "far", "name": "Far", "isGitRepo": true },
                    { "id": "group-f", "name": "Project", "virtual": true },
                ] }),
            ),
            "GetChat" => (
                200,
                json!({ "chat": {
                    "id": body["id"], "metadata": { "workspaceId": body["workspaceId"] },
                    "detail": { "customTitle": "Remote conversation", "status": "completed" },
                } }),
            ),
            "ListMessages" => (200, json!({ "messages": [], "totalTurns": 0 })),
            "GetProject" => {
                (200, json!({ "project": { "repos": [{ "id": "far" }], "projectChatId": "c1" } }))
            }
            "GetSandbox" => {
                let check = json!({ "running": [{ "chatId": "c2", "title": "Busy" }] });
                (200, json!({ "sandbox": { "id": "sb1" }, "closeCheck": check }))
            }
            "UpdateSandbox" => {
                let parked = json!({ "id": "sb1", "state": "SANDBOX_STATE_PARKED" });
                assert_eq!(body, json!({ "sandbox": parked, "updateMask": "state" }));
                (
                    200,
                    json!({ "sandbox": { "id": "sb1", "title": "S", "state": "SANDBOX_STATE_PARKED" } }),
                )
            }
            "DeleteSandbox" => {
                (412, json!({ "code": "failed_precondition", "message": "still running" }))
            }
            _ => {
                let why = format!("{method} cannot be called from another server");
                return Box::pin(async move { Err(why) });
            }
        };
        let body = BASE64_STANDARD.encode(answer.to_string());
        let answer = json!({ "status": status, "header": {}, "trailer": {}, "body": body });
        Box::pin(async move { Ok(Some(answer.to_string())) })
    }
}

struct Server {
    front: Front,
    chats: ChatDatabase,
    data: tempfile::TempDir,
    links: PeerLinks,
    servers: RemoteServers,
}

async fn start() -> Server {
    let data = tempfile::tempdir().unwrap();
    let chats = ChatDatabase::default();
    chats.open(data.path().to_str().unwrap()).unwrap();
    let links = PeerLinks::default();
    links.open_at("here", None, Some(Duration::from_millis(200))).unwrap();
    let machines = Machines {
        sandboxes: Some(Sandboxes::new(chats.clone())),
        servers: Some(RemoteServers::new(chats.clone(), Default::default())),
        peers: Some(links.clone()),
        ..Default::default()
    };
    let tools = AgentTools::new(
        chats.clone(),
        Default::default(),
        None,
        Default::default(),
        Default::default(),
    )
    .with_machines(machines.clone());
    let stores = Stores {
        chats: Some(chats.clone()),
        agent_tools: Some(tools),
        sandboxes: machines.sandboxes,
        remote_servers: machines.servers,
        peer_channel: machines.peers,
        ..Stores::default()
    };
    let rules = json!({ "exclusiveWriter": true, "serverIds": [] });
    let answers = Answers::from([("project-rules", rules.into())]);
    let servers = stores.remote_servers.clone().unwrap();
    let front = Front::start_with("ChatService", stores, answers, None).await;
    Server { front, chats, data, links, servers }
}

impl Server {
    async fn call(&self, name: &str, context: Value, args: Value) -> Value {
        let answer = self.call_result(name, context, args).await;
        let text = answer["content"][0]["text"].as_str().unwrap();
        serde_json::from_str(text).unwrap_or_else(|_| json!(text))
    }

    async fn call_result(&self, name: &str, context: Value, args: Value) -> Value {
        let tool = json!({
            "name": name, "description": name, "inputSchema": { "type": "object" },
            "context": context,
        });
        let body = json!({ "id": "c", "turn": "t", "tools": [tool] });
        let made = self.front.store("agent_tools/offer", body).await["result"].clone();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let sent = client
            .post(format!("{}/call", made["endpoint"].as_str().unwrap()))
            .bearer_auth(made["token"].as_str().unwrap())
            .body(json!({ "name": name, "arguments": args }).to_string())
            .send()
            .await
            .unwrap();
        serde_json::from_str(&sent.text().await.unwrap()).unwrap()
    }

    /// The operations the rest of the server was asked for by the tools.
    fn asked_node(&self) -> usize {
        let got = self.front.node_got();
        got.iter().filter(|(path, _)| path.ends_with("/query/agent-tool-op")).count()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn conversation_addresses_from_another_server_require_an_exact_local_owner() {
    let server = start().await;
    let database = server.chats.get().unwrap();
    for workspace in ["ws-here", "ws-other"] {
        let row = json!({ "id": workspace, "name": workspace, "rootPath": "" });
        register_workspace_json(&database, &row.to_string()).unwrap();
    }
    let chat = json!({
        "id": "chat-here", "type": "chat", "title": "Local conversation",
        "promptPreview": "Local conversation", "status": "completed",
        "startTime": "2026-01-01T00:00:00.000Z",
        "metadata": { "type": "chat", "workspaceId": "ws-here" },
    });
    let turns = json!([{
        "role": "user", "content": "Exact local transcript", "turnIndex": 0,
        "timestamp": "2026-01-01T00:00:00.000Z", "timeline": [],
    }]);
    insert_process_json(&database, &chat.to_string(), &turns.to_string()).unwrap();
    let kept_chat = json!({
        "id": "chat-kept", "type": "chat", "title": "Kept conversation",
        "promptPreview": "Kept conversation", "status": "completed",
        "startTime": "2026-01-01T00:00:00.000Z",
        "metadata": { "type": "chat", "workspaceId": "ws-closed" },
    });
    insert_process_json(&database, &kept_chat.to_string(), &turns.to_string()).unwrap();
    let context = json!({ "can": {
            "process": true, "turns": true, "remoteTurns": true,
            "recent": true, "summaries": true, "remoteSummaries": true, "search": true,
        } });
    // Both a foreign saved id and our durable identity can name this chat.
    for owner in ["foreign-saved-id", "here"] {
        let workspace = format!("remote:{owner}:ws-here");
        let args = json!({ "workspaceId": workspace, "processId": "chat-here" });
        let read = server.call("get_conversation", context.clone(), args).await;
        assert_eq!(read["returnedTurns"], 1, "{read}");
        assert!(read["transcript"].as_str().unwrap().contains("Exact local transcript"));

        for extra in
            [json!({ "title": "Local conversation" }), json!({}), json!({ "query": "Exact" })]
        {
            let mut args = extra;
            args["workspaceId"] = json!(workspace);
            let found = server.call("search_conversations", context.clone(), args).await;
            assert_eq!(found["results"][0]["processId"], "chat-here", "{found}");
        }
    }
    let kept = server
        .call(
            "get_conversation",
            context.clone(),
            json!({ "workspaceId": "remote:foreign-saved-id:ws-closed", "processId": "chat-kept" }),
        )
        .await;
    assert_eq!(kept["returnedTurns"], 1, "{kept}");
    assert!(kept["transcript"].as_str().unwrap().contains("Exact local transcript"));
    for (workspace, chat) in [
        ("ws-missing", "chat-missing"),
        ("ws-missing", "chat-here"),
        ("ws-other", "chat-here"),
        ("ws-here", "chat-missing"),
        ("ws-closed", "chat-here"),
    ] {
        let args = json!({
            "workspaceId": format!("remote:foreign-saved-id:{workspace}"), "processId": chat,
        });
        let refused = server.call_result("get_conversation", context.clone(), args).await;
        assert_eq!(refused["isError"], true, "{refused}");
        assert!(
            refused["content"][0]["text"].as_str().unwrap().contains("another CoC server"),
            "{refused}"
        );
    }
    let refused = server
        .call_result(
            "search_conversations",
            context.clone(),
            json!({ "title": "Local", "workspaceId": "remote:foreign-saved-id:ws-missing" }),
        )
        .await;
    assert_eq!(refused["isError"], true, "{refused}");
    assert!(
        refused["content"][0]["text"].as_str().unwrap().contains("another CoC server"),
        "{refused}"
    );

    let unavailable = server
        .call(
            "get_conversation",
            json!({ "can": { "process": true, "turns": true } }),
            json!({ "workspaceId": "remote:foreign-saved-id:ws-here", "processId": "chat-here" }),
        )
        .await;
    assert_eq!(unavailable["returnedTurns"], 0, "{unavailable}");
    assert_eq!(server.asked_node(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_known_unreachable_conversation_server_never_falls_back_to_local_data() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let input = json!({ "input": {
            "kind": "url", "label": "Known server",
            "url": format!("http://127.0.0.1:{}", remote.port),
        } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap();
    let database = server.chats.get().unwrap();
    register_workspace_json(
        &database,
        &json!({ "id": "ws-here", "name": "Here", "rootPath": "" }).to_string(),
    )
    .unwrap();
    let chat = json!({
        "id": "chat-here", "type": "chat", "status": "completed",
        "startTime": "2026-01-01T00:00:00.000Z",
        "metadata": { "type": "chat", "workspaceId": "ws-here" },
    });
    insert_process_json(&database, &chat.to_string(), "[]").unwrap();
    // The health endpoint answered, but no event channel can answer chat reads.
    for owner in [id, "there"] {
        let result = server
            .call(
                "get_conversation",
                json!({ "can": { "process": true, "turns": true, "remoteTurns": true } }),
                json!({
                    "workspaceId": format!("remote:{owner}:ws-here"), "processId": "chat-here",
                }),
            )
            .await;
        assert_eq!(
            result["note"], "Remote conversation is unavailable (host offline or unreachable).",
            "{result}"
        );
    }
    assert_eq!(server.asked_node(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn other_servers_are_asked_over_the_event_channel_only() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id =
        added["result"]["value"]["id"].as_str().unwrap_or_else(|| panic!("{added}")).to_owned();

    // Not linked yet: the server is listed as away, with nothing known of it.
    let listed = server.call("list_workspaces", json!({}), json!({})).await;
    assert_eq!(
        listed["servers"][1],
        json!({ "server": "Far box", "serverKind": "url", "online": false })
    );

    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let other = PeerChannel::open(options, Arc::new(There)).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut linked = false;
    for _ in 0..500 {
        linked = server
            .links
            .request(
                "there",
                "rpc.call",
                &json!({ "path": "/x/None", "body": "e30=" }).to_string(),
                Duration::from_secs(1),
            )
            .await
            .is_err_and(|error| error.contains("None cannot be called"));
        if linked {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(linked);

    let listed = server.call("list_workspaces", json!({}), json!({})).await;
    let row = |n: usize| listed["workspaces"][n].clone();
    assert_eq!(row(0)["id"], format!("remote:{id}:far"), "{listed}");
    assert_eq!(row(0)["git"], json!({ "state": "dirty", "branch": "main" }));
    assert_eq!(row(1)["members"], json!([{ "id": format!("remote:{id}:far"), "name": "Far" }]));

    // A third server can use the owner's identity, not this server's saved id.
    let read = server
        .call(
            "get_conversation",
            json!({ "can": { "process": true, "turns": true, "remoteTurns": true } }),
            json!({ "workspaceId": "remote:there:far", "processId": "remote-chat" }),
        )
        .await;
    assert_eq!(read["title"], "Remote conversation", "{read}");
    assert!(read["note"].is_null(), "{read}");

    let servers =
        server.call("list_remote_servers", json!({ "serverName": "Mine" }), json!({})).await;
    assert_eq!(servers["servers"][0]["name"], "Mine");
    let older = "Sandbox status unavailable: Far box runs an older CoC that cannot take calls from this server. Update CoC on Far box.";
    assert_eq!(servers["servers"][1]["error"], older);

    let sandbox = |action: &str| json!({ "server": id, "action": action, "sandbox": "sb1" });
    let refused = server.call("manage_sandbox", json!({}), sandbox("delete")).await;
    assert_eq!(refused["blockers"]["running"], json!([{ "chatId": "c2", "title": "Busy" }]));
    assert!(refused["refused"].as_str().unwrap().contains("pass force: true"), "{refused}");
    let mut forced = sandbox("delete");
    forced["force"] = json!(true);
    let forced = server.call("manage_sandbox", json!({}), forced).await;
    assert_eq!(forced, json!({ "error": "still running" }));
    let closed = server.call("manage_sandbox", json!({}), sandbox("close")).await;
    assert_eq!(closed["sandbox"]["state"], "parked", "{closed}");

    // The link of a server reached by URL has nothing to reconnect.
    let args = json!({ "server": id, "action": "reconnect" });
    let link = server.call("update_remote_server", json!({}), args).await;
    assert!(link["error"].as_str().unwrap().contains("is reached by URL"), "{link}");
    assert_eq!(server.asked_node(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_registered_repo_joins_the_project_and_only_a_new_one_needs_the_card() {
    let server = start().await;
    let database = server.chats.get().unwrap();
    for id in ["ws-a", "ws-b"] {
        let repo = json!({ "id": id, "name": id, "rootPath": server.data.path().join(id), "remoteUrl": format!("https://github.com/o/{id}") });
        register_workspace_json(&database, &repo.to_string()).unwrap();
    }
    let file = |id: &str| server.data.path().join("repos").join(id).join("group.json");
    for (id, members) in [("group-p", json!([])), ("group-q", json!(["ws-b"]))] {
        std::fs::create_dir_all(file(id).parent().unwrap()).unwrap();
        std::fs::write(file(id), json!({ "name": id, "members": members }).to_string()).unwrap();
        let project = json!({ "id": id, "name": id, "rootPath": "", "virtual": true });
        register_workspace_json(&database, &project.to_string()).unwrap();
    }
    let context = json!({ "projectId": "group-p", "processId": "c", "can": { "ask": true } });
    let add = |args: Value| server.call("add_project_repo", context.clone(), args);

    let added =
        add(json!({ "workspaceId": "ws-a", "readOnly": true, "description": "Read me" })).await;
    assert_eq!(added["status"], "added", "{added}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(file("group-p")).unwrap()).unwrap();
    assert_eq!(saved["members"], json!(["ws-a"]));
    assert_eq!(saved["readOnlyMembers"], json!(["ws-a"]), "{saved}");
    assert_eq!(saved["descriptions"], json!({ "ws-a": "Read me" }));
    // One writer per repo is on, and another project writes this one.
    let taken = add(json!({ "workspaceId": "ws-b" })).await;
    assert!(
        taken["error"].as_str().unwrap().contains("Another project has write access"),
        "{taken}"
    );
    assert_eq!(server.asked_node(), 0);

    add(json!({ "url": "https://github.com/o/new" })).await;
    assert_eq!(server.asked_node(), 1, "the card is the rest of the server's to post");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_asks_to_be_resolved_and_takes_it_back() {
    let server = start().await;
    let requests = ThreadResolveRequests::new(server.chats.get().unwrap()).unwrap();
    let context = json!({ "processId": "c", "ownThread": true });
    let asked = server.call("set_thread_resolved", context.clone(), json!({})).await;
    assert_eq!(asked["resolved"], "pending");
    assert!(requests.cancel("c").unwrap());
    server.call("set_thread_resolved", context.clone(), json!({})).await;
    let back = server.call("set_thread_resolved", context, json!({ "resolved": false })).await;
    assert_eq!(back["resolved"], "cancelled");
    assert!(!requests.cancel("c").unwrap());
    assert_eq!(server.asked_node(), 0);
}

/// Another server's chats: `c1` runs until it is stopped; `c2` is done; a
/// stop of `c3` gets no answer, and `c3` keeps running.
#[derive(Default)]
struct Chats(std::sync::Mutex<Vec<String>>);

impl Inbound for Chats {
    fn handle(&self, _: &str, event: PeerEvent) -> HandleFuture {
        let call: Value = serde_json::from_str(&event.payload_json).unwrap();
        let body = BASE64_STANDARD.decode(call["body"].as_str().unwrap()).unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        let method = call["path"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
        let stopped = self.0.lock().unwrap().clone();
        let id = body["id"].as_str().unwrap_or_default().to_owned();
        let (status, answer) = match method.as_str() {
            "GetServer" => (
                200,
                json!({ "server": { "features": { "autoAgentProviderRoutingEnabled": true } } }),
            ),
            "ListExtensions" => {
                assert_eq!(body, json!({ "kinds": ["EXTENSION_KIND_PROVIDER"] }));
                let on = json!({ "id": "provider:copilot", "enabled": true, "agentProvider": { "available": true } });
                let off = json!({ "id": "provider:claude", "enabled": true, "agentProvider": { "available": false } });
                let disabled = json!({ "id": "provider:codex", "enabled": false, "agentProvider": { "available": true } });
                (200, json!({ "extensions": [on, off, disabled] }))
            }
            "CreateChat" if body["task"]["payload"]["prompt"] == "refuse" => {
                (400, json!({ "code": "invalid_argument", "message": "bad task" }))
            }
            "CreateChat" => (200, json!({ "chat": { "id": "queue_t9", "queue": { "id": "t9" } } })),
            "CreateAutomation" if body["ralph"]["capabilities"].is_object() => {
                (200, json!({ "ralph": { "capabilities": { "version": 1, "grilling": false } } }))
            }
            "CreateAutomation" => {
                assert_eq!(body["ralph"]["launch"]["repoId"], "ws1");
                (200, json!({ "ralph": { "chatId": "r1", "sessionId": "s1" } }))
            }
            "GetExtension" => {
                assert_eq!(body["id"], "provider:codex");
                let tiers = json!({ "high": { "model": "gpt-x", "effort": "high" } });
                (200, json!({ "extension": { "agentProvider": { "effortTiers": tiers } } }))
            }
            "SendMessage" if body["text"] == "lost" => {
                return Box::pin(async { Err("no answer in time".to_owned()) });
            }
            "SendMessage" if body["text"] == "ended" => {
                let error = json!({ "code": "failed_precondition", "message": "ended" });
                let body = BASE64_STANDARD.encode(error.to_string());
                let header = json!({ "coc-http-status": "410" });
                let answer =
                    json!({ "status": 400, "header": header, "trailer": {}, "body": body });
                return Box::pin(async move { Ok(Some(answer.to_string())) });
            }
            "SendMessage" => {
                assert_eq!(body["deliveryOnly"], true);
                assert!(body["idempotencyKey"].as_str().is_some_and(|key| key.len() == 36));
                self.0.lock().unwrap().push(format!("sent {}", body["options"]));
                let delivery =
                    json!({ "processId": body["chatId"], "turnIndex": 3, "delivery": "queued" });
                (200, json!({ "delivery": delivery }))
            }
            "ListRepos" => {
                (200, json!({ "repos": [{ "id": "ws1", "name": "far", "isGitRepo": true }] }))
            }
            "ListChats" => {
                assert_eq!(body["allWorkspaces"], true);
                let detail = |title: &str| {
                    json!({ "workspaceId": body["workspaceId"], "status": "completed",
                    "type": "chat", "promptPreview": "p", "generatedTitle": title })
                };
                let chats = json!([
                    { "id": "c1", "createdAt": "2026-12-24T06:00:00Z", "detail": detail("Fix it") },
                    { "id": "c2", "createdAt": "2026-12-24T06:00:01.5Z", "archived": true, "detail": detail("") },
                ]);
                (200, json!({ "chats": chats, "total": 7 }))
            }
            "ListMessages" => {
                assert_eq!(body["pageSize"], 200);
                let call = json!({ "name": "grep", "status": "completed", "args": { "q": "x" }, "result": "ok" });
                let messages = json!([
                    { "id": "m0", "turn": { "role": "TURN_ROLE_USER", "content": "hi" } },
                    { "id": "m1", "turn": { "turnIndex": 1, "role": "TURN_ROLE_ASSISTANT", "content": "yo", "toolCalls": [call] } },
                    { "id": "m2" },
                ]);
                (200, json!({ "messages": messages, "totalTurns": 5 }))
            }
            "GetChat" if id == "t1" => {
                let detail = json!({ "status": "running", "generatedTitle": "Read me", "promptPreview": "p" });
                let metadata = json!({ "workspaceId": body["workspaceId"] });
                let chat = json!({ "id": id, "createdAt": "2026-12-24T05:00:00Z", "metadata": metadata, "detail": detail });
                (200, json!({ "chat": chat }))
            }
            "GetChat" if id == "codex1" => {
                let detail = json!({ "status": "completed", "activeProviderSession": { "provider": "codex" } });
                let chat = json!({ "id": id, "metadata": { "workspaceId": body["workspaceId"] }, "detail": detail });
                (200, json!({ "chat": chat }))
            }
            "GetChat" if id == "gone" => {
                (404, json!({ "code": "not_found", "message": "no chat" }))
            }
            "GetChat" => {
                assert_eq!(body["view"], "CHAT_VIEW_RECORD");
                let status = match id.as_str() {
                    "c2" => "completed",
                    _ if stopped.contains(&id) && id != "c3" => "cancelled",
                    _ => "running",
                };
                let chat = json!({ "id": id, "metadata": { "workspaceId": body["workspaceId"] }, "detail": { "status": status } });
                (200, json!({ "chat": chat }))
            }
            "StopChat" => {
                // The agent gets no composer: the person's waiting messages stay.
                assert_eq!(body["keepQueued"], true);
                self.0.lock().unwrap().push(id.clone());
                if id == "c3" {
                    return Box::pin(async { Err("no answer in time".to_owned()) });
                }
                (200, json!({}))
            }
            _ => {
                let why = format!("{method} cannot be called from another server");
                return Box::pin(async move { Err(why) });
            }
        };
        let body = BASE64_STANDARD.encode(answer.to_string());
        let answer = json!({ "status": status, "header": {}, "trailer": {}, "body": body });
        Box::pin(async move { Ok(Some(answer.to_string())) })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_on_another_server_are_stopped_and_its_providers_read_over_the_channel() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    let directory =
        Directory::new(server.servers.clone(), server.links.clone(), Default::default());

    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let chats = Arc::new(Chats::default());
    let other = PeerChannel::open(options, chats.clone()).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut ready = false;
    for _ in 0..500 {
        ready = directory.auto_routing(&id).await == Ok(true);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready);

    assert_eq!(directory.validate_provider(&id, "copilot").await, Ok(()));
    assert_eq!(
        directory.validate_provider(&id, "claude").await.unwrap_err(),
        "Provider 'claude' is not available on \"Far box\". Available providers: copilot."
    );
    assert_eq!(
        directory.validate_provider(&id, "codex").await.unwrap_err(),
        "Provider 'codex' is not available on \"Far box\". Available providers: copilot."
    );
    assert_eq!(
        directory.auto_routing("nobody").await.unwrap_err(),
        "Remote server \"nobody\" is offline"
    );

    let target = |chat: &str| {
        coc_native_core::ralph::json::Js::parse(
            &json!({ "serverId": id, "workspaceId": "ws1", "processId": chat }).to_string(),
        )
        .unwrap()
    };
    let as_json = |js: coc_native_core::ralph::json::Js| -> Value {
        serde_json::from_str(&js.to_json()).unwrap()
    };
    let stopped = as_json(directory.cancel_chat(&target("c1")).await.unwrap());
    assert_eq!(
        stopped,
        json!({ "serverIdentity": "there", "processId": "c1", "outcome": "stopped", "status": "cancelled" })
    );
    let done = as_json(directory.cancel_chat(&target("c2")).await.unwrap());
    assert_eq!(done["outcome"], "already-finished");
    assert_eq!(*chats.0.lock().unwrap(), vec!["c1".to_owned()]);

    // The stop got no answer, and the chat still runs.
    let lost = directory.cancel_chat(&target("c3")).await.unwrap_err();
    assert_eq!(lost.message, "The stop did not take effect (the thread is still running).");
    let gone = directory.cancel_chat(&target("gone")).await.unwrap_err();
    assert_eq!(
        gone,
        Failed {
            message: "Remote server rejected the request (HTTP 404).".into(),
            kind: None,
            dispatch: None
        }
    );
    let again = as_json(directory.cancel_chat(&target("c1")).await.unwrap());
    assert_eq!(again["outcome"], "already-finished");
    let bad = directory.cancel_chat(&target("")).await.unwrap_err();
    assert_eq!(bad.message, "An exact remote workspace and process identity are required.");
    let mut nobody = target("c1");
    if let coc_native_core::ralph::json::Js::Obj(fields) = &mut nobody {
        fields.retain(|(key, _)| key != "serverId");
    }
    let away = directory.cancel_chat(&nobody).await.unwrap_err();
    assert_eq!(
        away.js().prop("failed").prop("kind"),
        coc_native_core::ralph::json::Js::str("offline")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_are_started_and_followed_up_on_another_server_over_the_channel() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    // A send that is late is asked again for at most a second.
    let waits = Waits { patience: Duration::from_secs(1), ..Waits::default() };
    let directory =
        Directory::new(server.servers.clone(), server.links.clone(), Default::default())
            .with_waits(waits);
    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let chats = Arc::new(Chats::default());
    let other = PeerChannel::open(options, chats.clone()).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut ready = false;
    for _ in 0..500 {
        ready = directory.auto_routing(&id).await == Ok(true);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready);
    let js = |value: Value| coc_native_core::ralph::json::Js::parse(&value.to_string()).unwrap();
    let as_json = |js: coc_native_core::ralph::json::Js| -> Value {
        serde_json::from_str(&js.to_json()).unwrap()
    };

    let task = |prompt: &str| json!({ "serverId": id, "kind": "queue", "body": { "payload": { "prompt": prompt } } });
    let started = as_json(directory.start_chat(&js(task("hi"))).await.unwrap());
    assert_eq!(started, json!({ "serverIdentity": "there", "processId": "queue_t9" }));
    let refused = directory.start_chat(&js(task("refuse"))).await.unwrap_err();
    assert_eq!(
        as_json(refused.js()),
        json!({ "failed": {
            "message": "Remote server \"Far box\" rejected the request (HTTP 400). The chat was not started.",
            "dispatchState": "rejected",
        } })
    );
    let nobody =
        directory.start_chat(&js(json!({ "serverId": "nope", "kind": "queue", "body": {} }))).await;
    let nobody = nobody.unwrap_err();
    assert_eq!(nobody.dispatch.as_deref(), Some("not-started"));
    assert!(nobody.message.ends_with("The chat was not started."), "{}", nobody.message);

    let ralph = json!({ "serverId": id, "kind": "ralph", "body": { "workspaceId": "ws1", "goalSpec": "g" } });
    let launched = as_json(directory.start_chat(&js(ralph)).await.unwrap());
    assert_eq!(
        launched,
        json!({ "serverIdentity": "there", "processId": "r1", "sessionId": "s1" })
    );
    let grill = json!({ "serverId": id, "kind": "ralph", "body": { "workspaceId": "ws1", "entryPoint": "grill" } });
    let grill = directory.start_chat(&js(grill)).await.unwrap_err();
    assert_eq!(
        grill.message,
        "Remote server \"Far box\" cannot admit native Ralph grilling. No launch was attempted."
    );

    let post = |chat: &str, content: &str, extra: Value| {
        let mut asked =
            json!({ "serverId": id, "workspaceId": "ws1", "processId": chat, "content": content });
        asked.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        js(asked)
    };
    let tier = json!({ "effortTier": "high", "mode": "ask" });
    let posted = as_json(directory.post_chat(&post("codex1", "more", tier)).await.unwrap());
    assert_eq!(
        posted,
        json!({ "serverIdentity": "there", "processId": "codex1", "turnIndex": 3, "delivery": "queued" })
    );
    let sent = chats.0.lock().unwrap().last().cloned().unwrap();
    let options: Value = serde_json::from_str(sent.strip_prefix("sent ").unwrap()).unwrap();
    assert_eq!(
        options,
        json!({ "mode": "ask", "modeBoundary": true, "model": "gpt-x", "reasoningEffort": "high", "deliveryMode": "immediate" })
    );
    // An unqualified remote follow-up leaves both choices to the owner.
    directory.post_chat(&post("codex1", "more", json!({}))).await.unwrap();
    let sent = chats.0.lock().unwrap().last().cloned().unwrap();
    let options: Value = serde_json::from_str(sent.strip_prefix("sent ").unwrap()).unwrap();
    assert_eq!(options, json!({ "deliveryMode": "immediate" }));
    // A model the chat's provider can't run is never sent.
    let wrong =
        directory.post_chat(&post("codex1", "more", json!({ "model": "claude-opus-4" }))).await;
    let wrong = wrong.unwrap_err();
    assert_eq!(wrong.dispatch.as_deref(), Some("not-started"));
    assert!(wrong.message.contains("Incompatible remote model"), "{}", wrong.message);
    let gone = directory.post_chat(&post("gone", "more", json!({}))).await.unwrap_err();
    assert!(
        gone.message.starts_with("Remote follow-up verification failed at ChatService.GetChat"),
        "{}",
        gone.message
    );
    let ended = directory.post_chat(&post("codex1", "ended", json!({}))).await.unwrap_err();
    assert_eq!(
        ended.message,
        "Remote server rejected the follow-up (HTTP 410). No follow-up was admitted."
    );
    assert_eq!(ended.dispatch.as_deref(), Some("rejected"));
    let lost = directory.post_chat(&post("codex1", "lost", json!({}))).await.unwrap_err();
    assert_eq!(lost.dispatch.as_deref(), Some("uncertain"));
}

/// How late a late send is answered: after the caller's limit (`act`).
const LATE_ANSWER: Duration = Duration::from_millis(700);

/// Another server on a slow line, with chat `c1` in `ws1`: the next
/// `late_reads` reads of it get no answer, and with `silent` no read does.
/// It takes each message once by its key, as `SendMessage` does; the next
/// `late_sends` sends are answered only after [`LATE_ANSWER`].
#[derive(Default)]
struct Slow {
    late_reads: AtomicUsize,
    late_sends: AtomicUsize,
    silent: AtomicBool,
    /// The keys of the messages it took.
    taken: Mutex<Vec<String>>,
}

impl Slow {
    /// Whether this call is one of the `late` ones.
    fn late(late: &AtomicUsize) -> bool {
        late.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok()
    }
}

impl Inbound for Slow {
    fn handle(&self, _: &str, event: PeerEvent) -> HandleFuture {
        let call: Value = serde_json::from_str(&event.payload_json).unwrap();
        let body = BASE64_STANDARD.decode(call["body"].as_str().unwrap()).unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        let method = call["path"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
        let never = || -> HandleFuture {
            Box::pin(std::future::pending::<Result<Option<String>, String>>())
        };
        let mut delay = Duration::ZERO;
        let answer = match method.as_str() {
            "GetServer" => {
                json!({ "server": { "features": { "autoAgentProviderRoutingEnabled": true } } })
            }
            "GetChat" => {
                if self.silent.load(Ordering::SeqCst) || Self::late(&self.late_reads) {
                    return never();
                }
                let metadata = json!({ "workspaceId": body["workspaceId"] });
                json!({ "chat": { "id": body["id"], "metadata": metadata, "detail": { "type": "chat" } } })
            }
            "SendMessage" => {
                let key = body["idempotencyKey"].as_str().unwrap().to_owned();
                let mut taken = self.taken.lock().unwrap();
                if !taken.contains(&key) {
                    taken.push(key);
                }
                if Self::late(&self.late_sends) {
                    delay = LATE_ANSWER;
                }
                json!({ "delivery": { "processId": body["chatId"], "turnIndex": 3 } })
            }
            _ => {
                let why = format!("{method} cannot be called from another server");
                return Box::pin(async move { Err(why) });
            }
        };
        let body = BASE64_STANDARD.encode(answer.to_string());
        let answer = json!({ "status": 200, "header": {}, "trailer": {}, "body": body });
        Box::pin(async move {
            tokio::time::sleep(delay).await;
            Ok(Some(answer.to_string()))
        })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_follow_up_on_a_slow_line_is_sent_once_and_only_a_server_that_never_answers_drops_it() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    // Room for a few tries each, also on a slow machine.
    let waits = Waits {
        read: Duration::from_millis(500),
        act: Duration::from_millis(500),
        patience: Duration::from_secs(5),
    };
    let directory =
        Directory::new(server.servers.clone(), server.links.clone(), Default::default())
            .with_waits(waits);
    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let slow = Arc::new(Slow::default());
    let other = PeerChannel::open(options, slow.clone()).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut ready = false;
    for _ in 0..500 {
        ready = directory.auto_routing(&id).await == Ok(true);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready);
    let post = |content: &str| {
        let asked =
            json!({ "serverId": id, "workspaceId": "ws1", "processId": "c1", "content": content });
        coc_native_core::ralph::json::Js::parse(&asked.to_string()).unwrap()
    };
    let taken = || slow.taken.lock().unwrap().len();
    let posted = |result: coc_native_core::ralph::json::Js| -> Value {
        serde_json::from_str(&result.to_json()).unwrap()
    };
    let delivered = json!({ "serverIdentity": "there", "processId": "c1", "turnIndex": 3 });

    // The chat's read runs out of time once; asked again, it answers.
    slow.late_reads.store(1, Ordering::SeqCst);
    let sent = directory.post_chat(&post("first")).await.unwrap();
    assert_eq!(posted(sent), delivered);
    assert_eq!(taken(), 1);

    // The send's answer is late: asked again with its key, the message arrives once.
    slow.late_sends.store(1, Ordering::SeqCst);
    let sent = directory.post_chat(&post("second")).await.unwrap();
    assert_eq!(posted(sent), delivered);
    assert_eq!(taken(), 2);

    // Never an answer: today's error, and nothing is sent.
    slow.silent.store(true, Ordering::SeqCst);
    let dropped = directory.post_chat(&post("third")).await.unwrap_err();
    assert_eq!(dropped.dispatch.as_deref(), Some("not-started"));
    assert!(
        dropped
            .message
            .starts_with("Remote follow-up verification timed out at ChatService.GetChat"),
        "{}",
        dropped.message
    );
    assert!(dropped.message.ends_with("No follow-up was sent."), "{}", dropped.message);
    assert_eq!(taken(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_on_another_server_are_listed_and_read_over_the_channel() {
    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    let directory =
        Directory::new(server.servers.clone(), server.links.clone(), Default::default());
    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let other = PeerChannel::open(options, Arc::new(Chats::default())).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut ready = false;
    for _ in 0..500 {
        ready = directory.auto_routing(&id).await == Ok(true);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready);
    let js = |value: Value| coc_native_core::ralph::json::Js::parse(&value.to_string()).unwrap();
    let as_json = |js: coc_native_core::ralph::json::Js| -> Value {
        serde_json::from_str(&js.to_json()).unwrap()
    };

    let filter = json!({ "limit": 50, "offset": 0, "since": "2026-12-01T00:00:00.000Z" });
    let page = as_json(directory.chat_summaries(&id, "ws1", &js(filter)).await.unwrap());
    assert_eq!(page["total"], 7);
    assert_eq!(page["target"]["serverIdentity"], "there");
    assert_eq!(
        page["entries"],
        json!([
            { "id": "c1", "workspaceId": "ws1", "status": "completed", "type": "chat",
              "startTime": "2026-12-24T06:00:00.000Z", "promptPreview": "p", "title": "Fix it" },
            { "id": "c2", "workspaceId": "ws1", "status": "completed", "type": "chat",
              "startTime": "2026-12-24T06:00:01.500Z", "promptPreview": "p", "archived": true },
        ])
    );
    // A page read from another server than the first page is refused.
    let moved = json!({ "limit": 50, "offset": 0, "serverIdentity": "someone else" });
    let moved = directory.chat_summaries(&id, "ws1", &js(moved)).await.unwrap_err();
    assert_eq!(moved, "Remote destination changed during discovery");
    let few = directory.chat_summaries(&id, "ws1", &js(json!({ "limit": 1, "offset": 0 }))).await;
    assert_eq!(few.unwrap_err(), "Invalid remote chat summaries response");

    // As the tools see it: an undefined field is no field.
    fn defined(value: Value) -> Value {
        match value {
            Value::Object(fields) => Value::Object(
                fields
                    .into_iter()
                    .filter(|(_, value)| *value != json!({ "$undefined": true }))
                    .map(|(key, value)| (key, defined(value)))
                    .collect(),
            ),
            Value::Array(items) => Value::Array(items.into_iter().map(defined).collect()),
            other => other,
        }
    }
    let read = defined(as_json(directory.chat_turns(&id, "ws1", "t1").await.unwrap()));
    assert_eq!(
        read,
        json!({
            "title": "Read me", "status": "running", "startTime": "2026-12-24T05:00:00.000Z", "totalTurns": 5,
            "turns": [
                { "role": "user", "content": "hi", "turnIndex": 0 },
                { "role": "assistant", "content": "yo", "turnIndex": 1,
                  "toolCalls": [{ "name": "grep", "args": { "q": "x" }, "status": "completed", "result": "ok" }] },
            ],
        })
    );
    let gone = directory.chat_turns(&id, "ws1", "gone").await.unwrap();
    assert_eq!(gone, coc_native_core::ralph::json::Js::Undef);
    let offline = directory.chat_turns("nobody", "ws1", "t1").await.unwrap_err();
    assert_eq!(offline, "Remote server \"nobody\" is offline");
}

#[tokio::test(flavor = "multi_thread")]
async fn messaging_lists_the_other_servers_and_their_chats_over_the_channel() {
    use coc_server::agent_catalog::AgentCatalog;
    use coc_server::messaging_commands::{OwnSources, RemoteFailure, Sources};
    use coc_server::task_queues::TaskQueues;

    let server = start().await;
    let remote = Remote::start("there").await;
    server.front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = server.front.store("remote_servers/create", input).await;
    let id = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    let directory =
        Directory::new(server.servers.clone(), server.links.clone(), Default::default());
    let (node, seen) = common::node_answering([]);
    let sources = OwnSources {
        queues: TaskQueues::new(server.chats.clone()),
        chats: server.chats.clone(),
        catalog: AgentCatalog::default(),
        node,
        remotes: directory.clone(),
    };
    // Not linked yet: listed as away, with nothing to read.
    let (servers, repos) = sources.remotes().await.unwrap();
    assert_eq!((servers.len(), servers[0].online, repos.len()), (1, false, 0));
    assert!(matches!(sources.remote_topics(&id, "ws1").await, Err(RemoteFailure::Offline)));

    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let other = PeerChannel::open(options, Arc::new(Chats::default())).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let mut ready = false;
    for _ in 0..500 {
        ready = directory.auto_routing(&id).await == Ok(true);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(ready);
    let (servers, repos) = sources.remotes().await.unwrap();
    let server_row = &servers[0];
    assert_eq!(
        (
            server_row.id.as_str(),
            server_row.name.as_str(),
            server_row.kind.as_str(),
            server_row.online
        ),
        (id.as_str(), "Far box", "url", true)
    );
    let [repo] = &repos[..] else { panic!("{}", repos.len()) };
    assert_eq!(
        (repo.server_id.as_str(), repo.workspace_id.as_str(), repo.name.as_str()),
        (id.as_str(), "ws1", "far")
    );
    let topics = sources.remote_topics(&id, "ws1").await.unwrap_or_else(|_| panic!("no topics"));
    let ids: Vec<_> = topics.iter().map(|topic| topic.id.as_str()).collect();
    assert_eq!(ids, ["c1", "c2"]);
    assert_eq!(topics[0].title.as_deref(), Some("Fix it"));
    assert_eq!(topics[1].prompt_preview.as_deref(), Some("p"));
    assert!(seen.lock().unwrap().is_empty(), "the rest of the server was asked");
}
