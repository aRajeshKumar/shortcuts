//! The chat apps answered by this process: what somebody writes in the group, what
//! the rest of the server is asked, and what goes back. WhatsApp, Teams and the
//! rest of the server are made up.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::common::graph::{network, page, post, sign_in, Graph, AFTER, ME, POSTS, SEND, TENANT};
use crate::common::phone::{connection, inbound, Phone};
use crate::common::queue::Queue;
use crate::common::remote::remotes;
use crate::common::{Answers, Front};
use coc_native_core::messaging::teams_state::ChannelBinding;
use coc_native_core::ralph::json::Js;
use coc_native_core::sqlite::Database;
use coc_native_core::store::process_ops::{
    insert_process_json, insert_turn_json, register_workspace_json,
};
use coc_server::agent_catalog::AgentCatalog;
use coc_server::chat_database::ChatDatabase;
use coc_server::live_config::LiveConfig;
use coc_server::messaging::{Apps, Messaging};
use coc_server::question_relay::Request;
use coc_server::stores::Stores;
use coc_server::task_queues::TaskQueues;
use coc_server::teams_connection::{Pace, TeamsConnection};
use coc_server::whatsapp_connection::WhatsAppConnection;
use serde_json::{json, Value};

const GROUP: &str = "1@g.us";
const NOW: &str = "2100-01-01T00:00:00.000Z";

struct Server {
    front: Front,
    database: Database,
    phone: Arc<Mutex<Phone>>,
    graph: Arc<Graph>,
    whatsapp: WhatsAppConnection,
    teams: TeamsConnection,
    settings: LiveConfig,
    messaging: Messaging,
    queue: Queue,
    got: Mutex<Vec<(String, Value)>>,
    data: tempfile::TempDir,
}

fn input(body: &str) -> Value {
    let body: Value = serde_json::from_str(body).unwrap();
    serde_json::from_str(body["input"].as_str().unwrap()).unwrap()
}

/// The request that a new task is for.
fn request(body: &str) -> Value {
    let body: Value = serde_json::from_str(body).unwrap();
    let task: Value = serde_json::from_str(body["task"].as_str().unwrap()).unwrap();
    let payload = &task["payload"];
    json!({
        "taskId": task["id"], "processId": task["processId"], "text": payload["prompt"],
        "followUp": payload["processId"].is_string(), "attachments": payload["attachments"],
    })
}

/// The rest of the server, which queues each request at once; `admitting` may
/// answer instead.
fn node(queue: &Queue, admitting: Option<Value>) -> Answers {
    let mut answers = queue.answers(move |_| admitting.clone());
    answers.insert("messaging-answers", json!(true).into());
    answers
}

/// A server with WhatsApp connected.
async fn start(admitting: Option<Value>) -> Server {
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().join("messaging/whatsapp/native");
    std::fs::create_dir_all(&folder).unwrap();
    let config =
        json!({ "enabled": true, "deviceName": "CoC", "groupJid": GROUP, "groupName": "Home" });
    std::fs::write(folder.join("config.json"), config.to_string()).unwrap();
    let selection = json!({ "selectedRepo": "w1", "topics": {}, "outboundIds": [] });
    std::fs::write(folder.join("state.json"), selection.to_string()).unwrap();
    let chats = ChatDatabase::default();
    chats.open(data.path().to_str().unwrap()).unwrap();
    let database = Database::open(data.path().join("processes.db"), false).unwrap();
    let workspace =
        json!({ "id": "w1", "name": "Alpha", "rootPath": data.path(), "lastSeenAt": NOW });
    register_workspace_json(&database, &workspace.to_string()).unwrap();
    let phone = Arc::<Mutex<Phone>>::default();
    let whatsapp = connection(&phone);
    let queues = TaskQueues::new(chats.clone());
    let queue = Queue::new(&queues);
    let (graph, settings) = (Graph::with_channel(), LiveConfig::default());
    let config = data.path().join("config.yaml");
    std::fs::write(&config, "features:\n  teamsAiAnswerRelay: true\n").unwrap();
    settings.open(config.to_str().unwrap(), None).unwrap();
    let short = Duration::from_millis(20);
    let pace = Pace { active: short, idle: short, idle_after: short };
    let teams = TeamsConnection::new(chats.clone(), Some(network(&graph)), pace);
    let apps = Apps {
        whatsapp: whatsapp.clone(),
        teams: teams.clone(),
        settings: settings.clone(),
        transforms: Default::default(),
        locks: Default::default(),
        remotes: remotes(&chats),
    };
    let messaging = Messaging::new(apps, chats.clone(), queues.clone(), AgentCatalog::default());
    let stores = Stores {
        whatsapp: Some(whatsapp.clone()),
        teams_connection: Some(teams.clone()),
        chats: Some(chats),
        queue: Some(queues),
        messaging: Some(messaging.clone()),
        ..Stores::default()
    };
    let front = Front::start_with("ChatService", stores, node(&queue, admitting), None).await;
    let got = Mutex::default();
    let server = Server {
        front,
        database,
        phone,
        graph,
        whatsapp,
        teams,
        settings,
        messaging,
        queue,
        got,
        data,
    };
    server.queue.change("open", json!([100]));
    server.whatsapp.configure(server.data.path()).unwrap();
    // As the start does: first what an earlier run left, then the connection.
    server.messaging.restore().await.unwrap();
    server.whatsapp.connect(false).await.unwrap();
    server
}

impl Server {
    /// Where the turn of a request came from.
    fn origin(&self, chat: &str, request: &str) -> Option<Value> {
        let origin = self.messaging.origin(chat, request)?;
        Some(serde_json::from_str(&origin.to_json()).unwrap())
    }

    async fn track(&self, job: Value) {
        self.messaging.track(&Js::from_value(&job)).await.unwrap();
    }

    /// Somebody writes in the group.
    async fn say(&self, id: &str, text: &str, reply_to: Option<&str>) {
        let message = json!({
            "chatJid": GROUP, "senderJid": GROUP, "fromMe": true, "messageId": id, "text": text,
            "quotedMessageId": reply_to,
        });
        let observer = self.phone.lock().unwrap().observer.clone().unwrap();
        observer.on_message(inbound(&message)).await;
    }

    /// Waits until WhatsApp was asked for something that contains `what`.
    async fn seen(&self, what: &str) -> String {
        for _ in 0..500 {
            let calls = self.phone.lock().unwrap().calls.clone();
            if let Some(call) = calls.iter().find(|call| call.contains(what)) {
                return call.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no {what}: {:#?}", self.phone.lock().unwrap().calls);
    }

    /// Waits until a question is in the group and a reply can answer it.
    async fn question(&self, what: &str) {
        self.seen(what).await;
        for _ in 0..500 {
            if self.messaging.questions_waiting() == 1 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("{what} does not wait for a reply");
    }

    fn count(&self, what: &str) -> usize {
        let phone = self.phone.lock().unwrap();
        phone.calls.iter().filter(|call| call.contains(what)).count()
    }

    fn asked_so_far(&self, name: &str) -> Vec<Value> {
        let mut got = self.got.lock().unwrap();
        got.extend(self.front.node_got().into_iter().map(|(path, body)| {
            let input = match path.rsplit('/').next().unwrap() {
                "queue-add" => request(&body),
                "messaging-answers" => input(&body),
                _ => Value::Null,
            };
            (path, input)
        }));
        let asked = got.iter().filter(|(path, _)| path.ends_with(&format!("/{name}")));
        asked.map(|(_, input)| input.clone()).collect()
    }

    /// What the rest of the server was asked with this query, once it was asked `count`
    /// times.
    async fn asked(&self, name: &str, count: usize) -> Vec<Value> {
        for _ in 0..500 {
            let asked = self.asked_so_far(name);
            if asked.len() >= count {
                return asked;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the rest was not asked {name} {count} times: {:?}", self.got);
    }

    /// The chat of a request, with its turns.
    fn chat(&self, id: &str, request: &str, answer: &str) {
        let chat = json!({
            "id": id, "type": "chat", "status": "completed", "promptPreview": "p", "title": "Tests",
            "startTime": NOW, "metadata": { "type": "chat", "workspaceId": "w1" },
        });
        let turns = json!([
            { "role": "user", "content": "q", "turnIndex": 0, "timestamp": NOW, "relayRequestId": request },
            { "role": "assistant", "content": answer, "turnIndex": 1, "timestamp": NOW },
        ]);
        insert_process_json(&self.database, &chat.to_string(), &turns.to_string()).unwrap();
    }

    /// Connects the Teams channel, which is bound to the chat `c`.
    async fn connect_teams(&self) {
        sign_in(self.data.path(), ME);
        self.teams.configure(self.data.path().to_str().unwrap(), "host");
        self.teams.change(json!({ "tenantId": TENANT, "enabled": true })).await.unwrap();
        let chat = json!({
            "id": "c", "type": "chat", "status": "completed", "promptPreview": "p", "title": "Tests",
            "startTime": NOW, "metadata": { "type": "chat", "workspaceId": "w1", "mode": "ask" },
        });
        insert_process_json(&self.database, &chat.to_string(), "[]").unwrap();
        self.graph.answer(SEND, 201, json!({ "id": "90" }));
        self.teams.connect(false).await.unwrap();
        let binding = ChannelBinding {
            identity: self.teams.identity().unwrap(),
            workspace_id: "w1".into(),
            process_id: "c".into(),
        };
        self.teams.bindings().unwrap().bind(&binding, || true).await.unwrap();
    }

    /// Somebody posts in the channel; CoC's replies there can be sent.
    fn post(&self, id: &str, text: &str) {
        self.graph.answer(&replies(id), 200, page(json!([])));
        self.graph.answer(&reply(id), 201, json!({ "id": format!("{id}9") }));
        self.graph.answer(POSTS, 200, page(json!([post(id, AFTER, text)])));
    }

    /// Waits until Graph was sent something that contains `what`.
    async fn sent(&self, request: &str, what: &str) {
        for _ in 0..500 {
            if self.graph.got(request).iter().any(|body| body.to_string().contains(what)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no {what}: {:#?}", self.graph.got(request));
    }

    fn ends(&self, task: &str) {
        self.queue.ends(task);
    }

    /// Starts a chat from the group, and answers its request.
    async fn request(&self) -> Value {
        self.say("M1", "Run the tests", None).await;
        let request = self.asked("queue-add", 1).await.remove(0);
        self.seen("react 1@g.us M1").await;
        request
    }
}

/// The replies to a post in the channel, as they are read.
fn replies(root: &str) -> String {
    format!("GET /beta/teams/t1/channels/c1/messages/{root}/replies?$top=50")
}

/// A reply to a post in the channel, as it is sent.
fn reply(root: &str) -> String {
    format!("{SEND}/{root}/replies")
}

#[tokio::test(flavor = "multi_thread")]
async fn the_channel_talks_to_its_chat() {
    let server = start(None).await;
    server.connect_teams().await;
    server.post("1", "Run the tests");
    let request = server.asked("queue-add", 1).await.remove(0);
    assert_eq!(
        (&request["text"], &request["processId"], &request["followUp"]),
        (&json!("Run the tests"), &json!("c"), &json!(true))
    );
    let task = request["taskId"].as_str().unwrap();
    let origin = server.origin("c", task).unwrap();
    assert_eq!((&origin["connector"], &origin["threadId"]), (&json!("teams"), &json!("1")));

    let turns = json!([
        { "role": "user", "content": "q", "turnIndex": 0, "timestamp": NOW, "relayRequestId": task },
        { "role": "assistant", "content": "All green.", "turnIndex": 1, "timestamp": NOW },
    ]);
    for turn in turns.as_array().unwrap() {
        insert_turn_json(&server.database, "c", &turn.to_string()).unwrap();
    }
    server.ends(task);
    server.sent(&reply("1"), "All green.").await;

    // A reply there goes on with the chat; CoC's own answer does not.
    let told = json!([post("2", AFTER, "Again"), post("19", AFTER, "All green.")]);
    server.graph.answer(&replies("1"), 200, page(told));
    let next = server.asked("queue-add", 2).await.remove(1);
    assert_eq!((&next["text"], &next["processId"]), (&json!("Again"), &json!("c")));

    // How a job ended is a post of its own.
    server.chat("queue_j1", "j1", "Done.");
    let task = json!([{
        "id": "j1", "type": "chat", "priority": "normal", "repoId": "w1", "processId": "queue_j1",
        "payload": { "kind": "chat", "workspaceId": "w1", "prompt": "p" }, "config": {},
    }]);
    server.queue.change("enqueue", task);
    let origin = json!({ "connector": "teams", "chatKey": origin["chatKey"] });
    let job = json!({ "workspaceId": "w1", "processId": "queue_j1", "origin": origin });
    server.track(job).await;
    server.ends("j1");
    server.sent(SEND, "Alpha").await;

    assert_eq!(server.asked("queue-add", 2).await.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_channel_follows_the_settings() {
    let server = start(None).await;
    let relay = |on: bool| {
        let value = Js::Bool(on);
        server.settings.update(&[("features.teamsAiAnswerRelay".into(), value)], &[]).unwrap();
    };
    relay(false);
    server.connect_teams().await;
    server.post("1", "Run the tests");
    server.sent(&reply("1"), "").await;
    assert!(server.asked("queue-add", 0).await.is_empty());

    relay(true);
    server.post("2", "Run them now");
    let request = server.asked("queue-add", 1).await.remove(0);
    assert_eq!(request["text"], "Run them now");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_starts_a_chat_and_its_answer_comes_back() {
    let server = start(None).await;
    let request = server.request().await;
    assert_eq!(request["followUp"], false);
    assert_eq!(
        (&request["text"], &request["attachments"]),
        (&json!("Run the tests"), &Value::Null)
    );
    let (task, chat) =
        (request["taskId"].as_str().unwrap(), request["processId"].as_str().unwrap());
    assert_eq!(chat, format!("queue_{task}"));

    server.chat(chat, task, "All **green**.");
    server.ends(task);
    let answer = server.seen("All **green**.").await;
    assert!(answer.starts_with("send 1@g.us Alpha · Tests") && answer.ends_with(" M1"), "{answer}");

    // A reply to the answer goes on with that chat.
    server.say("M2", "Again", Some("S1")).await;
    let next = server.asked("queue-add", 2).await.remove(1);
    assert_eq!((&next["followUp"], &next["processId"]), (&json!(true), &json!(chat)));
    // The same message twice is one request.
    server.say("M2", "Again", Some("S1")).await;
    server.say("M3", "help", None).await;
    server.seen("list topics").await;
    assert_eq!(server.asked("queue-add", 2).await.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn questions_go_to_the_group_and_answers_to_the_chat() {
    let server = start(None).await;
    let request = server.request().await;
    let (task, chat) =
        (request["taskId"].as_str().unwrap(), request["processId"].as_str().unwrap());
    let origin = json!({ "connector": "whatsapp", "chatKey": GROUP });
    assert_eq!(server.origin(chat, task), Some(origin));
    assert_eq!(server.origin(chat, "other"), None);

    let question = |id: &str| {
        json!({
            "questionId": id, "batchId": "b", "question": format!("Which {id}?"), "type": "select",
            "options": [{ "label": "Postgres", "value": "pg" }, { "label": "SQLite", "value": "lite" }],
        })
    };
    let ask = |request_id: &str, question: Value| {
        let request = Request { chat_id: chat.into(), request_id: request_id.into(), origin: None };
        server.messaging.ask(request, vec![Js::from_value(&question)])
    };
    // One of a turn that the group did not start.
    ask("other", question("q0")).await.unwrap();
    let posted = json!({
        "id": chat, "type": "chat", "status": "running", "promptPreview": "p", "startTime": NOW,
        "metadata": { "type": "chat", "workspaceId": "w1" }, "pendingAskUser": [question("q1")],
    });
    insert_process_json(&server.database, &posted.to_string(), "[]").unwrap();
    ask(task, question("q1")).await.unwrap();
    server.question("Which q1?").await;
    server.say("M2", "2", None).await;
    let answers = server.asked("messaging-answers", 1).await;
    assert_eq!(answers[0]["processId"], chat);
    assert_eq!(
        (&answers[0]["batchId"], &answers[0]["answers"]),
        (&json!("b"), &json!([{ "questionId": "q1", "answer": "lite" }]),)
    );
    server.seen("react 1@g.us M2").await;
    assert_eq!(server.count("Which q0?"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_group_hears_how_its_jobs_ended() {
    let server = start(None).await;
    let origin = json!({ "connector": "whatsapp", "chatKey": GROUP });
    server.chat("queue_j1", "j1", "Done.");
    let task = |id: &str| {
        json!([{
            "id": id, "type": "chat", "priority": "normal", "repoId": "w1", "processId": format!("queue_{id}"),
            "payload": { "kind": "chat", "workspaceId": "w1", "prompt": "p" }, "config": {},
        }])
    };
    server.queue.change("enqueue", task("j1"));
    let job = json!({ "workspaceId": "w1", "processId": "queue_j1", "origin": origin });
    server.track(job).await;
    server.ends("j1");
    server.seen("Alpha · Tests · ✅").await;

    // One that was over before it was tracked.
    server.chat("queue_j2", "j2", "Done.");
    server.queue.change("enqueue", task("j2"));
    server.ends("j2");
    let job =
        json!({ "workspaceId": "w1", "processId": "queue_j2", "origin": origin, "taskId": "j2" });
    server.track(job).await;
    // A job of one task is a compaction.
    server.seen("Alpha · Tests · Compaction · ✅").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_nobody_knows_of_is_not_sent_again() {
    let failed = json!({ "error": { "code": "internal", "message": "gone" } });
    let server = start(Some(failed)).await;
    server.say("M1", "Run the tests", None).await;
    server.seen("WhatsApp request admission is unconfirmed").await;

    let refused = json!({ "result": { "refused": "no" } });
    let server = start(Some(refused)).await;
    server.say("M1", "Run the tests", None).await;
    server.seen("Could not queue the request. Please try again. M1").await;
    assert_eq!(server.count("react"), 0);
}
