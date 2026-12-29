//! Asking other servers for a thread's sandbox over the event channel, and
//! being asked. That a thread starts once with real servers that are killed is
//! coc's `test/conformance/rust-front-thread-starts.conformance.test.ts`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::common::remote::Remote;
use crate::common::{Answers, Front};
use base64::prelude::{Engine, BASE64_STANDARD};
use coc_api::v1::PeerEvent;
use coc_native_core::peer_channel::{HandleFuture, Inbound, Options, Peer, PeerChannel};
use coc_native_core::store::documents::Documents;
use coc_server::chat_database::ChatDatabase;
use coc_server::peer_links::PeerLinks;
use coc_server::remote_servers::RemoteServers;
use coc_server::sandboxes::Sandboxes;
use coc_server::services::sandbox_thread_asks::{Parts, ThreadStarts, THREAD_START};
use coc_server::stores::Stores;
use coc_server::task_queues::TaskQueues;
use serde_json::{json, Value};

/// The other server; `None` is one that does not know `thread.start`.
#[derive(Clone, Default)]
struct There {
    answer: Arc<Mutex<Option<Value>>>,
    asked: Arc<Mutex<Vec<Value>>>,
    silent_capacity: Arc<Mutex<bool>>,
    silent_start: Arc<Mutex<bool>>,
    capacity: Arc<Mutex<Option<Value>>>,
}

impl Inbound for There {
    fn handle(&self, _: &str, event: PeerEvent) -> HandleFuture {
        if event.r#type == "rpc.call" {
            if *self.silent_capacity.lock().unwrap() {
                return Box::pin(std::future::pending());
            }
            let call: Value = serde_json::from_str(&event.payload_json).unwrap();
            if !call["path"].as_str().unwrap_or_default().ends_with("/GetSandboxCapacity") {
                return Box::pin(async { Err("nothing here".to_owned()) });
            }
            let capacity = self.capacity.lock().unwrap().clone().unwrap_or_else(
                || json!({ "state": "SANDBOX_CAPACITY_STATE_OK", "max": 10, "enabled": true }),
            );
            let body = BASE64_STANDARD.encode(capacity.to_string());
            let answer = json!({ "status": 200, "header": {}, "trailer": {}, "body": body });
            return Box::pin(async move { Ok(Some(answer.to_string())) });
        }
        if event.r#type != THREAD_START {
            return Box::pin(async { Err("nothing here".to_owned()) });
        }
        self.asked.lock().unwrap().push(serde_json::from_str(&event.payload_json).unwrap());
        if *self.silent_start.lock().unwrap() {
            return Box::pin(std::future::pending());
        }
        let answer = self.answer.lock().unwrap().as_ref().map(Value::to_string);
        Box::pin(async move { Ok(answer) })
    }
}

struct Server {
    front: Front,
    threads: Documents,
    there: There,
    far: String,
    spare_there: There,
    spare: String,
    hosts: Arc<Mutex<HashMap<String, Value>>>,
    other: PeerChannel,
    _spare_other: PeerChannel,
    _data: tempfile::TempDir,
}

/// A server that knows `Far box` and is linked to it.
async fn start() -> Server {
    start_with_host(false).await
}

async fn start_with_host(hosting: bool) -> Server {
    start_with_providers(hosting, false).await
}

async fn start_with_providers(hosting: bool, claude_available: bool) -> Server {
    let data = tempfile::tempdir().unwrap();
    let chats = ChatDatabase::default();
    chats.open(data.path().to_str().unwrap()).unwrap();
    let threads = Documents::new(chats.get().unwrap(), "remote-project-chats").unwrap();
    let links = PeerLinks::default();
    links.open_at("here", None, Some(Duration::from_millis(200))).unwrap();
    let sandboxes = Sandboxes::new(chats.clone());
    let servers = RemoteServers::new(chats.clone(), Default::default());
    let starts = ThreadStarts::new(Parts {
        chats: chats.clone(),
        sandboxes: sandboxes.clone(),
        queues: TaskQueues::new(chats.clone()),
        transforms: None,
        servers: servers.clone(),
        links: links.clone(),
    });
    let stores = Stores {
        chats: Some(chats),
        sandboxes: Some(sandboxes),
        remote_servers: Some(servers),
        peer_channel: Some(links),
        thread_starts: Some(starts),
        ..Stores::default()
    };
    let off = json!({ "host": true, "enabled": hosting });
    let hosts = Arc::new(Mutex::new(HashMap::<String, Value>::new()));
    let known_hosts = Arc::clone(&hosts);
    let answers = Answers::from([
        ("sandbox-context", off.into()),
        (
            "sandbox-host",
            crate::common::NodeAnswer::reply(|body| {
                let body: Value = serde_json::from_str(body).unwrap();
                let request: Value =
                    serde_json::from_str(body["request"].as_str().unwrap()).unwrap();
                let value = match request["op"].as_str().unwrap() {
                    "settings" => json!({ "maxSandboxes": 10 }),
                    "now" => json!("2026-01-01T00:00:00.000Z"),
                    _ => Value::Null,
                };
                json!({ "result": json!({ "ok": value }).to_string() }).to_string()
            }),
        ),
        (
            "sandbox-thread-provider",
            crate::common::NodeAnswer::reply(move |body| {
                let body: Value = serde_json::from_str(body).unwrap();
                let result = if (body["provider"] == "claude" && !claude_available)
                    || body["provider"] == "auto"
                {
                    json!({ "allowed": false, "message": "Provider 'claude' is not available on \"Desk\". Available providers: copilot." })
                } else {
                    json!({ "allowed": true })
                };
                json!({ "result": result }).to_string()
            }),
        ),
        (
            "sandbox-thread-host",
            crate::common::NodeAnswer::reply(move |body| {
                let body: Value = serde_json::from_str(body).unwrap();
                let result = known_hosts
                    .lock()
                    .unwrap()
                    .get(body["serverId"].as_str().unwrap_or_default())
                    .cloned()
                    .unwrap_or_else(|| json!({ "threads": true, "machine": "Desk" }));
                json!({ "result": result }).to_string()
            }),
        ),
        ("sandbox-thread-extras", crate::common::NodeAnswer::from(json!({ "extras": "{}" }))),
        (
            "sandbox-thread-images",
            crate::common::NodeAnswer::reply(|body| {
                let body: Value = serde_json::from_str(body).unwrap();
                let chat: Value = serde_json::from_str(body["chat"].as_str().unwrap()).unwrap();
                let allowed = chat["provider"] != "copilot"
                    || ["", "auto", "eyes"].contains(&chat["model"].as_str().unwrap_or_default());
                let result = if allowed {
                    json!({ "allowed": true })
                } else {
                    json!({ "allowed": false, "message": "Image support could not be confirmed. Available Copilot models with vision: eyes." })
                };
                json!({ "result": result }).to_string()
            }),
        ),
    ]);
    let front = Front::start_with("SandboxService", stores, answers, None).await;
    front.stores.sandboxes.as_ref().unwrap().engine(data.path().to_str().unwrap()).unwrap();

    let remote = Remote::start("there").await;
    front.store("remote_servers/open", json!({})).await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Far box", "url": address } });
    let added = front.store("remote_servers/create", input).await;
    let far = added["result"]["value"]["id"].as_str().unwrap().to_owned();
    hosts.lock().unwrap().insert(
        far.clone(),
        json!({
            "threads": true, "machine": "Desk",
            "host": json!({
                "label": "Far box", "reachable": true, "firstChatOnHost": true,
                "identity": "there", "origin": "here", "reports": true,
            }).to_string(),
        }),
    );
    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let there = There::default();
    let other = PeerChannel::open(options, Arc::new(there.clone())).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: front.url() }]);

    let spare_remote = Remote::start("spare").await;
    let spare_address = format!("http://127.0.0.1:{}", spare_remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Spare box", "url": spare_address } });
    let spare = front.store("remote_servers/create", input).await["result"]["value"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    hosts.lock().unwrap().insert(
        spare.clone(),
        json!({
            "threads": true, "machine": "Desk",
            "host": json!({
                "label": "Spare box", "reachable": true, "firstChatOnHost": true,
                "identity": "spare", "origin": "here", "reports": true,
            }).to_string(),
        }),
    );
    let mut options = Options::new("spare", None);
    options.retry_max = Duration::from_millis(200);
    let spare_there = There::default();
    let spare_other = PeerChannel::open(options, Arc::new(spare_there.clone())).unwrap();
    spare_other.set_peers(vec![Peer { identity: "here".into(), url: front.url() }]);
    Server {
        front,
        threads,
        there,
        far,
        spare_there,
        spare,
        hosts,
        other,
        _spare_other: spare_other,
        _data: data,
    }
}

impl Server {
    /// Asks for the sandbox of a new thread; answers the refusal and the stored thread.
    async fn ask(&self, id: &str, identity: &str) -> (Value, Option<Value>) {
        self.ask_with(id, identity, false).await
    }

    async fn ask_with(&self, id: &str, identity: &str, automatic: bool) -> (Value, Option<Value>) {
        let mut link = json!({
            "id": id, "projectId": "group-p", "serverId": self.far, "sandboxId": "", "title": "T",
            "state": "preparing", "createdAt": "2999-01-01T00:00:00.000Z", "firstChatOnHost": true,
            "ask": { "body": { "requestId": id }, "copy": [], "identity": identity },
        });
        if automatic {
            link["autoRoute"] = json!({ "preferredServerId": self.far, "tried": [] });
        }
        self.threads.put("group-p", id, &link.to_string(), 0).unwrap();
        let body = json!({ "projectId": "group-p", "id": id });
        let answer = self.front.store("sandboxes/ask-thread", body).await["result"].clone();
        let kept = self.threads.get("group-p", id).unwrap();
        (answer, kept.map(|link| serde_json::from_str(&link).unwrap()))
    }

    /// Waits for both other servers to answer over their links.
    async fn linked(&self) {
        *self.there.answer.lock().unwrap() =
            Some(json!({ "refused": { "status": 429, "message": "full" } }));
        *self.spare_there.answer.lock().unwrap() =
            Some(json!({ "refused": { "status": 429, "message": "full" } }));
        self.front.store("remote_servers/health", json!({ "id": self.spare })).await;
        for n in 0..500 {
            let (answer, _) = self.ask(&format!("rcwait{n}"), "there").await;
            if answer == json!({ "status": 429, "message": "full" }) {
                let links = self.front.stores.peer_channel.as_ref().unwrap();
                let spare =
                    links.request("spare", THREAD_START, "{}", Duration::from_secs(1)).await;
                let spare = spare
                    .ok()
                    .flatten()
                    .and_then(|answer| serde_json::from_str::<Value>(&answer).ok());
                if spare == Some(json!({ "refused": { "status": 429, "message": "full" } })) {
                    self.there.asked.lock().unwrap().clear();
                    self.spare_there.asked.lock().unwrap().clear();
                    *self.spare_there.answer.lock().unwrap() = None;
                    return;
                }
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("never linked");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unclear_automatic_start_checks_the_same_machine_before_trying_another() {
    let server = start().await;
    server.linked().await;
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": { "id": "" } }));
    let (_, thread) = server.ask_with("rc-auto", "there", true).await;
    assert_eq!(thread.unwrap()["serverId"], server.far);

    let sandbox = json!({ "id": "sb1", "workspaceId": "sandbox-sb1", "status": "preparing" });
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": sandbox }));
    for _ in 0..200 {
        let link = server.threads.get("group-p", "rc-auto").unwrap().unwrap();
        if serde_json::from_str::<Value>(&link).unwrap()["sandboxId"] == "sb1" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let asked = server.there.asked.lock().unwrap().clone();
    let asked = asked.iter().filter(|body| body["requestId"] == "rc-auto").count();
    assert_eq!(asked, 2);
    let link: Value =
        serde_json::from_str(&server.threads.get("group-p", "rc-auto").unwrap().unwrap()).unwrap();
    assert_eq!((&link["serverId"], &link["sandboxId"]), (&json!(server.far), &json!("sb1")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_clear_automatic_start_failure_tries_the_next_machine() {
    let server = start().await;
    server.linked().await;
    server.front.store("remote_servers/health", json!({ "id": server.spare })).await;
    *server.there.answer.lock().unwrap() =
        Some(json!({ "refused": { "status": 409, "message": "not here" } }));
    *server.spare_there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-spare", "workspaceId": "sandbox-sb-spare", "status": "preparing" },
    }));
    let (_, thread) = server.ask_with("rc-next", "there", true).await;
    let thread = thread.unwrap();
    assert_eq!(
        (&thread["serverId"], &thread["sandboxId"]),
        (&json!(server.spare), &json!("sb-spare"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn automatic_placement_checks_hosts_together_and_names_the_one_that_starts() {
    let server = start().await;
    server.linked().await;
    *server.there.silent_capacity.lock().unwrap() = true;
    *server.spare_there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-spare", "workspaceId": "sandbox-sb-spare", "status": "preparing" },
    }));
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": server.far },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let since = std::time::Instant::now();
    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    assert!(since.elapsed() < Duration::from_secs(6), "{answer}");
    assert_eq!(
        (&answer["thread"]["serverId"], &answer["thread"]["serverLabel"]),
        (&json!(server.spare), &json!("Spare box")),
        "{answer}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_server_with_a_silent_health_check_does_not_delay_a_good_one() {
    let server = start().await;
    server.linked().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let hanging = tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let _socket = socket;
                std::future::pending::<()>().await;
            });
        }
    });
    let input = json!({ "input": { "kind": "url", "label": "Sleeping box", "url": address } });
    let sleeping = server.front.store("remote_servers/create", input).await["result"]["value"]
        ["id"]
        .as_str()
        .unwrap()
        .to_owned();
    server.front.store("remote_servers/health", json!({ "id": server.spare })).await;
    *server.there.capacity.lock().unwrap() =
        Some(json!({ "state": "SANDBOX_CAPACITY_STATE_FULL", "enabled": true }));
    *server.spare_there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-spare", "workspaceId": "sandbox-sb-spare", "status": "preparing" },
    }));
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": sleeping },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let since = std::time::Instant::now();
    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    hanging.abort();
    assert!(since.elapsed() < Duration::from_secs(6), "{answer}");
    assert_eq!(
        (&answer["thread"]["serverId"], &answer["thread"]["serverLabel"]),
        (&json!(server.spare), &json!("Spare box")),
        "{answer}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_saved_a_moment_ago_takes_the_thread_without_the_reconcile_interval() {
    let server = start().await;
    server.linked().await;
    let remote = Remote::start("fresh").await;
    let address = format!("http://127.0.0.1:{}", remote.port);
    let input = json!({ "input": { "kind": "url", "label": "Fresh box", "url": address } });
    let fresh = server.front.store("remote_servers/create", input).await["result"]["value"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    server.hosts.lock().unwrap().insert(
        fresh.clone(),
        json!({
            "threads": true, "machine": "Desk",
            "host": json!({
                "label": "Fresh box", "reachable": true, "firstChatOnHost": true,
                "identity": "fresh", "origin": "here", "reports": true,
            }).to_string(),
        }),
    );
    let mut options = Options::new("fresh", None);
    options.retry_max = Duration::from_millis(200);
    let there = There::default();
    *there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-fresh", "workspaceId": "sandbox-sb-fresh", "status": "preparing" },
    }));
    let peer = PeerChannel::open(options, Arc::new(there)).unwrap();
    peer.set_peers(vec![Peer { identity: "here".into(), url: server.front.url() }]);
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": fresh },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let since = std::time::Instant::now();
    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    assert!(since.elapsed() < Duration::from_secs(6), "{answer}");
    assert_eq!(
        (&answer["thread"]["serverId"], &answer["thread"]["serverLabel"]),
        (&json!(fresh), &json!("Fresh box")),
        "{answer}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_silent_saved_server_waits_then_starts_when_it_answers() {
    let server = start().await;
    server.linked().await;
    *server.there.silent_capacity.lock().unwrap() = true;
    let off = json!({ "state": "SANDBOX_CAPACITY_STATE_OFF", "enabled": false });
    *server.spare_there.capacity.lock().unwrap() = Some(off);
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": server.far },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    let thread = &answer["thread"];
    assert_eq!(
        (&thread["state"], &thread["serverId"]),
        (&json!("SANDBOX_THREAD_STATE_PREPARING"), &json!("remote")),
        "{answer}"
    );
    assert_eq!(thread["error"], "Far box has not answered yet, asking again: no answer in 3 s");

    let moved = Remote::start("there").await;
    let update = json!({
        "id": server.far,
        "input": { "kind": "url", "url": format!("http://127.0.0.1:{}", moved.port) },
    });
    server.front.store("remote_servers/update", update).await;
    *server.there.silent_capacity.lock().unwrap() = false;
    *server.there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-far", "workspaceId": "sandbox-sb-far", "status": "preparing" },
    }));
    let id = thread["id"].as_str().unwrap();
    let mut last = Value::Null;
    for _ in 0..200 {
        let link = server.threads.get("group-p", id).unwrap().unwrap();
        let link: Value = serde_json::from_str(&link).unwrap();
        last = link.clone();
        if link["sandboxId"] == "sb-far" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the waiting thread did not start: {last}");
}

#[tokio::test(flavor = "multi_thread")]
async fn one_slow_thread_does_not_stop_other_waiting_threads() {
    let server = start().await;
    server.linked().await;
    *server.spare_there.silent_capacity.lock().unwrap() = true;
    *server.there.silent_start.lock().unwrap() = true;
    let link = |id: &str, project: &str, preferred: &str, tried: &str| {
        json!({
            "id": id, "projectId": project, "serverId": "remote", "sandboxId": "", "title": id,
            "state": "preparing", "createdAt": "2999-01-01T00:00:00.000Z", "firstChatOnHost": true,
            "ask": { "body": { "requestId": id }, "copy": [] },
            "autoRoute": { "preferredServerId": preferred, "tried": [tried] },
        })
    };
    let first = link("rc-slow", "group-p", &server.far, &server.spare);
    let second_id = "rc-other";
    let second = link(second_id, "group-q", &server.spare, &server.far);
    server.threads.put("group-p", "rc-slow", &first.to_string(), 0).unwrap();
    server.threads.put("group-q", second_id, &second.to_string(), 0).unwrap();

    for _ in 0..600 {
        if !server.there.asked.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!server.there.asked.lock().unwrap().is_empty(), "{first}");

    *server.there.capacity.lock().unwrap() =
        Some(json!({ "state": "SANDBOX_CAPACITY_STATE_FULL", "enabled": true }));
    *server.spare_there.silent_capacity.lock().unwrap() = false;
    *server.spare_there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-spare", "workspaceId": "sandbox-sb-spare", "status": "preparing" },
    }));
    let mut last = Value::Null;
    for _ in 0..300 {
        let kept = server.threads.get("group-q", second_id).unwrap().unwrap();
        last = serde_json::from_str(&kept).unwrap();
        if last["sandboxId"] == "sb-spare" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the other waiting thread was held behind the slow one: {last}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_that_refuses_after_capacity_keeps_its_reason_then_starts() {
    let server = start().await;
    server.linked().await;
    let off = json!({ "state": "SANDBOX_CAPACITY_STATE_OFF", "enabled": false });
    *server.spare_there.capacity.lock().unwrap() = Some(off);
    *server.there.answer.lock().unwrap() = Some(json!({
        "refused": { "status": 429, "message": "This repo already has 5 sandboxes" },
    }));
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": server.far },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    let thread = &answer["thread"];
    assert_eq!(
        (&thread["state"], &thread["serverId"]),
        (&json!("SANDBOX_THREAD_STATE_PREPARING"), &json!("remote")),
        "{answer}"
    );
    assert_eq!(thread["error"], "Far box: This repo already has 5 sandboxes", "{answer}");

    *server.there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-far", "workspaceId": "sandbox-sb-far", "status": "preparing" },
    }));
    let id = thread["id"].as_str().unwrap();
    for _ in 0..200 {
        let link = server.threads.get("group-p", id).unwrap().unwrap();
        let link: Value = serde_json::from_str(&link).unwrap();
        if link["sandboxId"] == "sb-far" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the full host's thread did not start later");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_waiting_thread_shows_hosting_off_then_starts_after_it_is_on() {
    let server = start().await;
    server.linked().await;
    *server.there.silent_capacity.lock().unwrap() = true;
    let off = json!({ "state": "SANDBOX_CAPACITY_STATE_OFF", "enabled": false });
    *server.spare_there.capacity.lock().unwrap() = Some(off.clone());
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": server.far },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();
    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    let id = answer["thread"]["id"].as_str().unwrap();

    *server.there.silent_capacity.lock().unwrap() = false;
    *server.there.capacity.lock().unwrap() = Some(off);
    for _ in 0..200 {
        let link = server.threads.get("group-p", id).unwrap().unwrap();
        let link: Value = serde_json::from_str(&link).unwrap();
        if link["error"]
            .as_str()
            .is_some_and(|error| error.starts_with("Far box does not host sandboxes"))
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let link: Value =
        serde_json::from_str(&server.threads.get("group-p", id).unwrap().unwrap()).unwrap();
    assert!(
        link["error"].as_str().unwrap().starts_with("Far box does not host sandboxes"),
        "{link}"
    );

    *server.there.capacity.lock().unwrap() =
        Some(json!({ "state": "SANDBOX_CAPACITY_STATE_OK", "max": 10, "enabled": true }));
    *server.there.answer.lock().unwrap() = Some(json!({
        "sandbox": { "id": "sb-far", "workspaceId": "sandbox-sb-far", "status": "preparing" },
    }));
    for _ in 0..200 {
        let link = server.threads.get("group-p", id).unwrap().unwrap();
        let link: Value = serde_json::from_str(&link).unwrap();
        if link["sandboxId"] == "sb-far" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the hosting-off thread did not start later");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_host_that_does_not_host_sandboxes_is_named() {
    let server = start().await;
    server.linked().await;
    let off = json!({ "state": "SANDBOX_CAPACITY_STATE_OFF", "enabled": false });
    *server.there.capacity.lock().unwrap() = Some(off.clone());
    *server.spare_there.capacity.lock().unwrap() = Some(off);
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": server.far },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    assert_eq!(answer["code"], "permission_denied", "{answer}");
    assert!(answer["message"].as_str().unwrap().starts_with("Far box does not host sandboxes"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_saved_host_is_said_when_no_other_host_can_take_the_thread() {
    let server = start().await;
    server.linked().await;
    let off = json!({ "state": "SANDBOX_CAPACITY_STATE_OFF", "enabled": false });
    *server.there.capacity.lock().unwrap() = Some(off.clone());
    *server.spare_there.capacity.lock().unwrap() = Some(off);
    let project = server._data.path().join("repos").join("group-p");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(
        project.join("group.json"),
        json!({
            "name": "P", "members": [], "runOn": { "serverId": "gone" },
            "remoteRepos": [{ "url": "https://github.com/o/app" }],
        })
        .to_string(),
    )
    .unwrap();

    let answer = server
        .front
        .rpc(
            "SandboxService/CreateSandboxThread",
            json!({ "projectId": "group-p", "content": "Go" }),
        )
        .await;
    assert_eq!(answer["code"], "failed_precondition", "{answer}");
    assert_eq!(
        answer["message"],
        "The remote server this project runs on is not registered any more"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_that_cannot_start_says_why_and_is_forgotten() {
    let server = start().await;
    server.linked().await;

    let another = "Far box is now a different CoC server than the one this thread was started for, so it was not started there. Start the thread again to run it on the new server.";
    let refused = server.ask("rc1", "somebody").await;
    assert_eq!(refused, (json!({ "status": 409, "message": another }), None));
    let asked = server.there.asked.lock().unwrap().clone();
    assert!(!asked.iter().any(|body| body["requestId"] == "rc1"), "another server is never asked");

    *server.there.answer.lock().unwrap() = None;
    let older = "Far box runs an older CoC that cannot take threads from other servers. Update CoC on Far box, then start the thread again.";
    let refused = server.ask("rc2", "there").await;
    assert_eq!(refused, (json!({ "status": 409, "message": older }), None));

    let sandbox = json!({ "id": "sb1", "workspaceId": "sandbox-sb1", "status": "preparing" });
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": sandbox }));
    let (answer, thread) = server.ask("rc3", "there").await;
    let thread = thread.unwrap();
    assert_eq!((answer, &thread["sandboxId"]), (json!({}), &json!("sb1")), "{thread}");
    assert_eq!((&thread["state"], thread.get("ask")), (&json!("preparing"), None));
    let events = server.front.node_got();
    assert!(events.iter().any(|(path, _)| path.ends_with("/event/sandbox-thread-changed")));
}

#[tokio::test(flavor = "multi_thread")]
async fn without_an_answer_the_thread_is_kept_and_asked_for_again_with_the_same_id() {
    let server = start().await;
    server.linked().await;
    // Neither a sandbox nor a refusal.
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": { "id": "" } }));
    let (answer, thread) = server.ask("rc1", "there").await;
    assert_eq!(answer, json!({}));
    let error = "Far box has not answered yet, asking again (it returned no sandbox)";
    assert_eq!(thread.unwrap()["error"], error);

    let sandbox = json!({ "id": "sb1", "workspaceId": "sandbox-sb1", "status": "preparing" });
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": sandbox }));
    let mut bound = Value::Null;
    for _ in 0..200 {
        let link = server.threads.get("group-p", "rc1").unwrap().unwrap();
        bound = serde_json::from_str(&link).unwrap();
        if bound["sandboxId"] == "sb1" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!((&bound["sandboxId"], bound.get("error")), (&json!("sb1"), None), "{bound}");
    // The first threads, asked for before there was a link, are asked for again too.
    let asked = server.there.asked.lock().unwrap().clone();
    let asked = asked.iter().filter(|body| body["requestId"] == "rc1").count();
    assert_eq!(asked, 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_waits_until_a_server_with_a_new_address_says_who_it_is() {
    let server = start().await;
    server.linked().await;
    let sandbox = json!({ "id": "sb1", "workspaceId": "sandbox-sb1", "status": "preparing" });
    *server.there.answer.lock().unwrap() = Some(json!({ "sandbox": sandbox }));
    let another = "Far box is now a different CoC server than the one this thread was started for, so it was not started there. Start the thread again to run it on the new server.";
    for (id, identity) in [("rc1", "somebody"), ("rc2", "there")] {
        let moved = Remote::start("down").await;
        let address = json!({ "kind": "url", "url": format!("http://127.0.0.1:{}", moved.port) });
        let update = json!({ "id": server.far, "input": address });
        server.front.store("remote_servers/update", update).await;
        let (answer, thread) = server.ask(id, "there").await;
        let error =
            "Far box has not answered yet, asking again (it has not identified itself again yet)";
        assert_eq!((answer, &thread.unwrap()["error"]), (json!({}), &json!(error)));

        *moved.identity.lock().unwrap() = identity;
        server.front.store("remote_servers/health", json!({ "id": server.far })).await;
        let mut link = Value::Null;
        for _ in 0..200 {
            let kept = server.threads.get("group-p", id).unwrap().unwrap();
            link = serde_json::from_str(&kept).unwrap();
            if link["state"] == "failed" || link["sandboxId"] == "sb1" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let asked = server.there.asked.lock().unwrap().clone();
        let asked = asked.iter().filter(|body| body["requestId"] == id).count();
        if identity == "there" {
            assert_eq!((&link["sandboxId"], asked), (&json!("sb1"), 1), "{link}");
        } else {
            assert_eq!((&link["error"], asked), (&json!(another), 0), "{link}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_that_does_not_host_sandboxes_refuses_the_thread() {
    let server = start().await;
    server.linked().await;
    let ask = |body: Value| {
        let body = body.to_string();
        let other = &server.other;
        async move { other.request("here", THREAD_START, &body, Duration::from_secs(5)).await }
    };
    let body = json!({ "requestId": "r", "repos": [], "origin": { "server": "me" } });
    let answer = ask(body).await.unwrap().unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["refused"]["status"], 403, "{answer}");
    let wrong = ask(json!("no object")).await.unwrap_err();
    assert!(wrong.to_string().contains("malformed thread start"), "{wrong}");
}

#[tokio::test(flavor = "multi_thread")]
async fn receiving_server_refuses_an_unavailable_provider_before_making_a_sandbox() {
    let server = start_with_host(true).await;
    server.linked().await;
    let before = server.threads.list("group-p").unwrap();
    let body = json!({
        "requestId": "r", "repos": [], "origin": { "server": "me" },
        "firstChat": { "content": "Go", "provider": "claude" }
    });
    let answer = server
        .other
        .request("here", THREAD_START, &body.to_string(), Duration::from_secs(5))
        .await
        .unwrap()
        .unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["refused"]["status"], 409);
    assert_eq!(
        answer["refused"]["message"],
        "Provider 'claude' is not available on \"Desk\". Available providers: copilot."
    );
    assert_eq!(server.threads.list("group-p").unwrap(), before);
    let db = server.front.stores.chats.as_ref().unwrap().get().unwrap();
    let sandboxes = Documents::new(db, "sandboxes").unwrap();
    assert!(sandboxes.list("_server").unwrap().is_empty());
    let enabled = json!({
        "requestId": "r2", "repos": [], "origin": { "server": "me" },
        "firstChat": { "content": "Go", "provider": "copilot" }
    });
    let answer = server
        .other
        .request("here", THREAD_START, &enabled.to_string(), Duration::from_secs(5))
        .await
        .unwrap()
        .unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["refused"]["status"], 400, "{answer}");

    let automatic = json!({
        "requestId": "r3", "repos": [], "origin": { "server": "me" },
        "firstChat": { "content": "Go", "provider": "auto" }
    });
    let answer = server
        .other
        .request("here", THREAD_START, &automatic.to_string(), Duration::from_secs(5))
        .await
        .unwrap()
        .unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["refused"]["status"], 400, "{answer}");

    sandboxes
        .put(
            "_server",
            "sb-existing",
            &json!({
                "id": "sb-existing", "workspaceId": "sandbox-sb-existing",
                "status": "ready", "requestId": "r", "createdAt": "2026-01-01T00:00:00.000Z"
            })
            .to_string(),
            0,
        )
        .unwrap();
    let answer = server
        .other
        .request("here", THREAD_START, &body.to_string(), Duration::from_secs(5))
        .await
        .unwrap()
        .unwrap();
    let answer: Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(answer["sandbox"]["id"], "sb-existing", "{answer}");
}

#[tokio::test(flavor = "multi_thread")]
async fn receiving_server_checks_images_before_making_a_sandbox() {
    let server = start_with_providers(true, true).await;
    server.linked().await;
    let db = server.front.stores.chats.as_ref().unwrap().get().unwrap();
    let sandboxes = Documents::new(db, "sandboxes").unwrap();
    let image = json!({
        "name": "picture.png", "mimeType": "image/png", "size": 8,
        "dataUrl": "data:image/png;base64,iVBORw0KGgo="
    });
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    for (id, provider, model, attachments, refused) in [
        ("r-missing", "copilot", "missing", json!([image.clone()]), true),
        ("r-image", "copilot", "", json!([image.clone()]), false),
        ("r-router", "copilot", "auto", json!([image.clone()]), false),
        ("r-vision", "copilot", "eyes", json!([image.clone()]), false),
        ("r-text", "copilot", "", json!([]), false),
        ("r-auto", "auto", "", json!([image.clone()]), false),
        ("r-codex", "codex", "", json!([image.clone()]), false),
        ("r-claude", "claude", "", json!([image]), false),
    ] {
        let body = json!({
            "requestId": id, "repos": [{ "url": format!("http://127.0.0.1:{port}/test/{id}") }], "origin": { "server": "me" },
            "firstChat": { "content": "Go", "provider": provider, "model": model, "attachments": attachments }
        });
        let answer = server
            .other
            .request("here", THREAD_START, &body.to_string(), Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        let answer: Value = serde_json::from_str(&answer).unwrap();
        if refused {
            assert_eq!(answer["refused"]["status"], 409, "{answer}");
            assert!(answer["refused"]["message"].as_str().unwrap().contains("eyes"), "{answer}");
            assert!(sandboxes.list("_server").unwrap().is_empty());
        } else {
            assert!(answer["sandbox"]["id"].as_str().is_some(), "{answer}");
        }
    }
}
