//! Forking and moving a chat with `ChatService` (`services/chat_edits.rs`):
//! what waits in it runs once, and a move takes the pins of its messages, its
//! side notes and its stop along. Node's `chat-act` is stood in for by what
//! Node does (`chat-actions.ts`, `chat-updates.ts`): the same store functions
//! on the same database.

use std::path::{Path, PathBuf};

use crate::common::{Front, NodeAnswer};
use base64::prelude::{Engine, BASE64_STANDARD};
use coc_api::v1::{Chat, ListChatsResponse};
use coc_api::Message;
use coc_native_core::chat_tools::side_notes::SideNotes;
use coc_native_core::ralph::json::Js;
use coc_native_core::sqlite::Database;
use coc_native_core::store::process::set_turn_pinned;
use coc_native_core::store::process_ops::{
    change_process_json, fork_process, get_process_json, insert_process_json,
    register_workspace_json, ForkOptions,
};
use serde_json::{json, Value};

const AT: &str = "2026-01-01T00:00:00.000Z";
const AT_PIN: &str = "2026-01-02T00:00:00.000Z";
const PROJECT: &str = "group-a";

/// Node's `chat-context`: nothing of the asked chats is live.
fn chat_context(body: &str) -> String {
    let body: Value = serde_json::from_str(body).unwrap();
    let ids = body["chats"].as_array().unwrap().iter().map(|chat| chat["id"].as_str().unwrap());
    let chats = ids.map(|id| Chat { id: id.to_owned(), ..Default::default() });
    let chats = ListChatsResponse { chats: chats.collect(), ..Default::default() };
    let chats = BASE64_STANDARD.encode(chats.encode_to_vec());
    json!({ "result": { "chats": chats, "running": [], "live": null } }).to_string()
}

fn open(data: &Path) -> Database {
    Database::open(data.join("processes.db"), false).unwrap()
}

/// Node's `chat-act` "fork" and "move": a copy named after the act, and for a
/// move the old chat archived, with what Node writes of it.
fn chat_act(data: PathBuf) -> NodeAnswer {
    NodeAnswer::reply(move |body| {
        let body: Value = serde_json::from_str(body).unwrap();
        let database = open(&data);
        let (chat, act) = (body["chatId"].as_str().unwrap(), body["act"].as_str().unwrap());
        let copy = format!("{act}-{chat}");
        let options = match act {
            "fork" => ForkOptions::default(),
            "move" => ForkOptions {
                workspace_id: body["args"]["workspace"].as_str().map(str::to_owned),
                working_directory: Some(data.to_str().unwrap().to_owned()),
                keep_title: true,
            },
            other => panic!("Node was asked to {other}"),
        };
        fork_process(&database, chat, &copy, None, &options, AT).unwrap();
        if act == "move" {
            let before = stored(&database, chat)["metadata"].clone();
            let mut metadata = before.clone();
            metadata["movedToProcessId"] = json!(copy);
            let updates = json!({ "archived": true, "metadata": metadata }).to_string();
            let keys = ["archived".to_owned(), "metadata".to_owned()];
            change_process_json(&database, chat, &updates, &keys, &before.to_string()).unwrap();
        }
        json!({ "result": { "done": copy } }).to_string()
    })
}

fn stored(database: &Database, id: &str) -> Value {
    serde_json::from_str(&get_process_json(database, id).unwrap().unwrap()).unwrap()
}

fn waiting_in(chat: &Value) -> Vec<Value> {
    chat["pendingMessages"].as_array().cloned().unwrap_or_default()
}

/// The project chat `main` of a paused project: the pause stopped its turn 3,
/// it has a side note and a pinned message, and two typed messages wait, the
/// second with a file the server saved for it. The pause also stopped `other`.
fn paused_project(data: &Path) -> (Database, Vec<Value>) {
    let folder = data.join("repos").join(PROJECT);
    std::fs::create_dir_all(&folder).unwrap();
    let file = json!({
        "name": "A", "members": [], "orchestratorProcessId": "main",
        "pausedAt": AT, "pausedChats": ["main", "other"],
    });
    std::fs::write(folder.join("group.json"), file.to_string()).unwrap();
    let database = open(data);
    for (id, root) in [(PROJECT, &folder), ("repo-b", &data.join("b"))] {
        let workspace = json!({ "id": id, "name": id, "rootPath": root });
        register_workspace_json(&database, &workspace.to_string()).unwrap();
    }
    let saved = data.join("coc-attach-1");
    std::fs::create_dir_all(&saved).unwrap();
    std::fs::write(saved.join("notes.txt"), "the notes").unwrap();
    let path = saved.join("notes.txt").to_str().unwrap().to_owned();
    let waiting = vec![
        json!({ "id": "m1", "content": "first", "createdAt": AT, "mode": "autopilot" }),
        json!({
            "id": "m2", "content": "second", "createdAt": AT, "mode": "autopilot",
            "prompt": format!("second\n\nnotes.txt: {path}"),
            "attachments": [{ "path": path, "displayName": "notes.txt" }],
            "imageTempDir": saved.to_str().unwrap(),
        }),
    ];
    let turn = |index: i64, role: &str| {
        json!({
            "role": role, "content": format!("{role} {index}"), "timestamp": AT,
            "turnIndex": index, "timeline": [],
        })
    };
    let mut turns = vec![turn(0, "user"), turn(1, "assistant"), turn(2, "user")];
    let mut stopped = turn(3, "assistant");
    stopped["interrupted"] = json!(true);
    turns.push(stopped);
    for (id, waiting) in [("main", json!(waiting)), ("other", json!([]))] {
        let chat = json!({
            "id": id, "type": "chat", "promptPreview": id, "fullPrompt": id,
            "status": "cancelled", "startTime": AT, "pendingMessages": waiting,
            "metadata": { "type": "chat", "workspaceId": PROJECT, "mode": "autopilot" },
        });
        insert_process_json(&database, &chat.to_string(), &json!(turns).to_string()).unwrap();
    }
    // An insert takes no pins: one is set as a person sets it.
    set_turn_pinned(&database, "main", 1, Some(AT_PIN)).unwrap();
    assert_eq!(stored(&database, "main")["conversationTurns"][1]["pinnedAt"], AT_PIN);
    let notes = SideNotes::new(data.to_str().unwrap(), PROJECT, "main");
    notes.add(&Js::obj(vec![("answer", Js::str("an answer"))]), "n1", AT).unwrap();
    (database, waiting)
}

fn paused_chats(data: &Path) -> Value {
    let file = std::fs::read_to_string(data.join("repos").join(PROJECT).join("group.json"));
    serde_json::from_str::<Value>(&file.unwrap()).unwrap()["pausedChats"].clone()
}

async fn front(data: &Path) -> Front {
    let answers = [
        ("chat-context", NodeAnswer::reply(chat_context)),
        ("chat-act", chat_act(data.to_owned())),
    ];
    let front = Front::start_answering("CHAT_SERVICE", answers).await;
    front.store("sqlite/open", json!({ "dataDir": data })).await;
    front
}

/// The queries and events Node got, by name.
fn asked(front: &Front) -> Vec<(String, Value)> {
    let got = front.node_got().into_iter();
    let name = |path: String| path.rsplit_once('/').unwrap().1.to_owned();
    let body = |body: String| serde_json::from_str(&body).unwrap_or(Value::Null);
    got.map(|(path, text)| (name(path), body(text))).collect()
}

#[tokio::test]
async fn a_fork_starts_without_what_waits_in_the_chat() {
    let data = tempfile::tempdir().unwrap();
    let front = front(data.path()).await;
    let (database, waiting) = paused_project(data.path());

    let forked = front.rpc("ChatService/ForkChat", json!({ "chatId": "main" })).await;
    assert_eq!(forked["chat"]["id"], "fork-main", "{forked}");
    let fork = stored(&database, "fork-main");
    assert_eq!(waiting_in(&fork), Vec::<Value>::new(), "only the chat itself runs them");
    assert_eq!(waiting_in(&stored(&database, "main")), waiting, "with the file");
    // As a fork has always been: no pins, no side notes, not stopped.
    assert_eq!(fork["status"], "completed");
    let turns = fork["conversationTurns"].as_array().unwrap();
    assert!(turns.iter().all(|turn| turn["pinnedAt"].is_null()));
    let notes = SideNotes::new(data.path().to_str().unwrap(), PROJECT, "fork-main");
    assert!(notes.list().is_empty());
    assert_eq!(paused_chats(data.path()), json!(["main", "other"]));
}

#[tokio::test]
async fn a_move_takes_what_waits_its_pins_and_side_notes_and_starts_nothing() {
    let data = tempfile::tempdir().unwrap();
    let front = front(data.path()).await;
    let (database, waiting) = paused_project(data.path());
    front.node_got();

    let request = json!({ "chat": { "id": "main", "repoId": "repo-b" }, "updateMask": "repoId" });
    let moved = front.rpc("ChatService/UpdateChat", request).await;
    assert_eq!(moved["chat"]["id"], "move-main", "{moved}");

    // The messages wait in the new chat alone, in order and with the file.
    let copy = stored(&database, "move-main");
    assert_eq!(waiting_in(&copy), waiting);
    let old = stored(&database, "main");
    assert_eq!(waiting_in(&old), Vec::<Value>::new(), "they run once");
    assert_eq!(old["archived"], true);
    assert!(data.path().join("coc-attach-1").join("notes.txt").exists());

    // Stopped like the old one: the next message sent runs first, then what waits.
    assert_eq!(copy["status"], "cancelled");
    let turns = copy["conversationTurns"].as_array().unwrap();
    assert_eq!(turns[1]["pinnedAt"], AT_PIN);
    assert_eq!(turns[3]["interrupted"], true);
    let notes = SideNotes::new(data.path().to_str().unwrap(), "repo-b", "move-main").list();
    let note = |key: &str| notes.iter().map(|note| note.prop(key).js_string()).collect::<Vec<_>>();
    assert_eq!(note("id"), ["n1"]);
    assert_eq!(note("processId"), ["move-main"]);

    // The resume continues `other` only: the archived chat never works again.
    assert_eq!(paused_chats(data.path()), json!(["other"]));

    // Nothing was queued: the move alone starts nothing.
    let asked = asked(&front);
    assert!(!asked.iter().any(|(name, _)| name.contains("queue")), "{asked:?}");
    let changed = asked.iter().filter(|(name, _)| name == "chat-changed");
    let changed: Vec<&Value> = changed.map(|(_, body)| &body["chatId"]).collect();
    assert!(changed.contains(&&json!("main")) && changed.contains(&&json!("move-main")));
}

#[tokio::test]
async fn a_chat_with_nothing_waiting_moves_and_leaves_the_others_alone() {
    let data = tempfile::tempdir().unwrap();
    let front = front(data.path()).await;
    let (database, _) = paused_project(data.path());

    let request = json!({ "chat": { "id": "other", "repoId": "repo-b" }, "updateMask": "repoId" });
    let moved = front.rpc("ChatService/UpdateChat", request).await;
    assert_eq!(moved["chat"]["id"], "move-other", "{moved}");
    assert_eq!(waiting_in(&stored(&database, "move-other")), Vec::<Value>::new());
    assert!(SideNotes::new(data.path().to_str().unwrap(), "repo-b", "move-other")
        .list()
        .is_empty());
    assert_eq!(paused_chats(data.path()), json!(["main"]));
    assert_eq!(waiting_in(&stored(&database, "main")).len(), 2, "another chat's stay");
}
