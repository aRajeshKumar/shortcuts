//! Asking other servers for a thread's sandbox over the event channel, and
//! being asked. That a thread starts once with real servers that are killed is
//! coc's `test/conformance/rust-front-thread-starts.conformance.test.ts`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::common::remote::Remote;
use crate::common::{Answers, Front};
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
}

impl Inbound for There {
    fn handle(&self, _: &str, event: PeerEvent) -> HandleFuture {
        if event.r#type != THREAD_START {
            return Box::pin(async { Err("nothing here".to_owned()) });
        }
        self.asked.lock().unwrap().push(serde_json::from_str(&event.payload_json).unwrap());
        let answer = self.answer.lock().unwrap().as_ref().map(Value::to_string);
        Box::pin(async move { Ok(answer) })
    }
}

struct Server {
    front: Front,
    threads: Documents,
    there: There,
    far: String,
    other: PeerChannel,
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
    let mut options = Options::new("there", None);
    options.retry_max = Duration::from_millis(200);
    let there = There::default();
    let other = PeerChannel::open(options, Arc::new(there.clone())).unwrap();
    other.set_peers(vec![Peer { identity: "here".into(), url: front.url() }]);
    Server { front, threads, there, far, other, _data: data }
}

impl Server {
    /// Asks for the sandbox of a new thread; answers the refusal and the stored thread.
    async fn ask(&self, id: &str, identity: &str) -> (Value, Option<Value>) {
        let link = json!({
            "id": id, "projectId": "group-p", "serverId": self.far, "sandboxId": "", "title": "T",
            "state": "preparing", "createdAt": "2999-01-01T00:00:00.000Z", "firstChatOnHost": true,
            "ask": { "body": { "requestId": id }, "copy": [], "identity": identity },
        });
        self.threads.put("group-p", id, &link.to_string(), 0).unwrap();
        let body = json!({ "projectId": "group-p", "id": id });
        let answer = self.front.store("sandboxes/ask-thread", body).await["result"].clone();
        let kept = self.threads.get("group-p", id).unwrap();
        (answer, kept.map(|link| serde_json::from_str(&link).unwrap()))
    }

    /// Waits for the link to the other server.
    async fn linked(&self) {
        *self.there.answer.lock().unwrap() =
            Some(json!({ "refused": { "status": 429, "message": "full" } }));
        for n in 0..500 {
            let (answer, _) = self.ask(&format!("rcwait{n}"), "there").await;
            if answer == json!({ "status": 429, "message": "full" }) {
                self.there.asked.lock().unwrap().clear();
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("never linked");
    }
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
