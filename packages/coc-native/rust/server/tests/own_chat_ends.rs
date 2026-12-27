//! Stopping a chat's work on a server without Node, as far as no turn runs;
//! `rust-front-approval-cards.conformance.test.ts` of coc stops running ones.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use coc_base::service_owner::ServiceOwners;
use coc_base::store_owner::StoreOwners;
use coc_native_core::ralph::json::Js;
use coc_native_core::store::documents::Documents;
use coc_native_core::store::process_ops::{get_process_head_json, insert_process_json};
use coc_native_core::store::queue::has_open_task;
use coc_server::own_answers::OwnAnswers;
use coc_server::rpc::Upstream;
use coc_server::services::chat_queue::ChatQueue;
use coc_server::services::chat_reads::ChatReads;
use coc_server::services::chat_send::Sends;
use coc_server::services::{self, Answer, Codec, Registry};
use coc_server::stores::Stores;
use coc_server::without_node::stand_in;
use hyper::header::HeaderValue;
use serde_json::{json, Value};

const STOP_CHAT: &str = "coc.v1.ChatService/StopChat";
const UPDATE_QUEUE: &str = "coc.v1.ChatService/UpdateQueue";
const GET_CHAT: &str = "coc.v1.ChatService/GetChat";

struct Setup {
    dir: tempfile::TempDir,
    stores: Stores,
    own: Arc<OwnAnswers>,
}

/// A server whose queues start nothing by themselves.
fn setup() -> Setup {
    setup_in(tempfile::tempdir().unwrap())
}

/// [`setup`] on the data in `dir`.
fn setup_in(dir: tempfile::TempDir) -> Setup {
    let data = dir.path().to_str().unwrap().to_owned();
    let config = dir.path().join("config.yaml").to_str().unwrap().to_owned();
    std::fs::write(&config, "{}").unwrap();
    let stores = Stores::for_owners(&StoreOwners::from_env(|_| Some("server".to_owned())).unwrap());
    stores.settings.as_ref().unwrap().open(&config, None).unwrap();
    stores.chats.as_ref().unwrap().open(&data).unwrap();
    let place = (data, config);
    let host = "127.0.0.1".to_owned();
    let own = OwnAnswers::new(
        stores.clone(),
        Arc::default(),
        place,
        host,
        dir.path(),
        Default::default(),
    );
    Setup { own: Arc::new(own.unwrap()), dir, stores }
}

impl Setup {
    /// The server again on the same data, as after a restart.
    fn restart(self) -> Setup {
        let Setup { dir, .. } = self;
        setup_in(dir)
    }

    /// Where this process answers in Node's place, as a server without Node
    /// has it.
    async fn node(&self) -> Upstream {
        let addr = stand_in(Arc::clone(&self.own)).await.unwrap();
        Upstream { addr, secret: HeaderValue::from_static("s") }
    }

    /// ChatService's StopChat, as a client calls it.
    async fn stop_chat(&self, request: Value) -> Value {
        self.call(STOP_CHAT, request).await
    }

    /// A method of ChatService, as a client calls it.
    async fn call(&self, method: &str, request: Value) -> Value {
        let owners = [("COC_SERVICE_OWNER_CHAT_SERVICE".to_owned(), "server".to_owned())];
        let owners = ServiceOwners::from_vars(services::SERVED, owners).unwrap();
        let registry = Registry::for_owners(&owners, &self.node().await, &self.stores);
        match registry.handler(method).unwrap()(Codec::Json, Bytes::from(request.to_string())).await
        {
            Answer::Message(bytes) => serde_json::from_slice(&bytes).unwrap(),
            other => panic!("{other:?}"),
        }
    }

    /// UpdateQueue with `request`, for the queue of `repo` ("": of every repo).
    async fn update_queue(&self, repo: &str, request: Value) -> Value {
        let mut request = request;
        request["repoId"] = repo.into();
        self.call(UPDATE_QUEUE, request).await
    }

    /// The repo of the queue of the folder `folder`.
    fn repo_of(&self, folder: &str) -> String {
        let queues = self.stores.queue.as_ref().unwrap();
        let repo = |queue: coc_server::task_queues::RepoQueue| {
            queue.root_path.ends_with(folder).then(|| queue.repo_id.to_owned())
        };
        queues.read(None, repo).into_iter().flatten().next().unwrap()
    }

    /// A folder of the data folder, made.
    fn folder(&self, name: &str) -> String {
        let folder = self.dir.path().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        folder.to_str().unwrap().to_owned()
    }

    /// Queue the first turn of a new chat in `folder`; its chat.
    async fn new_chat(&self, folder: &str) -> String {
        let task = json!({
            "type": "chat", "priority": "normal", "config": {},
            "payload": { "kind": "chat", "mode": "ask", "prompt": "Hi", "workingDirectory": folder },
        });
        let queued = self.ask("queue-add", json!({ "task": task.to_string() })).await;
        format!("queue_{}", queued["id"].as_str().unwrap_or_else(|| panic!("{queued}")))
    }

    /// Queue a script in `folder`; its task.
    async fn script(&self, folder: &str) -> String {
        let task = json!({
            "type": "run-script", "priority": "low", "config": {},
            "payload": { "kind": "run-script", "script": "true", "workingDirectory": folder },
        });
        let queued = self.ask("queue-add", json!({ "task": task.to_string() })).await;
        queued["id"].as_str().unwrap_or_else(|| panic!("{queued}")).to_owned()
    }

    /// Queue a new chat whose task gets the id `task`, as a start that is
    /// repeated after a restart (a sandbox's first chat, an agent's new chat)
    /// asks for it; the task's id.
    async fn queue_once(&self, task: &str) -> String {
        let chats = self.stores.chats.clone().unwrap();
        let reads = ChatReads::new(chats, self.node().await, None);
        let queues = self.stores.queue.clone().unwrap();
        let queue = ChatQueue { reads, queues, sends: Sends::default(), delivery: None };
        let folder = self.dir.path().to_str().unwrap();
        let spec = json!({
            "type": "chat", "priority": "normal",
            "payload": { "kind": "chat", "mode": "ask", "prompt": "Hi", "workingDirectory": folder },
        });
        queue.add_task(Js::from_value(&spec), Some(task)).await.unwrap()
    }

    /// How many waiting or running tasks have the id `task`.
    fn tasks_named(&self, task: &str) -> usize {
        let queues = self.stores.queue.as_ref().unwrap();
        let named = |queue: coc_server::task_queues::RepoQueue| {
            let tasks = queue.tasks.items().chain(queue.tasks.running());
            tasks.filter(|item| item.prop("id").js_string() == task).count()
        };
        queues.read(None, named).into_iter().sum()
    }

    /// Start `task`, the next of the first queue, as the queue would.
    async fn start(&self, task: &str) {
        let queues = self.stores.queue.as_ref().unwrap();
        let queue = queues.read(None, |queue| queue.id)[0];
        // Only a start that knows the queue as it is counts.
        let mut seen = 0;
        while self.task(task).as_deref() != Some("running") {
            let start = json!({ "queue": queue, "seen": seen, "item": task });
            self.ask("queue-start", start).await;
            seen += 1;
            assert!(seen < 100, "the task does not start");
        }
    }

    /// The receipts that SendMessage leaves for what the person sent to `chat`.
    fn receipts(&self, chat: &str, messages: &[&str]) {
        let database = self.stores.chats.as_ref().unwrap().get().unwrap();
        let receipts = Documents::new(database, "chat-message-receipts").unwrap();
        for id in messages {
            receipts.put("ws", id, &json!({ "chatId": chat }).to_string(), 0).unwrap();
        }
    }

    /// Whether a task of `chat` waits or runs, as stored.
    fn has_open_task(&self, chat: &str) -> bool {
        let database = self.stores.chats.as_ref().unwrap().get().unwrap();
        has_open_task(&database, chat).unwrap()
    }

    fn chat(&self, id: &str, status: &str, waiting: Value) {
        let folder = self.dir.path().to_str().unwrap();
        let chat = json!({
            "id": id, "type": "chat", "promptPreview": "Hi", "fullPrompt": "Hi", "status": status,
            "startTime": "2026-01-01T00:00:00.000Z", "workingDirectory": folder,
            "metadata": { "type": "chat", "workspaceId": "ws" }, "pendingMessages": waiting,
        });
        let database = self.stores.chats.as_ref().unwrap().get().unwrap();
        insert_process_json(&database, &chat.to_string(), "[]").unwrap();
    }

    fn stored(&self, id: &str) -> Value {
        self.record(id).unwrap_or_else(|| panic!("no chat {id}"))
    }

    fn record(&self, id: &str) -> Option<Value> {
        let database = self.stores.chats.as_ref().unwrap().get().unwrap();
        let head = get_process_head_json(&database, id, false).unwrap()?;
        Some(serde_json::from_str(&head).unwrap())
    }

    /// Queue a turn of `chat`; its task.
    async fn queue(&self, chat: &str) -> String {
        let folder = self.dir.path().to_str().unwrap();
        let task = json!({
            "type": "chat", "priority": "normal", "config": {}, "processId": chat,
            "payload": { "kind": "chat", "mode": "ask", "prompt": "Hi", "processId": chat, "workingDirectory": folder },
        });
        let queued = self.ask("queue-add", json!({ "task": task.to_string() })).await;
        queued["id"].as_str().unwrap_or_else(|| panic!("{queued}")).to_owned()
    }

    /// The status of `task`.
    fn task(&self, task: &str) -> Option<String> {
        let queues = self.stores.queue.as_ref().unwrap();
        let status = |queue: coc_server::task_queues::RepoQueue| {
            queue.tasks.task(task).map(|task| task.prop("status").js_string())
        };
        queues.read(None, status).into_iter().flatten().next()
    }

    async fn ask(&self, name: &str, body: Value) -> Value {
        self.own.answer(name, &body).await.expect("answered without Node").unwrap()
    }

    async fn act(&self, chat: &str, act: &str, args: Value) -> Value {
        self.ask("chat-act", json!({ "chatId": chat, "act": act, "args": args })).await
    }
}

/// The texts a StopChat answer hands back; none when it has no such field.
fn restored(stopped: &Value) -> Vec<String> {
    serde_json::from_value(stopped["restoredMessages"].clone()).unwrap_or_default()
}

fn message(id: &str, content: &str, more: Value) -> Value {
    let mut message =
        json!({ "id": id, "content": content, "createdAt": "2026-01-01T00:00:00.000Z" });
    message.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    message
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stop_gives_back_what_the_person_sent_and_keeps_the_rest() {
    let server = setup();
    let ours = [
        message("result", "A thread is done", json!({ "relayRequestId": "r" })),
        message("cron", "Look", json!({ "context": { "source": "cron" } })),
        message("other", "Hey", json!({ "relayFrom": { "chatId": "c" } })),
    ];
    let mut waiting = ours.to_vec();
    waiting.insert(0, message("one", "wrapped: first", json!({ "displayContent": " first " })));
    waiting.push(message("two", "second", json!({ "context": { "files": ["a"] } })));
    waiting.push(message("blank", " ", json!({})));
    server.chat("queue_a", "running", json!(waiting));
    server.chat("queue_b", "running", json!([]));
    let (first, second) = (server.queue("queue_a").await, server.queue("queue_a").await);
    let others = server.queue("queue_b").await;

    let done = server.act("queue_a", "stop", Value::Null).await;
    assert_eq!(done, json!({ "done": { "restoredMessages": ["first", "second"] } }));
    let chat = server.stored("queue_a");
    assert_eq!(chat["status"], "cancelled");
    assert!(chat["endTime"].is_string());
    let left: Vec<&Value> =
        chat["pendingMessages"].as_array().unwrap().iter().map(|m| &m["id"]).collect();
    assert_eq!(left, ["result", "cron", "other"]);
    for task in [&first, &second] {
        assert_eq!(server.task(task).as_deref(), Some("cancelled"));
    }
    assert_eq!(server.task(&others).as_deref(), Some("queued"));
    assert_eq!(server.stored("queue_b")["status"], "running");

    // Nothing is left to stop: what CoC has for the chat is not work of now.
    let again = server.act("queue_a", "stop", Value::Null).await;
    assert_eq!(
        again["refused"],
        json!({ "status": 409, "code": "CONFLICT", "message": "Process is already in terminal state: cancelled" })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_projects_stop_keeps_what_waits_and_the_stop_button_still_gives_it_back() {
    let server = setup();
    let file = json!([{ "type": "file", "path": "a.txt", "displayName": "a.txt" }]);
    let waiting = [
        message("one", "first", json!({ "mode": "ask", "model": "m-1", "attachments": file })),
        message("result", "A thread is done", json!({ "relayRequestId": "result" })),
        message("two", "second", json!({})),
    ];
    server.chat("queue_a", "running", json!(waiting));
    let task = server.queue("queue_a").await;

    // How a project's pause and RestartProjectChat stop a chat.
    let stop = json!({ "chatId": "queue_a", "action": "stop" });
    assert_eq!(server.ask("project-chat", stop).await, json!({ "failed": null }));
    let chat = server.stored("queue_a");
    assert_eq!(chat["status"], "cancelled");
    assert_eq!(chat["pendingMessages"], json!(waiting));
    assert_eq!(server.task(&task).as_deref(), Some("cancelled"));

    // While it is stopped the person can still take theirs back with Stop.
    let done = server.act("queue_a", "stop", Value::Null).await;
    assert_eq!(done, json!({ "done": { "restoredMessages": ["first", "second"] } }));
    let left = server.stored("queue_a")["pendingMessages"].clone();
    assert_eq!(left, json!([waiting[1]]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_finished_chat_keeps_its_status_when_what_waits_is_stopped() {
    let server = setup();
    server.chat("queue_a", "completed", json!([]));
    let task = server.queue("queue_a").await;
    assert_eq!(server.act("queue_a", "stop", Value::Null).await, json!({ "done": {} }));
    assert_eq!(server.task(&task).as_deref(), Some("cancelled"));
    assert_eq!(server.stored("queue_a")["status"], "completed");
    let none = server.act("queue_none", "stop", Value::Null).await;
    assert_eq!(none["refused"]["status"], 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn work_that_must_not_be_stopped_goes_on() {
    let server = setup();
    let queues = server.stores.queue.as_ref().unwrap();
    for (chat, kind, config) in
        [("queue_a", "compact", json!({})), ("queue_b", "chat", json!({ "cancelRunning": false }))]
    {
        server.chat(chat, "running", json!([message("m", "wait", json!({}))]));
        let folder = server.dir.path().to_str().unwrap();
        let task = json!({
            "type": "chat", "priority": "normal", "config": config, "processId": chat,
            "payload": { "kind": kind, "processId": chat, "workingDirectory": folder },
        });
        let queued = server.ask("queue-add", json!({ "task": task.to_string() })).await;
        let task = queued["id"].as_str().unwrap();
        let queue = queues.read(None, |queue| queue.id)[0];
        // Only a start that knows the queue as it is counts.
        let mut seen = 0;
        while server.task(task).as_deref() != Some("running") {
            let start = json!({ "queue": queue, "seen": seen, "item": task });
            server.ask("queue-start", start).await;
            seen += 1;
            assert!(seen < 100, "the task does not start");
        }
        let refused = server.act(chat, "stop", Value::Null).await;
        assert_eq!(refused["refused"]["status"], 409, "{refused}");
        assert_eq!(server.task(task).as_deref(), Some("running"));
        let stored = server.stored(chat);
        assert_eq!(stored["status"], "running");
        assert_eq!(stored["pendingMessages"].as_array().unwrap().len(), 1);
    }

    let missing = server.act("queue_x", "force-fail", json!({ "task": "x" })).await;
    let message = "Task not found or not running";
    assert_eq!(missing, json!({ "refused": { "status": 404, "message": message } }));
    let failed = server.act("", "force-fail-running", json!({ "reason": " Lost " })).await;
    assert_eq!(failed, json!({ "done": 2 }));
    for chat in ["queue_a", "queue_b"] {
        let stored = server.stored(chat);
        assert_eq!((&stored["status"], &stored["error"]), (&json!("failed"), &json!("Lost")));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_chat_with_keep_queued_keeps_what_waits_and_without_it_gives_it_back() {
    let server = setup();
    let waiting = json!([message("one", "first", json!({})), message("two", "second", json!({}))]);
    for chat in ["queue_a", "queue_b"] {
        server.chat(chat, "running", waiting.clone());
    }
    let (kept, given) = (server.queue("queue_a").await, server.queue("queue_b").await);

    // A list's Cancel, the queue panel, a tool: the messages stay in the chat.
    let stopped = server.stop_chat(json!({ "id": "queue_a", "keepQueued": true })).await;
    assert_eq!(restored(&stopped), Vec::<String>::new());
    assert_eq!(stopped["chat"]["id"], "queue_a");
    let chat = server.stored("queue_a");
    assert_eq!(chat["status"], "cancelled");
    assert_eq!(chat["pendingMessages"], waiting);
    assert_eq!(server.task(&kept).as_deref(), Some("cancelled"));

    // The chat page's Stop, and clients that do not know the field: the texts
    // come back for the composer and leave the chat.
    let stopped = server.stop_chat(json!({ "id": "queue_b" })).await;
    assert_eq!(restored(&stopped), ["first", "second"]);
    let chat = server.stored("queue_b");
    assert_eq!(chat["status"], "cancelled");
    assert_eq!(chat["pendingMessages"].as_array().map_or(0, Vec::len), 0, "{chat}");
    assert_eq!(server.task(&given).as_deref(), Some("cancelled"));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_keep_queued_kept_starts_nothing_by_itself_also_after_a_restart() {
    let server = setup();
    let waiting = [
        message("one", "first", json!({})),
        message("two", "second", json!({})),
        message("three", "third", json!({})),
    ];
    server.chat("queue_a", "running", json!(waiting));
    server.receipts("queue_a", &["one", "two", "three"]);
    server.queue("queue_a").await;
    assert!(server.has_open_task("queue_a"));

    let stopped = server.stop_chat(json!({ "id": "queue_a", "keepQueued": true })).await;
    assert_eq!(restored(&stopped), Vec::<String>::new());
    // The stopped chat gives none of them a turn; they wait, shown in it, and
    // the person can still take one away there.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!server.has_open_task("queue_a"));
    assert_eq!(server.stored("queue_a")["pendingMessages"], json!(waiting));
    let removed = server.act("queue_a", "delete-queued", json!({ "message": "two" })).await;
    assert_eq!(removed, json!({ "done": null }));
    let left = json!([waiting[0], waiting[2]]);
    assert_eq!(server.stored("queue_a")["pendingMessages"], left);

    // A restart sees to messages that wait without a task: a stopped chat's
    // keep waiting for its next turn (`chat_delivery` and `turn_after` test
    // that they run after it, in order, once).
    let server = server.restart();
    let delivery = server.stores.chat_delivery.clone().unwrap();
    delivery.start(server.node().await).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!server.has_open_task("queue_a"));
    let chat = server.stored("queue_a");
    assert_eq!(chat["status"], "cancelled");
    assert_eq!(chat["pendingMessages"], left);
}

#[tokio::test(flavor = "multi_thread")]
async fn clearing_a_queue_ends_its_chats_as_a_stop_while_they_wait_does() {
    let server = setup();
    let root = server.dir.path().to_str().unwrap().to_owned();
    // A chat whose turn runs, with a later message that waits behind it.
    server.chat("queue_runs", "running", json!([]));
    let runs = server.queue("queue_runs").await;
    server.start(&runs).await;
    let behind = server.queue("queue_runs").await;
    let new = server.new_chat(&root).await;
    let frozen = server.new_chat(&root).await;
    let queue = server.stores.queue.as_ref().unwrap().read(None, |queue| queue.id)[0];
    let freeze = json!({ "queue": queue, "op": "freezeTask", "args": [&frozen["queue_".len()..]] });
    assert_eq!(server.ask("queue-change", freeze).await, json!({ "results": [true] }));
    let script = server.script(&root).await;
    // Later messages of chats that ran: each is its chat's turn already, so
    // the chat runs (`chat_delivery`). One has typed messages waiting, and so
    // has a twin that StopChat stops instead.
    server.chat("queue_done", "running", json!([]));
    let typed = json!([message("m", "and then", json!({}))]);
    for chat in ["queue_typed", "queue_twin"] {
        server.chat(chat, "running", typed.clone());
    }
    for chat in ["queue_done", "queue_typed", "queue_twin"] {
        server.queue(chat).await;
    }
    server.stop_chat(json!({ "id": "queue_twin", "keepQueued": true })).await;

    let repo = server.repo_of(&root);
    let cleared = server.update_queue(&repo, json!({ "clearQueued": true })).await;
    assert!(cleared["cleared"].as_i64() > Some(0), "{cleared}");
    for chat in [&new, &frozen] {
        let ended = server.stored(chat);
        assert_eq!(ended["status"], "cancelled", "{ended}");
        assert!(ended["endTime"].is_string(), "{ended}");
        assert!(!server.has_open_task(chat));
    }
    let shown = server.call(GET_CHAT, json!({ "id": new })).await;
    assert_eq!(shown["chat"]["state"], "CHAT_STATE_IDLE", "{shown}");
    // A script has no chat: its task just goes.
    assert_eq!(server.task(&script).as_deref(), Some("cancelled"));
    assert!(server.record(&format!("queue_{script}")).is_none());
    // The chat of a later message ends as StopChat with `keep_queued` ends
    // it: cancelled, and what the person typed waits for its next turn.
    assert_eq!(server.stored("queue_done")["status"], "cancelled");
    assert!(!server.has_open_task("queue_done"));
    let [kept, twin] = ["queue_typed", "queue_twin"].map(|chat| server.stored(chat));
    assert_eq!((&kept["status"], &kept["pendingMessages"]), (&json!("cancelled"), &typed));
    assert_eq!(
        (&kept["status"], &kept["pendingMessages"]),
        (&twin["status"], &twin["pendingMessages"])
    );
    // A turn that runs goes on; what waited behind it is gone.
    assert_eq!(server.task(&runs).as_deref(), Some("running"));
    assert_eq!(server.task(&behind).as_deref(), Some("cancelled"));
    assert_eq!(server.stored("queue_runs")["status"], "running");
}

#[tokio::test(flavor = "multi_thread")]
async fn clearing_every_queue_ends_the_chats_of_each_which_clearing_history_deletes() {
    let server = setup();
    let (a, b) = (server.folder("a"), server.folder("b"));
    let (first, second) = (server.new_chat(&a).await, server.new_chat(&b).await);
    assert_eq!(server.stores.queue.as_ref().unwrap().read(None, |queue| queue.id).len(), 2);

    let cleared = server.update_queue("", json!({ "clearQueued": true })).await;
    assert_eq!(cleared["cleared"], 2, "{cleared}");
    for chat in [&first, &second] {
        assert_eq!(server.stored(chat)["status"], "cancelled");
    }

    // They are finished now; a chat that waits is not.
    let waits = server.new_chat(&a).await;
    let cleared = server.update_queue("", json!({ "clearHistory": true })).await;
    assert_eq!(cleared["cleared"], 2, "{cleared}");
    assert!(server.record(&first).is_none() && server.record(&second).is_none());
    assert_eq!(server.stored(&waits)["status"], "queued");
    assert!(server.has_open_task(&waits));
}

#[tokio::test(flavor = "multi_thread")]
async fn chats_cleared_after_a_restart_end_and_stay_ended() {
    let server = setup();
    let root = server.dir.path().to_str().unwrap().to_owned();
    let new = server.new_chat(&root).await;
    server.chat("queue_done", "running", json!([]));
    server.queue("queue_done").await;
    let typed = json!([message("m", "and then", json!({}))]);
    server.chat("queue_typed", "running", typed.clone());
    server.receipts("queue_typed", &["m"]);
    server.queue("queue_typed").await;

    // The start brings their tasks back, so they still wait.
    let server = server.restart();
    server.own.restore().unwrap();
    for chat in [new.as_str(), "queue_done", "queue_typed"] {
        assert!(server.has_open_task(chat), "{chat}");
        assert_eq!(server.stored(chat)["status"], "queued", "{chat}");
    }

    let repo = server.repo_of(&root);
    server.update_queue(&repo, json!({ "clearQueued": true })).await;
    let ended = [new.as_str(), "queue_done", "queue_typed"];
    for chat in ended {
        assert_eq!(server.stored(chat)["status"], "cancelled", "{chat}");
    }

    // The next start brings none of them back, and gives the typed message
    // no task: it waits for the chat's next turn.
    let server = server.restart();
    server.own.restore().unwrap();
    let delivery = server.stores.chat_delivery.clone().unwrap();
    delivery.start(server.node().await).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    for chat in ended {
        assert!(!server.has_open_task(chat), "{chat}");
        assert_eq!(server.stored(chat)["status"], "cancelled", "{chat}");
    }
    assert_eq!(server.stored("queue_typed")["pendingMessages"], typed);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_cut_off_before_its_task_was_stored_is_queued_once_after_a_restart() {
    let server = setup();
    // A new chat is stored before its task: the server stopped in between.
    server.chat("queue_first-a", "queued", json!([]));
    assert!(!server.has_open_task("queue_first-a"));

    // The start leaves the chat as it is, for the start to be repeated.
    let server = server.restart();
    server.own.restore().unwrap();
    assert_eq!(server.stored("queue_first-a")["status"], "queued");
    for _ in 0..2 {
        assert_eq!(server.queue_once("first-a").await, "first-a");
    }
    assert_eq!(server.tasks_named("first-a"), 1);
    assert_eq!(server.task("first-a").as_deref(), Some("queued"));
    server.start("first-a").await;
    assert_eq!(server.tasks_named("first-a"), 1);
}
