//! What the agent was writing when its last reply was cut off: the person
//! stopped it, the server restarted or was killed, or an error ended it. A stop
//! kills Claude's CLI before the unfinished message reaches its session, Codex
//! drops it on `turn/interrupt`, and Copilot keeps it only while its CLI holds
//! the session in memory (its event log has the abort, not the text); an
//! agent that ends with the server, or with an error, keeps no more. A history
//! handed to a new session leaves cut-off replies out. Yet the chat shows that
//! text, so the next message tells the agent what it was.
//!
//! The note is read from the stored chat alone: the reply just before the new
//! message. So it goes with one message only, be it the person's or the one
//! that continues a chat after a restart, and the same after a restart, in a
//! fork (which copies the turns) and wherever the turn runs. A restart leaves
//! the reply as `restart_recovery` (or Node's `finalize-orphaned-turn.ts`)
//! settled it, also when the server was killed or does not continue chats.

use coc_native_core::executors::{as_str, get, truthy};
use coc_native_core::processes::restart_intent::is_restart_error;
use serde_json::Value;

use crate::restart_recovery::CANCELLED;
use crate::turn_end::STOPPED;

/// How many characters of the unfinished text the note keeps: its end.
pub(super) const KEPT: usize = 4_000;

/// The note for the message that follows a reply that was cut off while its
/// last text was being written; `None` for any other.
pub(crate) fn note(chat: &Value) -> Option<String> {
    unfinished(chat).map(|(why, text)| note_of(why, &text))
}

/// Why the reply ended and the text it ended with, when it ended with text: a
/// tool call or anything else after the last text means the text was done.
fn unfinished(chat: &Value) -> Option<(&'static str, String)> {
    let turns = get(Some(chat), "conversationTurns").and_then(Value::as_array)?;
    // The new message, and any before it that got no reply, come first.
    let reply = turns
        .iter()
        .rev()
        .filter(|turn| !truthy(turn.get("displayOnly")))
        .find(|turn| as_str(turn.get("role")) != Some("user"))?;
    let cut_off = as_str(reply.get("role")) == Some("assistant")
        && !truthy(reply.get("deletedAt"))
        && truthy(reply.get("interrupted"));
    if !cut_off {
        return None;
    }
    let reason = as_str(reply.get("interruptionReason")).unwrap_or_default();
    let timeline =
        reply.get("timeline").and_then(Value::as_array).filter(|items| !items.is_empty());
    let text = match timeline {
        Some(items) => {
            let last = items.last()?;
            if as_str(last.get("type")) != Some("content") {
                return None;
            }
            as_str(last.get("content"))?
        }
        // What a reply that had written nothing shows instead.
        None => as_str(reply.get("content"))
            .filter(|text| text.strip_prefix("Error: ") != Some(reason))?,
    };
    let text = text.trim();
    (!text.is_empty()).then(|| (why(reason), text.to_owned()))
}

/// How the note begins for a reply that ended for `reason`.
fn why(reason: &str) -> &'static str {
    if reason == STOPPED || reason == CANCELLED {
        "The person stopped your previous reply while you were still writing it"
    } else if is_restart_error(reason) {
        "The CoC server restarted while you were still writing your previous reply"
    } else {
        "An error ended your previous reply while you were still writing it"
    }
}

fn note_of(why: &str, text: &str) -> String {
    let count = text.chars().count();
    let (intro, kept) = if count > KEPT {
        let kept: String = text.chars().skip(count - KEPT).collect();
        let cut = count - KEPT;
        let intro = format!(
            "This is its end as the chat shows it; the first {cut} characters were cut here:"
        );
        (intro, kept)
    } else {
        ("This is what the chat shows of it:".to_owned(), text.to_owned())
    };
    format!(
        "<stopped_reply>\n{why}, so your own record of this chat may lack its last part. \
         {intro}\n\n{kept}\n</stopped_reply>"
    )
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::{note, KEPT};

    fn chat(reply: Value) -> Value {
        json!({ "conversationTurns": [
            { "role": "user", "content": "Tell a long tale", "turnIndex": 0 },
            reply,
            { "role": "user", "content": "What was it about?", "turnIndex": 2 },
        ] })
    }

    fn stopped(content: &str, timeline: Value) -> Value {
        json!({
            "role": "assistant", "content": content, "turnIndex": 1, "timeline": timeline,
            "interrupted": true, "interruptionReason": "Stopped by user",
        })
    }

    fn text(content: &str) -> Value {
        json!({ "type": "content", "content": content })
    }

    fn tool() -> Value {
        json!({ "type": "tool-complete", "toolCall": { "id": "t", "name": "bash" } })
    }

    #[test]
    fn a_reply_stopped_while_writing_gives_its_last_text() {
        let reply = stopped(
            "Done. Once upon a time",
            json!([text("Done."), tool(), text("Once upon a time")]),
        );
        let note = note(&chat(reply)).expect("a note");
        assert!(
            note.starts_with("<stopped_reply>\nThe person stopped your previous reply"),
            "{note}"
        );
        assert!(note.ends_with("\n\nOnce upon a time\n</stopped_reply>"), "{note}");
        assert!(!note.contains("Done."), "{note}");
        assert!(!note.contains("were cut"), "{note}");
    }

    #[test]
    fn a_reply_without_a_timeline_gives_its_text() {
        let note = note(&chat(stopped("Once upon a time", json!([])))).expect("a note");
        assert!(note.contains("\n\nOnce upon a time\n"), "{note}");
    }

    #[test]
    fn nothing_when_the_stop_came_after_the_text_was_done() {
        let reply = stopped("Done.", json!([text("Done."), tool()]));
        assert_eq!(note(&chat(reply)), None);
        assert_eq!(note(&chat(stopped("", json!([])))), None);
        assert_eq!(note(&chat(stopped("  \n", json!([text("  \n")])))), None);
    }

    /// `reply` as a restart left it: the reply that was being written ended
    /// for `reason`, the way `running_work::end_reply` (and Node's
    /// `finalizeOrphanedProcess`) store it.
    fn ended(reply: &Value, reason: &str) -> Value {
        let mut ended = reply.clone();
        ended["interruptionReason"] = json!(reason);
        ended
    }

    const ORPHANED: &str = "Process orphaned by server restart";
    const RESTART: &str = "<stopped_reply>\nThe CoC server restarted while you were still writing";

    #[test]
    fn a_reply_a_restart_cut_off_gives_its_last_text_and_says_the_server_restarted() {
        let writing = stopped(
            "Done. Once upon a time",
            json!([text("Done."), tool(), text("Once upon a time")]),
        );
        // How the next start settles it: after a stop whose drain time was
        // over, after `kill -9`, whether the chat continues by itself or not,
        // and when its task is queued again.
        let told = note(&chat(ended(&writing, ORPHANED))).expect("a note");
        assert!(told.starts_with(RESTART), "{told}");
        assert!(!told.contains("The person"), "{told}");
        assert!(told.ends_with("\n\nOnce upon a time\n</stopped_reply>"), "{told}");
        assert!(!told.contains("Done."), "{told}");
        // A stored reply without a timeline.
        let plain = ended(&stopped("Once upon a", json!([])), ORPHANED);
        let told = note(&chat(plain)).expect("a note");
        assert!(told.starts_with(RESTART), "{told}");
        assert!(told.contains("\n\nOnce upon a\n"), "{told}");
    }

    #[test]
    fn nothing_when_a_restart_cut_off_a_reply_that_wrote_nothing() {
        let empty = ended(&stopped(&format!("Error: {ORPHANED}"), json!([])), ORPHANED);
        assert_eq!(note(&chat(empty)), None);
        let tools = ended(&stopped(&format!("Error: {ORPHANED}"), json!([tool()])), ORPHANED);
        assert_eq!(note(&chat(tools)), None);
    }

    #[test]
    fn a_stop_keeps_its_own_words_also_when_a_restart_settled_it() {
        let writing = stopped("Once upon a time", json!([text("Once upon a time")]));
        for stop in [writing.clone(), ended(&writing, "Process cancelled")] {
            let told = note(&chat(stop)).expect("a note");
            let words = "<stopped_reply>\nThe person stopped your previous reply while you were \
                         still writing it, so your own record of this chat may lack its last part.";
            assert!(told.starts_with(words), "{told}");
            assert!(!told.contains("restarted"), "{told}");
        }
    }

    #[test]
    fn a_reply_an_error_ended_says_so() {
        let writing = stopped("Once upon a time", json!([text("Once upon a time")]));
        let note = note(&chat(ended(&writing, "Copilot lost its connection"))).expect("a note");
        assert!(note.starts_with("<stopped_reply>\nAn error ended your previous reply"), "{note}");
        assert!(note.contains("\n\nOnce upon a time\n"), "{note}");
    }

    #[test]
    fn nothing_when_the_reply_was_not_cut_off() {
        let mut done = stopped("Once upon a time", json!([text("Once upon a time")]));
        done.as_object_mut().unwrap().remove("interrupted");
        assert_eq!(note(&chat(done.clone())), None);
        done.as_object_mut().unwrap().remove("interruptionReason");
        assert_eq!(note(&chat(done)), None);
        let mut deleted = stopped("Once upon a time", json!([text("Once upon a time")]));
        deleted["deletedAt"] = json!("2026-01-01T00:00:00.000Z");
        assert_eq!(note(&chat(deleted)), None);
    }

    #[test]
    fn only_the_message_right_after_the_stop_gets_it() {
        let writing = stopped("Once upon a time", json!([text("Once upon a time")]));
        for reply in [writing.clone(), ended(&writing, ORPHANED)] {
            let mut later = chat(reply.clone());
            let turns = later["conversationTurns"].as_array_mut().unwrap();
            turns.push(json!({ "role": "assistant", "content": "A fox.", "turnIndex": 3 }));
            turns.push(json!({ "role": "user", "content": "Shorter", "turnIndex": 4 }));
            assert_eq!(note(&later), None);
            // A line only shown in the chat does not count as a reply.
            let mut shown = chat(reply);
            let turns = shown["conversationTurns"].as_array_mut().unwrap();
            turns.insert(2, json!({ "role": "assistant", "content": "Note", "displayOnly": true }));
            assert!(note(&shown).is_some());
        }
    }

    #[test]
    fn a_long_text_keeps_its_end_and_says_the_beginning_was_cut() {
        let long = format!("{}{}", "é".repeat(500), "x".repeat(KEPT - 1) + "!");
        let note = note(&chat(stopped(&long, json!([text(&long)])))).expect("a note");
        assert!(note.contains("the first 500 characters were cut"), "{note}");
        let kept = format!("\n\n{}!\n</stopped_reply>", "x".repeat(KEPT - 1));
        assert!(note.ends_with(&kept));
        assert!(!note.contains('é'));
    }
}
