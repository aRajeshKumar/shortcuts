//! Row queries of `store::process` over a database built by `store::schema`.

use crate::chat_database;
use coc_native_core::sqlite::process_reads::ProcessFilter;
use coc_native_core::sqlite::{Database, Error, Row, Value};
use coc_native_core::store::process;
use coc_native_core::store::process_ops::{self, fork_process, hand_over, ForkOptions};
use coc_native_core::store::schema;
use serde_json::{json, Value as Json};

fn text(value: &str) -> Value {
    Value::Text(value.to_owned())
}

fn open() -> Database {
    let database = chat_database::open();
    schema::initialize(&database).unwrap();
    database
}

fn process_row(id: &str, workspace: &str, status: &str, start: &str) -> Row {
    let mut row = Row::new();
    row.insert("id".into(), text(id));
    row.insert("workspace_id".into(), text(workspace));
    row.insert("status".into(), text(status));
    row.insert("start_time".into(), text(start));
    row.insert("last_event_at".into(), text(start));
    row.insert("type".into(), text("clarification"));
    row.insert("not_a_column".into(), text("ignored"));
    row
}

fn turn_row(process_id: &str, index: i64, role: &str) -> Row {
    let mut row = Row::new();
    row.insert("process_id".into(), text(process_id));
    row.insert("turn_index".into(), Value::Integer(index));
    row.insert("role".into(), text(role));
    row.insert("content".into(), text(&format!("{role} {index}")));
    row.insert("timestamp".into(), text("2026-01-01T00:00:00.000Z"));
    row
}

fn seed(database: &Database, id: &str, turns: i64) {
    let turns = (0..turns)
        .map(|index| turn_row(id, index, if index % 2 == 0 { "user" } else { "assistant" }))
        .collect::<Vec<_>>();
    process::insert_process(
        database,
        &process_row(id, "ws", "completed", "2026-01-01T00:00:00.000Z"),
        &turns,
    )
    .unwrap();
}

fn turn_indexes(rows: &[Row]) -> Vec<i64> {
    rows.iter()
        .map(|row| match row["turn_index"] {
            Value::Integer(index) => index,
            _ => panic!("turn_index"),
        })
        .collect()
}

#[test]
fn inserts_and_reads_a_process_with_turns() {
    let database = open();
    seed(&database, "p1", 3);
    let record = process::get_process(&database, "p1").unwrap().unwrap();
    assert_eq!(record.process["workspace_id"], text("ws"));
    assert_eq!(record.process["stale"], Value::Null);
    assert_eq!(turn_indexes(&record.turns), vec![0, 1, 2]);
    assert!(process::get_process(&database, "missing").unwrap().is_none());
}

#[test]
fn insert_rolls_back_the_process_when_a_turn_fails() {
    let database = open();
    let duplicate = vec![turn_row("p1", 0, "user"), turn_row("p1", 0, "user")];
    let row = process_row("p1", "ws", "running", "2026-01-01T00:00:00.000Z");
    assert!(process::insert_process(&database, &row, &duplicate).is_err());
    assert!(process::get_process_row(&database, "p1").unwrap().is_none());
}

#[test]
fn pages_history_newest_first_and_keeps_the_question_with_its_answer() {
    let database = open();
    seed(&database, "p1", 6);
    let page =
        process::get_process_history(&database, "p1", None, 3, None, false).unwrap().unwrap();
    // 5, 4, 3 selected; 3 is an answer and 2 its question, so 2 joins the page.
    assert_eq!(turn_indexes(&page.turns), vec![2, 3, 4, 5]);
    assert_eq!(page.total_turns, 6);
    assert!(page.has_more);
    let older = process::get_process_history(&database, "p1", Some("ws"), 3, Some(2), false)
        .unwrap()
        .unwrap();
    assert_eq!(turn_indexes(&older.turns), vec![0, 1]);
    assert!(!older.has_more);
    assert!(process::get_process_history(&database, "p1", Some("other"), 3, None, false)
        .unwrap()
        .is_none());
}

#[test]
fn history_never_tells_of_a_deleted_turn() {
    let database = open();
    seed(&database, "p1", 4);
    for turn in [0, 3] {
        process::set_turn_deleted(&database, "p1", turn, Some("now")).unwrap();
    }
    let page =
        process::get_process_history(&database, "p1", None, 2, None, false).unwrap().unwrap();
    assert_eq!(turn_indexes(&page.turns), vec![1, 2], "a deleted turn takes no place on a page");
    assert_eq!(page.total_turns, 2);
    assert!(!page.has_more, "only a deleted turn is older");
}

#[test]
fn light_history_leaves_out_the_result_and_full_prompt() {
    let database = open();
    let mut row = process_row("p1", "ws", "completed", "2026-01-01T00:00:00.000Z");
    row.insert("result".into(), text("a very long result"));
    row.insert("structured_result".into(), text("{}"));
    row.insert("full_prompt".into(), text("the whole prompt"));
    row.insert("title".into(), text("Chat"));
    process::insert_process(&database, &row, &[turn_row("p1", 0, "user")]).unwrap();
    let full =
        process::get_process_history(&database, "p1", None, 3, None, false).unwrap().unwrap();
    assert_eq!(full.process["result"], text("a very long result"));
    assert_eq!(full.process["full_prompt"], text("the whole prompt"));
    let light =
        process::get_process_history(&database, "p1", Some("ws"), 3, None, true).unwrap().unwrap();
    assert_eq!(light.process["result"], Value::Null);
    assert_eq!(light.process["structured_result"], Value::Null);
    assert_eq!(light.process["full_prompt"], Value::Null);
    assert_eq!(light.process["title"], text("Chat"));
    assert_eq!(turn_indexes(&light.turns), vec![0]);
    assert!(process::get_process_history(&database, "p1", Some("other"), 3, None, true)
        .unwrap()
        .is_none());
}

#[test]
fn filters_count_list_and_clear_processes() {
    let database = open();
    for (id, status, start) in [
        ("a", "running", "2026-01-01T00:00:00.000Z"),
        ("b", "completed", "2026-01-02T00:00:00.000Z"),
        ("c", "completed", "2026-01-03T00:00:00.000Z"),
    ] {
        process::insert_process(&database, &process_row(id, "ws", status, start), &[]).unwrap();
    }
    let completed =
        ProcessFilter { statuses: Some(vec!["completed".into()]), ..Default::default() };
    assert_eq!(process::count_processes(&database, &completed).unwrap(), 2);
    assert_eq!(
        process::get_process_ids(&database, &ProcessFilter::default()).unwrap(),
        vec!["c", "b", "a"]
    );
    let since =
        ProcessFilter { since: Some("2026-01-02T00:00:00.000Z".into()), ..Default::default() };
    assert_eq!(process::clear_processes(&database, &since).unwrap(), 2);
    assert_eq!(process::count_processes(&database, &ProcessFilter::default()).unwrap(), 1);
    assert_eq!(process::delete_process(&database, "a").unwrap(), 1);
}

#[test]
fn clearing_returns_only_the_removed_process_ids() {
    let database = open();
    for (id, status) in [("done", "completed"), ("active", "running")] {
        let mut row = process_row(id, "ws", status, "2026-01-01T00:00:00.000Z");
        row.insert("metadata".into(), text(r#"{"workspaceId":"ws"}"#));
        process::insert_process(&database, &row, &[]).unwrap();
    }
    let filter = ProcessFilter { statuses: Some(vec!["completed".into()]), ..Default::default() };
    let ids = process::clear_processes_with_ids(&database, &filter).unwrap();
    assert_eq!(ids, vec!["done"]);
    assert!(process::get_process(&database, "active").unwrap().is_some());
    assert!(process::clear_processes_with_ids(&database, &filter).unwrap().is_empty());
}

#[test]
fn clears_many_processes_in_short_writes() {
    let database = open();
    process::insert_process(&database, &process_row("live", "ws", "running", ""), &[]).unwrap();
    for index in 0..1100 {
        let row = process_row(&format!("p{index}"), "ws", "completed", "");
        process::insert_process(&database, &row, &[]).unwrap();
    }
    let completed =
        ProcessFilter { statuses: Some(vec!["completed".into()]), ..Default::default() };
    let mut writes = Vec::new();
    loop {
        match process::clear_processes(&database, &completed).unwrap() {
            0 => break,
            deleted => writes.push(deleted),
        }
    }
    assert!(writes.len() >= 3 && writes.iter().all(|deleted| *deleted <= 500), "{writes:?}");
    assert_eq!(writes.iter().sum::<u64>(), 1100);
    assert_eq!(process::get_process_ids(&database, &ProcessFilter::default()).unwrap(), ["live"]);
}

#[test]
fn updates_whitelisted_columns_and_moves_the_binding_session() {
    let database = open();
    seed(&database, "p1", 0);
    let binding = r#"{"provider":"copilot","sessionId":"old"}"#;
    process::update_process(
        &database,
        "p1",
        &[("active_provider_session".into(), text(binding))],
        None,
    )
    .unwrap();
    let changed = process::update_process(
        &database,
        "p1",
        &[("sdk_session_id".into(), text("new")), ("title".into(), text("Title"))],
        Some("new"),
    )
    .unwrap();
    assert_eq!(changed, 1);
    let row = process::get_process_row(&database, "p1").unwrap().unwrap();
    assert_eq!(row["active_provider_session"], text(r#"{"provider":"copilot","sessionId":"new"}"#));
    assert_eq!(row["title"], text("Title"));
    let invalid =
        process::update_process(&database, "p1", &[("id; DROP TABLE x".into(), Value::Null)], None);
    assert!(matches!(invalid, Err(Error::InvalidArgument(_))));
    assert_eq!(process::update_process(&database, "p1", &[], None).unwrap(), 0);
}

#[test]
fn never_writes_cancelling_over_a_finished_chat() {
    let database = open();
    seed(&database, "p1", 0);
    let status =
        |database: &_| process::get_process_row(database, "p1").unwrap().unwrap()["status"].clone();
    process::update_process(&database, "p1", &[("status".into(), text("running"))], None).unwrap();
    process::update_process(&database, "p1", &[("status".into(), text("cancelling"))], None)
        .unwrap();
    assert_eq!(status(&database), text("cancelling"));
    process::update_process(&database, "p1", &[("status".into(), text("completed"))], None)
        .unwrap();
    // A Stop that lost the race to the turn finishing keeps the chat finished,
    // while the other fields of the same write still land.
    process::update_process(
        &database,
        "p1",
        &[("status".into(), text("cancelling")), ("title".into(), text("Kept"))],
        None,
    )
    .unwrap();
    let row = process::get_process_row(&database, "p1").unwrap().unwrap();
    assert_eq!((row["status"].clone(), row["title"].clone()), (text("completed"), text("Kept")));
    // Other writes over a finished chat still apply (a new turn, or a stop before it started).
    process::update_process(&database, "p1", &[("status".into(), text("cancelled"))], None)
        .unwrap();
    assert_eq!(status(&database), text("cancelled"));
    process::update_process(&database, "p1", &[("status".into(), text("running"))], None).unwrap();
    assert_eq!(status(&database), text("running"));
}

#[test]
fn pins_archives_and_orders_processes() {
    let database = open();
    seed(&database, "p1", 0);
    seed(&database, "p2", 0);
    process::set_process_pinned(&database, "p1", Some("2026-01-01T00:00:00.000Z")).unwrap();
    let order = vec![
        ("p1".to_owned(), "2026-02-01T00:00:00.000Z".to_owned()),
        ("p2".to_owned(), "2026-02-02T00:00:00.000Z".to_owned()),
    ];
    assert_eq!(process::set_pin_order(&database, "ws", &order).unwrap(), vec!["p1"]);
    let pinned = process::get_pinned_process_rows(&database, "ws").unwrap();
    assert_eq!(pinned.len(), 1);
    assert_eq!(pinned[0]["pinned_at"], text("2026-02-01T00:00:00.000Z"));
    assert_eq!(
        process::set_processes_archived(&database, &["p1".into(), "p2".into()], true).unwrap(),
        2
    );
    assert_eq!(
        process::get_process_row(&database, "p2").unwrap().unwrap()["archived"],
        Value::Integer(1)
    );
    process::set_process_pinned(&database, "p1", None).unwrap();
    assert!(process::get_pinned_process_rows(&database, "ws").unwrap().is_empty());
}

#[test]
fn turn_actions_report_changes() {
    let database = open();
    seed(&database, "p1", 2);
    assert_eq!(
        process::set_turn_pinned(&database, "p1", 0, Some("2026-01-01T00:00:00.000Z")).unwrap(),
        1
    );
    assert_eq!(turn_indexes(&process::get_pinned_turn_rows(&database, "p1").unwrap()), vec![0]);
    assert_eq!(process::set_turn_deleted(&database, "p1", 0, Some("now")).unwrap(), 1);
    assert!(process::get_pinned_turn_rows(&database, "p1").unwrap().is_empty());
    assert_eq!(process::hard_delete_turn(&database, "p1", 1).unwrap(), 0, "only deleted turns");
    assert_eq!(process::hard_delete_turn(&database, "p1", 0).unwrap(), 1);
    assert_eq!(process::set_turn_archived(&database, "p1", 1, true).unwrap(), 1);
    assert_eq!(process::set_turn_archived(&database, "p1", 9, true).unwrap(), 0);
    assert_eq!(
        process::update_user_turn_field(&database, "p1", 1, "sdk_event_id", "e").unwrap(),
        0,
        "assistant"
    );
    assert!(process::update_user_turn_field(&database, "p1", 1, "content", "x").is_err());
    assert_eq!(process::update_turn_content(&database, "p1", 1, "edited").unwrap(), 1);
}

#[test]
fn editing_a_streaming_placeholder_bumps_the_history_revision() {
    let database = open();
    seed(&database, "p1", 0);
    let mut streaming = turn_row("p1", 0, "assistant");
    streaming.insert("streaming".into(), Value::Integer(1));
    process::insert_turns(&database, &[streaming]).unwrap();
    let revision = |database: &Database| {
        process::get_process_row(database, "p1").unwrap().unwrap()["history_revision"].clone()
    };
    let before = revision(&database);
    process::update_turn_content(&database, "p1", 0, "assistant 0").unwrap();
    assert_eq!(revision(&database), before, "unchanged content");
    process::update_turn_content(&database, "p1", 0, "edited").unwrap();
    assert_ne!(revision(&database), before);
}

#[test]
fn copies_visible_turns_as_history() {
    let database = open();
    seed(&database, "src", 4);
    seed(&database, "dst", 0);
    process::set_turn_deleted(&database, "src", 1, Some("now")).unwrap();
    assert_eq!(process::copy_turns(&database, "dst", "src", Some(2)).unwrap(), 2);
    let turns = process::get_turn_rows(&database, "dst").unwrap();
    assert_eq!(turn_indexes(&turns), vec![0, 2]);
    assert!(turns.iter().all(|turn| turn["historical"] == Value::Integer(1)));
}

#[test]
fn tracks_seen_state_and_session_lookups() {
    let database = open();
    seed(&database, "p1", 1);
    seed(&database, "p2", 0);
    for id in ["p1", "p2"] {
        process::update_process(&database, id, &[("end_time".into(), text("t1"))], None).unwrap();
    }
    assert_eq!(process::get_unseen_count(&database, "ws").unwrap(), 2);
    process::mark_seen(
        &database,
        &[("p1".into(), Some("t1".into())), ("p2".into(), Some("t0".into()))],
    )
    .unwrap();
    assert_eq!(process::get_unseen_count(&database, "ws").unwrap(), 1);
    assert_eq!(process::get_seen_map(&database, "ws").unwrap().len(), 2);
    process::mark_seen(&database, &[("p2".into(), None)]).unwrap();
    assert_eq!(
        process::get_seen_map(&database, "ws").unwrap(),
        vec![("p1".to_owned(), "t1".to_owned())]
    );

    process::update_process(&database, "p1", &[("sdk_session_id".into(), text("s1"))], None)
        .unwrap();
    assert_eq!(process::get_sdk_session_ids(&database, "ws").unwrap(), vec!["s1"]);
    let found = process::get_process_by_sdk_session_id(&database, "s1").unwrap().unwrap();
    assert_eq!(found.turns.len(), 1);

    process::update_process(
        &database,
        "p2",
        &[("metadata".into(), text(r#"{"__pendingAskUser":[1,2]}"#))],
        None,
    )
    .unwrap();
    let counts =
        process::get_pending_ask_user_counts(&database, &["p1".into(), "p2".into()]).unwrap();
    assert_eq!(counts, vec![("p2".to_owned(), 2)]);
    assert!(process::get_pending_ask_user_counts(&database, &[]).unwrap().is_empty());
}

#[test]
fn takes_the_still_running_line_off_idle_chats_only() {
    let database = open();
    let left = r#"{"type":"chat","liveStatus":{"text":"Reply finished · still running: npm run dev","at":"x"}}"#;
    let own = r#"{"type":"chat","liveStatus":{"text":"Reading files","at":"x"}}"#;
    for (id, status, metadata) in [
        ("idle", "completed", left),
        ("running", "running", left),
        ("other", "completed", own),
        ("broken", "completed", "{"),
    ] {
        let mut row = process_row(id, "ws", status, "2026-01-01T00:00:00.000Z");
        row.insert("metadata".into(), text(metadata));
        process::insert_process(&database, &row, &[]).unwrap();
    }
    assert_eq!(process::clear_residual_statuses(&database).unwrap(), 1);
    let rows = database.prepare("SELECT metadata FROM processes ORDER BY id".to_owned());
    let rows = rows.all(&coc_native_core::sqlite::Parameters::default()).unwrap();
    let kept: Vec<_> = rows.iter().map(|row| row["metadata"].clone()).collect();
    let idle = r#"{"type":"chat"}"#;
    assert_eq!(kept, ["{", idle, own, left].map(text));
}

const AT: &str = "2026-01-01T00:00:00.000Z";
const AT_PIN: &str = "2026-01-02T00:00:00.000Z";

fn chat_json(database: &Database, id: &str) -> Json {
    serde_json::from_str(&process_ops::get_process_json(database, id).unwrap().unwrap()).unwrap()
}

fn waiting_in(chat: &Json) -> Vec<Json> {
    chat["pendingMessages"].as_array().cloned().unwrap_or_default()
}

/// A chat a project's pause stopped mid-turn: its turn 1 is pinned, turn 2
/// archived, and two typed messages wait, the second with a file.
fn stopped_chat(database: &Database) -> Json {
    let waiting = json!([
        { "id": "m1", "content": "first", "createdAt": AT, "mode": "autopilot",
          "resumeSessionId": "old-session" },
        { "id": "m2", "content": "second", "createdAt": AT, "mode": "autopilot",
          "prompt": "second\n\nnotes.txt: /tmp/coc-attach-1/notes.txt",
          "attachments": [{ "path": "/tmp/coc-attach-1/notes.txt", "displayName": "notes.txt" }],
          "imageTempDir": "/tmp/coc-attach-1" },
    ]);
    let turn = |index: i64, role: &str, more: Json| {
        let mut turn = json!({
            "role": role, "content": format!("{role} {index}"), "timestamp": AT,
            "turnIndex": index, "timeline": [],
        });
        turn.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        turn
    };
    let turns = json!([
        turn(0, "user", json!({})),
        turn(1, "assistant", json!({})),
        turn(2, "user", json!({})),
        turn(3, "assistant", json!({ "interrupted": true })),
    ]);
    let chat = json!({
        "id": "src", "type": "chat", "promptPreview": "go", "fullPrompt": "go",
        "status": "cancelled", "startTime": AT,
        "metadata": { "type": "chat", "workspaceId": "group-a", "mode": "autopilot" },
        "pendingMessages": waiting,
    });
    process_ops::insert_process_json(database, &chat.to_string(), &turns.to_string()).unwrap();
    // An insert takes no marks of a message: they are set as a person sets them.
    process::set_turn_pinned(database, "src", 1, Some(AT_PIN)).unwrap();
    process::set_turn_archived(database, "src", 2, true).unwrap();
    let turns = chat_json(database, "src")["conversationTurns"].clone();
    assert_eq!((&turns[1]["pinnedAt"], &turns[2]["archived"]), (&json!(AT_PIN), &json!(true)));
    waiting
}

#[test]
fn a_fork_leaves_what_waits_in_the_chat_and_its_messages_unmarked() {
    let database = open();
    let waiting = stopped_chat(&database);
    fork_process(&database, "src", "fork", None, &ForkOptions::default(), AT).unwrap();
    let fork = chat_json(&database, "fork");
    assert_eq!(waiting_in(&fork), Vec::<Json>::new(), "only the chat runs them");
    assert_eq!(fork["status"], "completed");
    let turns = fork["conversationTurns"].as_array().unwrap();
    assert_eq!(turns.len(), 4);
    assert!(turns.iter().all(|turn| turn["pinnedAt"].is_null() && turn["archived"] != true));
    assert_eq!(waiting_in(&chat_json(&database, "src")), waiting.as_array().unwrap().clone());
}

#[test]
fn a_move_hands_what_waits_the_marks_and_the_stop_to_the_copy() {
    let database = open();
    let waiting = stopped_chat(&database);
    let options = ForkOptions {
        workspace_id: Some("repo-b".into()),
        working_directory: Some("/b".into()),
        keep_title: true,
    };
    fork_process(&database, "src", "moved", None, &options, AT).unwrap();
    assert!(hand_over(&database, "src", "moved").unwrap());

    // In order, the file with its message; the old chat's session is not resumed.
    let mut handed = waiting.as_array().unwrap().clone();
    handed[0].as_object_mut().unwrap().remove("resumeSessionId");
    let moved = chat_json(&database, "moved");
    assert_eq!(waiting_in(&moved), handed);
    assert_eq!(waiting_in(&chat_json(&database, "src")), Vec::<Json>::new(), "they run once");
    // Stopped, the copy goes on with the next message sent; what waits follows it.
    assert_eq!(moved["status"], "cancelled");
    let turns = moved["conversationTurns"].as_array().unwrap();
    assert_eq!(turns[1]["pinnedAt"], AT_PIN);
    assert_eq!(turns[2]["archived"], true);
    assert!(turns[0]["pinnedAt"].is_null() && turns[0]["archived"] != true);
    assert_eq!(turns[3]["interrupted"], true);

    // Again, nothing changes; a chat that is not there hands nothing over.
    assert!(hand_over(&database, "src", "moved").unwrap());
    assert_eq!(waiting_in(&chat_json(&database, "moved")), handed);
    assert!(!hand_over(&database, "src", "gone").unwrap());
}

#[test]
fn a_finished_chat_moves_finished() {
    let database = open();
    seed(&database, "done", 2);
    fork_process(&database, "done", "moved", None, &ForkOptions::default(), AT).unwrap();
    assert!(hand_over(&database, "done", "moved").unwrap());
    assert_eq!(chat_json(&database, "moved")["status"], "completed");
}

#[test]
fn a_session_begun_in_a_chats_terminal_has_a_chat_like_it_without_what_it_did() {
    let database = open();
    let chat = json!({
        "id": "src", "type": "chat", "promptPreview": "go", "fullPrompt": "go", "title": "Go",
        "status": "completed", "startTime": AT, "sdkSessionId": "s1", "workingDirectory": "/w",
        "metadata": {
            "type": "chat", "workspaceId": "ws", "mode": "autopilot", "provider": "codex",
            "model": "m", "liveStatus": { "text": "x" }, "goal": { "text": "ship it" },
        },
    });
    process_ops::insert_process_json(&database, &chat.to_string(), "[]").unwrap();
    seed(&database, "elsewhere", 1);
    let on = |chat: &str, session| process_ops::chat_on_session(&database, chat, session).unwrap();
    assert_eq!((on("src", "s1").as_deref(), on("src", "s2")), (Some("src"), None));

    process_ops::begin_session(&database, "src", "new", "s2", "Try *this*", AT_PIN).unwrap();
    assert_eq!(on("src", "s2").as_deref(), Some("new"));
    assert_eq!(on("nope", "s2"), None);
    let new = chat_json(&database, "new");
    let expected = json!({
        "type": "chat", "workspaceId": "ws", "mode": "autopilot", "provider": "codex", "model": "m",
    });
    assert_eq!(new["metadata"], expected);
    assert_eq!(new["conversationTurns"], json!([]));
    let shown = ["status", "sdkSessionId", "workingDirectory", "promptPreview", "startTime"];
    let shown = shown.map(|key| new[key].as_str().unwrap_or_default());
    assert_eq!(shown, ["completed", "s2", "/w", "Try *this*", AT_PIN]);
    assert!(new["title"].is_null());
    assert!(process_ops::begin_session(&database, "nope", "x", "s3", "", AT).is_err());
}
