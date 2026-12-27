//! Read-only reconstruction of GitHub Copilot's `events.jsonl` transcripts,
//! and the JSON and text helpers shared with other modules.
//!
//! Every read streams the file line by line, so a large transcript is never
//! held as one string, and malformed lines are skipped as a partially-written
//! log allows. `tests/transcripts.rs` pins the output with goldens. Nothing
//! here writes to the CLI's files.

mod copilot;
pub mod json;
pub(crate) mod turns;

pub use copilot::is_safe_session_id;

use std::fs::File;
use std::io::{self, BufRead, BufReader};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use json::Json;
pub use turns::js_trim;

/// Call `visit` with every line of `path` that parses as JSON.
///
/// Lines are split on `\n`, decoded lossily (as Node's `utf8` read does) and
/// trimmed with JavaScript's whitespace set before parsing.
pub fn for_each_json_line(path: &Path, mut visit: impl FnMut(&Json)) -> io::Result<()> {
    let mut reader = BufReader::with_capacity(256 * 1024, File::open(path)?);
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&line);
        let trimmed = js_trim(&text);
        if trimmed.is_empty() {
            continue;
        }
        if let Some(value) = Json::parse(trimmed) {
            visit(&value);
        }
    }
}

/// Reconstruct `<session_state_dir>/<session_id>/events.jsonl` as the JSON
/// text of `ReconstructedConversationTurn[]`.
///
/// `None` for an unsafe id, a missing or unreadable log, or a log without
/// usable turns, so the caller falls back to `session-store.db`.
pub fn read_copilot_session_state(session_state_dir: &Path, session_id: &str) -> Option<String> {
    if !copilot::is_safe_session_id(session_id) {
        return None;
    }
    let path = session_state_dir.join(session_id).join("events.jsonl");
    let mut parser = copilot::CopilotParser::default();
    for_each_json_line(&path, |event| parser.push(event)).ok()?;
    parser.finish().map(|conversation| conversation.to_json())
}

/// `new Date(mtimeMs).toISOString()`.
pub fn iso_time(time: SystemTime) -> String {
    let millis = time.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let days = millis.div_euclid(86_400_000);
    let ms_of_day = millis.rem_euclid(86_400_000);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        ms_of_day / 3_600_000,
        ms_of_day / 60_000 % 60,
        ms_of_day / 1000 % 60,
        ms_of_day % 1000
    )
}
