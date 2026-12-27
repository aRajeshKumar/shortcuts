//! The JavaScript-compatible pieces of `transcripts`, and the reconstruction of
//! Copilot's `events.jsonl` (`fixtures/transcripts/`: a log per folder, and
//! `golden.json` with the turns each one gives).

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use coc_native_core::transcripts::json::Json;
use coc_native_core::transcripts::{iso_time, read_copilot_session_state};
use serde_json::Value;

fn stringify(text: &str) -> String {
    Json::parse(text).expect("valid JSON").stringify()
}

#[test]
fn numbers_print_like_javascript() {
    for (input, expected) in [
        ("0", "0"),
        ("-0", "0"),
        ("1.0", "1"),
        ("1.5", "1.5"),
        ("-2.25", "-2.25"),
        ("100", "100"),
        ("1e21", "1e+21"),
        ("1e20", "100000000000000000000"),
        ("1e-7", "1e-7"),
        ("0.000001", "0.000001"),
        ("123456789012345678901234", "1.2345678901234569e+23"),
        ("12345678901234567890", "12345678901234567000"),
        ("0.1", "0.1"),
        ("5e-324", "5e-324"),
    ] {
        assert_eq!(stringify(input), expected, "{input}");
    }
}

#[test]
fn objects_keep_insertion_order_and_last_duplicate_value() {
    assert_eq!(stringify(r#"{"b":1,"a":2,"b":3}"#), r#"{"b":3,"a":2}"#);
    let many: Vec<String> = (0..40).map(|i| format!(r#""k{i}":{i}"#)).collect();
    let text = format!("{{{},\"k5\":\"last\"}}", many.join(","));
    let value = Json::parse(&text).unwrap();
    assert_eq!(value.get("k5"), Some(&Json::Str("last".into())));
    assert!(value.stringify().starts_with(r#"{"k0":0,"k1":1,"k2":2,"k3":3,"k4":4,"k5":"last""#));
}

#[test]
fn strings_escape_like_json_stringify() {
    assert_eq!(stringify(r#""q\"\\\u0001 é\n\t""#), "\"q\\\"\\\\\\u0001\u{2028}é\\n\\t\"");
}

#[test]
fn iso_time_matches_date_to_iso_string() {
    assert_eq!(iso_time(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        iso_time(UNIX_EPOCH + Duration::from_millis(1_781_526_896_789)),
        "2026-06-15T12:34:56.789Z"
    );
    assert_eq!(
        iso_time(UNIX_EPOCH + Duration::from_micros(951_782_400_000_999)),
        "2000-02-29T00:00:00.000Z"
    );
}

#[test]
fn copilot_null_line_poisons_the_log() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("s")).unwrap();
    let ok = r#"{"type":"user.message","data":{"content":"hi"}}"#;
    fs::write(dir.path().join("s/events.jsonl"), format!("{ok}\n")).unwrap();
    assert!(read_copilot_session_state(dir.path(), "s").is_some());
    fs::write(dir.path().join("s/events.jsonl"), format!("{ok}\nnull\n")).unwrap();
    assert_eq!(read_copilot_session_state(dir.path(), "s"), None);
}

#[test]
fn copilot_logs_give_their_recorded_turns() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/transcripts");
    let golden: BTreeMap<String, Value> =
        serde_json::from_str(&fs::read_to_string(fixtures.join("golden.json")).unwrap()).unwrap();
    assert!(golden.len() >= 7);
    for (id, turns) in golden {
        let read = read_copilot_session_state(&fixtures.join("copilot"), &id)
            .map_or(Value::Null, |text| serde_json::from_str(&text).unwrap());
        assert_eq!(read, turns, "{id}");
    }
}

#[test]
fn copilot_ids_stay_in_the_session_folder() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/transcripts/copilot");
    for id in ["", ".", "..", "a/b", "a\\b", "a\0b", "../copilot/rich"] {
        assert_eq!(read_copilot_session_state(&fixtures, id), None, "{id:?}");
    }
}
