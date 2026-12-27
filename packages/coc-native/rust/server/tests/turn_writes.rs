//! What a chat's running turn writes (`turn_writes.rs`): the reply's row, its
//! live events, and the final turn.

use std::sync::Arc;
use std::time::Duration;

use coc_native_core::ralph::json::Js;
use coc_native_core::store::process_ops::{get_turns_json, insert_process_json};
use coc_server::chat_database::ChatDatabase;
use coc_server::turn_writes::{Finish, Line, LiveTurn, Reply};
use serde_json::{json, Value};
use tokio::sync::mpsc;

const WAIT: Duration = Duration::from_secs(20);

struct Setup {
    chats: ChatDatabase,
    _data: tempfile::TempDir,
}

/// The chat database, with chat `c` in it.
fn setup() -> Setup {
    let data = tempfile::tempdir().unwrap();
    let chats = ChatDatabase::default();
    chats.open(data.path().to_str().unwrap()).unwrap();
    let chat = json!({
        "id": "c", "type": "chat", "promptPreview": "Hi", "fullPrompt": "Hi", "status": "running",
        "startTime": "2026-01-01T00:00:00.000Z", "metadata": { "workspaceId": "w" },
    });
    let turns = json!([{
        "role": "user", "content": "Hi", "timestamp": "2026-01-01T00:00:01.000Z",
        "turnIndex": 0, "timeline": [],
    }]);
    insert_process_json(&chats.get().unwrap(), &chat.to_string(), &turns.to_string()).unwrap();
    Setup { chats, _data: data }
}

impl Setup {
    fn turns(&self) -> Vec<Value> {
        serde_json::from_str(&get_turns_json(&self.chats.get().unwrap(), "c").unwrap()).unwrap()
    }

    fn begin(&self) -> Arc<LiveTurn> {
        self.chats.live_turns().begin("c")
    }

    fn reply(&self) -> Reply {
        Reply::of("c", Some(&self.chats)).unwrap()
    }

    async fn flush(&self, turn: &LiveTurn) {
        turn.flush(self.chats.get().unwrap(), true).await.unwrap();
    }

    fn exec(&self, sql: &str) {
        self.chats.get().unwrap().exec(sql).unwrap();
    }

    /// Store `content` as the final turn, with the chat's status `completed`.
    async fn finish(
        &self,
        turn: &LiveTurn,
        content: &str,
        head: Option<&str>,
    ) -> Result<Finish, String> {
        let made = js(json!({
            "role": "assistant", "content": content, "timestamp": "2026-01-01T00:00:09.000Z",
            "turnIndex": -1, "timeline": [],
        }));
        let updates = (json!({ "status": "completed" }).to_string(), vec!["status".to_owned()]);
        let head = head.map(str::to_owned);
        turn.finish(self.chats.get().unwrap(), made, Some(updates), true, head).await
    }
}

fn js(value: Value) -> Js {
    Js::from_value(&value)
}

fn plain(value: &Js) -> Value {
    serde_json::from_str(&value.to_json()).unwrap()
}

/// What a reader got so far: each event, and `finalized`.
fn got(lines: &mut mpsc::UnboundedReceiver<Line>) -> Vec<Value> {
    let mut all = Vec::new();
    while let Ok(line) = lines.try_recv() {
        all.push(match line {
            Line::Event { event, .. } => plain(&event),
            Line::Finalized => json!("finalized"),
        });
    }
    all
}

fn types(events: &[Value]) -> Vec<&str> {
    events.iter().map(|event| event["type"].as_str().unwrap_or("finalized")).collect()
}

/// Waits until the stored reply is `content`.
async fn stored(setup: &Setup, content: &str) {
    let start = tokio::time::Instant::now();
    while setup.turns().get(1).is_none_or(|turn| turn["content"] != content) {
        assert!(start.elapsed() < WAIT, "{:?}", setup.turns());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

const STARTED: &str =
    r#"{"type":"tool-start","toolCallId":"t","toolName":"shell","parameters":{"cmd":"ls"}}"#;
const DONE: &str =
    r#"{"type":"tool-complete","toolCallId":"t","toolName":"shell","parameters":{},"result":"a"}"#;

#[tokio::test]
async fn a_reply_is_stored_and_followed_and_its_final_turn_replaces_it() {
    let setup = setup();
    let turn = setup.begin();
    let (live, mut lines) = turn.follow();
    assert_eq!(live, Js::Null);

    let reply = setup.reply();
    reply.tool(STARTED).await;
    reply.tool(DONE).await;
    reply.chunk("Hello ").await;
    reply.chunk("World!").await;
    let events = got(&mut lines);
    assert_eq!(types(&events), ["tool-start", "tool-complete", "chunk", "chunk"]);
    // A finished call keeps the arguments it started with.
    assert_eq!(events[1]["parameters"], events[0]["parameters"]);

    setup.flush(&turn).await;
    let turns = setup.turns();
    assert_eq!((turns.len(), &turns[1]["streaming"]), (2, &json!(true)));
    assert_eq!(turns[1]["content"], "Hello World!");
    assert_eq!(turns[1]["timeline"].as_array().unwrap().len(), 3);

    // A reader that comes now gets the reply so far first.
    let (live, mut late) = turn.follow();
    assert_eq!(live.prop("content"), Js::str("Hello World!"));

    turn.publish(js(json!({ "type": "suggestions", "suggestions": ["a"], "turnIndex": 1 })));
    let finished = setup.finish(&turn, "Hello World!", None).await.unwrap();
    let Finish::Stored(finished) = finished else { panic!("not stored") };
    assert_eq!(finished.turn_index, 1);
    let turns = setup.turns();
    assert_eq!((turns.len(), &turns[1]["turnIndex"]), (2, &json!(1)));
    assert!(turns[1].get("streaming").is_none_or(|streaming| streaming == false), "{}", turns[1]);
    // No flush after the final turn.
    setup.flush(&turn).await;
    assert_eq!(setup.turns(), turns);

    let complete = json!({ "type": "complete", "status": "completed", "duration": "5ms" });
    assert!(turn.publish(js(complete.clone())), "the turn's events are over");
    let rest = got(&mut late);
    assert_eq!(types(&rest), ["suggestions", "finalized", "complete"]);
    assert_eq!(rest[2], complete);
    assert!(late.recv().await.is_none(), "the stream ends");
    setup.chats.live_turns().forget(&turn);
    assert!(setup.chats.live_turns().get("c").is_none());
}

#[tokio::test]
async fn a_stopped_turn_fails_its_open_tool_calls() {
    let setup = setup();
    let (_, mut lines) = setup.begin().follow();
    let reply = setup.reply();
    reply.tool(STARTED).await;
    reply.settle_stopped();
    let events = got(&mut lines);
    assert_eq!(types(&events), ["tool-start", "tool-failed"]);
    assert_eq!(events[1]["error"], "Stopped by user");
}

#[tokio::test]
async fn a_turn_that_waits_stores_no_reply_until_it_begins() {
    let setup = setup();
    let turn = setup.begin();
    turn.set_waiting(true);
    setup.flush(&turn).await;
    assert_eq!(setup.turns().len(), 1);
    turn.set_waiting(false);
    setup.flush(&turn).await;
    assert_eq!(setup.turns().len(), 2);
}

#[tokio::test]
async fn a_reply_needs_the_open_chat_database() {
    let closed = ChatDatabase::default();
    let error = Reply::of("c", Some(&closed)).err().unwrap();
    assert!(error.contains("the chat database is not open"), "{error}");
    assert!(closed.live_turns().get("c").is_none());
}

#[tokio::test]
async fn a_chat_that_is_gone_gets_no_final_turn() {
    let setup = setup();
    let turn = setup.begin();
    let (_, mut lines) = turn.follow();
    setup.exec("DELETE FROM processes WHERE id = 'c'");
    assert!(matches!(setup.finish(&turn, "x", None).await, Ok(Finish::Gone)));
    setup.chats.live_turns().end(&turn);
    assert_eq!(got(&mut lines), [json!("finalized")]);
    assert!(lines.recv().await.is_none(), "its stream ends");
}

#[tokio::test]
async fn a_reader_gets_the_reply_once_its_row_is_stored_and_none_once_its_final_turn_is() {
    let setup = setup();
    let database = setup.chats.get().unwrap();
    let turn = setup.begin();
    assert_eq!(turn.stored_live(database.clone()).await.unwrap(), Js::Null);
    assert_eq!(setup.turns().len(), 1, "nothing to store before any output");
    // Text that came without a flush: the reader stores the row first.
    turn.chunk("Hel");
    turn.chunk("lo");
    let live = turn.stored_live(database.clone()).await.unwrap();
    assert_eq!(live.prop("content"), Js::str("Hello"));
    let turns = setup.turns();
    assert_eq!((turns.len(), turns[1]["streaming"].clone()), (2, json!(true)));
    let (live, _lines) = turn.stored_follow(database.clone()).await.unwrap();
    assert_eq!(live.prop("content"), Js::str("Hello"));
    let (finished, live) =
        tokio::join!(setup.finish(&turn, "Hello", None), turn.stored_live(database));
    finished.unwrap();
    assert_eq!(live.unwrap(), Js::Null, "the final turn is stored");
    let turns = setup.turns();
    assert_eq!((turns.len(), turns[1]["streaming"].clone()), (2, Value::Null));
}

#[tokio::test]
async fn updates_made_from_a_head_that_changed_are_made_again() {
    let setup = setup();
    let turn = setup.begin();
    let (_, mut lines) = turn.follow();
    let changed = async |head: &str| match setup.finish(&turn, "x", Some(head)).await.unwrap() {
        Finish::HeadChanged(now) => now,
        _ => panic!("it was stored"),
    };
    // An empty head asks for it; nothing is stored, the reply stays live.
    let head = changed("").await;
    assert!(head.contains(r#""status":"running""#), "{head}");
    assert_eq!(setup.turns().len(), 1);
    assert!(!turn.finalized());
    // The chat changed after the head was read: made again from the new one.
    setup.exec("UPDATE processes SET status = 'cancelling' WHERE id = 'c'");
    let now = changed(&head).await;
    assert!(now.contains(r#""status":"cancelling""#), "{now}");
    let finished = setup.finish(&turn, "x", Some(&now)).await.unwrap();
    assert!(matches!(finished, Finish::Stored(finished) if finished.turn_index == 1));
    assert_eq!(setup.turns().len(), 2);
    assert!(turn.finalized());
    assert_eq!(got(&mut lines), [json!("finalized")]);
}

#[tokio::test]
async fn a_scripts_call_goes_under_its_row_and_is_stored() {
    let setup = setup();
    let turn = setup.begin();
    turn.tool(&js(json!({
        "type": "tool-start", "toolCallId": "s", "toolName": "mcp__coc__run_tool_script",
    })));
    turn.nested(&js(json!({
        "type": "tool-start", "toolCallId": "n", "toolName": "mcp_call",
        "parentToolCallId": "bridge", "parameters": { "server": "s" },
    })));
    let allowed = || Js::str("approve-once");
    assert_eq!(turn.approval(None, "ask_user", allowed()), None, "no such call runs");
    assert_eq!(turn.approval(None, "mcp_call", allowed()), Some(Js::str("n")));
    turn.nested(&js(json!({
        "type": "tool-complete", "toolCallId": "n", "toolName": "mcp_call",
        "parentToolCallId": "bridge", "result": "ok",
    })));
    setup.flush(&turn).await;
    let turns = setup.turns();
    let row = &turns[1]["timeline"][2]["toolCall"];
    assert_eq!(row["parentToolCallId"], "s");
    assert_eq!(row["args"], json!({ "server": "s" }));
    assert_eq!(row["result"], "ok");
    assert_eq!(row["approvalOutcome"], "approve-once");
}

/// A database that another process holds for too long, as on a stalled
/// computer, costs no turn: the reply goes on and is stored later, and only
/// the final turn's own write counts.
#[tokio::test]
async fn a_reply_that_cannot_be_stored_for_a_while_goes_on() {
    let setup = setup();
    let turn = setup.begin();
    setup.exec("ALTER TABLE conversation_turns RENAME TO away");
    let reply = setup.reply();
    reply.chunk("Hello ").await;
    reply.chunk("there").await;
    setup.exec("ALTER TABLE away RENAME TO conversation_turns");
    stored(&setup, "Hello there").await;

    setup.exec("ALTER TABLE conversation_turns RENAME TO away");
    let failed = setup.finish(&turn, "x", None).await.err().unwrap();
    assert!(failed.contains("could not store the final turn"), "{failed}");
}

#[tokio::test(start_paused = true)]
async fn what_is_left_is_stored_five_seconds_after_the_last_write() {
    let setup = setup();
    let turn = setup.begin();
    let reply = setup.reply();
    let content = || setup.turns()[1]["content"].as_str().unwrap().to_owned();
    let seconds = |n: u64| tokio::time::sleep(Duration::from_millis(n * 1000 + 100));

    reply.chunk("a").await;
    seconds(1).await;
    // Enough of them for a second write, which puts off the one for later.
    for _ in 0..400 {
        reply.chunk("b").await;
    }
    reply.chunk("c").await;
    seconds(4).await;
    assert!(!content().ends_with('c'));
    seconds(1).await;
    assert!(content().ends_with("bc"));

    // Once the turn's events are over, nothing is written any more.
    reply.chunk("d").await;
    setup.chats.live_turns().end(&turn);
    seconds(6).await;
    assert!(content().ends_with("bc"));
}
