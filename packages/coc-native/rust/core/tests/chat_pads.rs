//! Chat Pads: the rules for keys, values and saves, and the files of older
//! versions.

use std::fs;
use std::path::PathBuf;

use coc_native_core::ralph::json::Js;
use coc_native_core::store::chat_pads::{ChatPads, PadError};
use coc_native_core::store::schema;
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::chat_database;

const WS: &str = "ws-pad";
const CHAT: &str = "queue_proc-1";

struct Pads {
    pads: ChatPads,
    dir: TempDir,
}

/// The answer as JSON, or the message that refused the input.
fn answered(done: Result<Js, PadError>) -> Result<Value, String> {
    match done {
        Ok(answer) => Ok(serde_json::from_str(&answer.to_json()).unwrap()),
        Err(PadError::Invalid(message)) => Err(message),
        Err(PadError::Database(error)) => panic!("{error}"),
    }
}

impl Pads {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let database = chat_database::open();
        schema::initialize(&database).unwrap();
        Self { pads: ChatPads::new(database, dir.path().to_str().unwrap()).unwrap(), dir }
    }

    fn get(&self, workspace: &str, chat: &str) -> Value {
        answered(self.pads.get(workspace, chat)).unwrap()
    }

    fn pad(&self) -> Value {
        self.get(WS, CHAT)
    }

    fn set(&self, key: &str, value: &str) -> Result<Value, String> {
        answered(self.pads.set_value(WS, CHAT, &Js::str(key), Js::str(value), "ai"))
    }

    fn replace(&self, edit: Value) -> Result<Value, String> {
        answered(self.pads.replace(WS, CHAT, &Js::parse(&edit.to_string()).unwrap()))
    }

    /// The pad as a file of an older version.
    fn old_file(&self, chat: &str, text: &str) -> PathBuf {
        let dir = self.dir.path().join("repos").join(WS).join("chat-pads");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("{chat}.json"));
        fs::write(&file, text).unwrap();
        file
    }
}

/// `key=value (editor)` of each row.
fn rows(pad: &Value) -> Vec<String> {
    let text = |row: &Value, key: &str| row[key].as_str().unwrap().to_owned();
    let row =
        |row| format!("{}={} ({})", text(row, "key"), text(row, "value"), text(row, "updatedBy"));
    pad["rows"].as_array().unwrap().iter().map(row).collect()
}

fn empty() -> Value {
    json!({ "rows": [], "note": "", "revision": 0 })
}

#[test]
fn rows_are_added_changed_and_removed_by_a_loose_key() {
    let pads = Pads::new();
    assert_eq!(pads.pad(), empty());
    let nothing = pads.set("Nothing", "").unwrap();
    assert_eq!((&nothing["action"], &nothing["pad"]["revision"]), (&json!("unchanged"), &json!(0)));

    assert_eq!(pads.set("Request ID", "r-1").unwrap()["action"], "added");
    assert_eq!(pads.set("Region", "west").unwrap()["pad"]["revision"], 2);
    let id = pads.pad()["rows"][0]["id"].clone();
    assert!(id.as_str().unwrap().bytes().all(|b| b.is_ascii_hexdigit()));
    for (key, value) in [("request_id", "r-2"), ("requestId", "r-3"), ("REQUEST-ID", "r-4")] {
        assert_eq!(pads.set(key, value).unwrap()["action"], "updated");
    }
    let pad = pads.pad();
    assert_eq!(rows(&pad), ["Request ID=r-4 (ai)", "Region=west (ai)"]);
    assert_eq!((&pad["rows"][0]["id"], &pad["revision"]), (&id, &json!(5)));

    let removed = pads.set("request id", "").unwrap();
    assert_eq!(
        (&removed["action"], &removed["row"]["key"]),
        (&json!("deleted"), &json!("Request ID"))
    );
    assert_eq!(rows(&pads.pad()), ["Region=west (ai)"]);
    assert!(!pads.dir.path().join("repos").exists(), "a pad is in the database, not a file");
}

#[test]
fn each_chat_has_its_own_pad() {
    let pads = Pads::new();
    let places =
        [(WS, CHAT, "a"), ("other-ws", CHAT, "b"), (WS, "proc-2", "c"), (WS, "../out", "d")];
    for (workspace, chat, value) in places {
        let key = Js::str("Account");
        assert!(pads.pads.set_value(workspace, chat, &key, Js::str(value), "ai").is_ok());
    }
    for (workspace, chat, value) in places {
        assert_eq!(rows(&pads.get(workspace, chat)), [format!("Account={value} (ai)")]);
    }
    pads.pads.delete(WS, CHAT).unwrap();
    pads.pads.delete(WS, "never-existed").unwrap();
    assert_eq!(pads.pad(), empty());
    assert_eq!(rows(&pads.get(WS, "proc-2")), ["Account=c (ai)"]);
}

#[test]
fn a_save_keeps_the_rows_it_did_not_change() {
    let pads = Pads::new();
    pads.set("Account", "contoso").unwrap();
    pads.set("Region", "west").unwrap();
    let before = pads.pad();
    let saved = pads
        .replace(json!({
            "rows": [
                { "id": before["rows"][1]["id"], "key": "Region", "value": "west" },
                { "key": "Time", "value": "10:00Z" },
            ],
            "note": "paged at 9:58",
            "expectedRevision": 2,
        }))
        .unwrap();
    assert_eq!(saved["ok"], true);
    let after = pads.pad();
    assert_eq!((&after["revision"], &after["note"]), (&json!(3), &json!("paged at 9:58")));
    assert_eq!(after["rows"][0], before["rows"][1]);
    assert_eq!(rows(&after), ["Region=west (ai)", "Time=10:00Z (user)"]);

    // The model's next write wins over the user's, in the same row.
    let id = after["rows"][1]["id"].clone();
    let row = pads.set("time", "11:00Z").unwrap()["row"].take();
    assert_eq!((&row["id"], &row["updatedBy"]), (&id, &json!("ai")));
    assert_eq!(rows(&pads.pad())[1], "Time=11:00Z (ai)");
}

#[test]
fn a_save_from_an_older_revision_changes_nothing() {
    let pads = Pads::new();
    pads.set("Account", "contoso").unwrap();
    let refused = pads.replace(json!({ "rows": [], "note": "x", "expectedRevision": 0 })).unwrap();
    assert_eq!(refused, json!({ "ok": false, "pad": pads.pad() }));
    assert_eq!(rows(&pads.pad()), ["Account=contoso (ai)"]);
    assert_eq!(pads.pad()["note"], "");
}

#[test]
fn keys_and_values_have_limits() {
    let pads = Pads::new();
    let refused = |done: Result<Value, String>, why: &str| {
        let message = done.unwrap_err();
        assert!(message.contains(why), "{message}");
    };
    refused(pads.set(&"k".repeat(65), "v"), "exceeds 64");
    refused(pads.set("k", &"v".repeat(2001)), "exceeds 2000");
    refused(pads.set("  _- ", "v"), "must not be empty");
    let save =
        |rows: Value| pads.replace(json!({ "rows": rows, "note": "", "expectedRevision": 0 }));
    let twice =
        json!([{ "key": "Request ID", "value": "a" }, { "key": "request_id", "value": "b" }]);
    refused(save(twice), "duplicate key");
    refused(save(json!([{ "key": "k", "value": "v".repeat(2001) }])), "exceeds 2000");
    assert_eq!(pads.pad(), empty());
    assert_eq!(pads.set(&"k".repeat(64), &"v".repeat(2000)).unwrap()["action"], "added");
}

#[test]
fn a_pad_file_of_an_older_version_is_taken_in_once() {
    let pads = Pads::new();
    let old = json!({
        "rows": [{ "id": "abc", "key": "Account", "value": "contoso",
            "updatedAt": "2026-01-01T00:00:00Z", "updatedBy": "user" }],
        "note": "n",
        "revision": 4,
    });
    let file = pads.old_file(CHAT, &old.to_string());
    assert_eq!(pads.pad(), old);
    assert!(!file.exists());
    assert_eq!(pads.set("Region", "west").unwrap()["pad"]["revision"], 5);
    assert_eq!(rows(&pads.pad()), ["Account=contoso (user)", "Region=west (ai)"]);

    pads.old_file("broken", "{not json");
    assert_eq!(pads.get(WS, "broken"), empty());
    let deleted = pads.old_file("deleted", &old.to_string());
    pads.pads.delete(WS, "deleted").unwrap();
    assert!(!deleted.exists());
    assert_eq!(pads.get(WS, "deleted"), empty());
}
