//! Reads what an extension canvas shows, from the open desktop window that
//! shows it.
//!
//! A window says which canvases it shows. A question goes to the window that
//! named the canvas last, and fails when that window stops showing it,
//! disconnects or takes more than 10 seconds.

use super::{client, only_keys, text, unknown, Effects, Ordered};
use crate::devtunnel::js::utf16_len;
use crate::ralph::json::Js;

/// The most text a page may answer with, in UTF-16 units. The desktop app cuts
/// longer pages.
const TEXT_LIMIT: usize = 20_000;
const TITLE_LIMIT: usize = 512;
const NOT_SHOWN: &str = "No CoC desktop window shows this extension page now";

type Canvas = (String, String);

struct Question {
    client: u32,
    canvas: Canvas,
}

#[derive(Default)]
pub struct ExtensionPageRelay {
    /// The canvases each window shows; the window that spoke last is last.
    windows: Vec<(u32, Vec<Canvas>)>,
    pending: Ordered<String, Question>,
}

impl ExtensionPageRelay {
    pub fn run(&mut self, op: &Js) -> Result<Js, String> {
        let mut out = Effects::default();
        let mut more = Vec::new();
        let id = text(op, "id").unwrap_or_default();
        match text(op, "op").unwrap_or_default() {
            "advertise" => self.shows(client(op), canvases(&op.prop("canvases")), &mut out),
            "disconnect" => self.shows(client(op), Vec::new(), &mut out),
            "reply" => self.reply(op, &mut out),
            "ask" => {
                if let Err(why) = self.ask(id, op, &mut out) {
                    more.push(("refused", Js::str(why)));
                }
            }
            "timeout" => {
                self.end(
                    id,
                    ("error", Js::str("The extension page did not answer in 10s")),
                    &mut out,
                );
            }
            "abort" => self.end(id, ("aborted", true.into()), &mut out),
            "failed" => self.end(id, ("error", Js::str(NOT_SHOWN)), &mut out),
            _ => return Err(unknown(op)),
        }
        Ok(out.answer(more))
    }

    fn shows(&mut self, client: u32, canvases: Vec<Canvas>, out: &mut Effects) {
        let waiting = self.pending.0.iter();
        let gone = waiting
            .filter(|(_, asked)| asked.client == client && !canvases.contains(&asked.canvas))
            .map(|(id, _)| id.clone());
        for id in gone.collect::<Vec<_>>() {
            self.end(&id, ("error", Js::str("The extension page was closed")), out);
        }
        self.windows.retain(|(window, _)| *window != client);
        if !canvases.is_empty() {
            self.windows.push((client, canvases));
        }
    }

    fn ask(&mut self, id: &str, op: &Js, out: &mut Effects) -> Result<(), &'static str> {
        let canvas = canvas(op).ok_or("An extension page needs a workspace and a canvas")?;
        let mut windows = self.windows.iter().rev();
        let (client, _) = windows.find(|(_, shown)| shown.contains(&canvas)).ok_or(NOT_SHOWN)?;
        let request = Js::obj(vec![
            ("id", Js::str(id)),
            ("workspaceId", Js::str(&*canvas.0)),
            ("canvasId", Js::str(&*canvas.1)),
        ]);
        let message =
            Js::obj(vec![("type", Js::str("extension-page-request")), ("request", request)]);
        let failed = Js::obj(vec![("op", Js::str("failed")), ("id", Js::str(id))]);
        self.pending.set(id.to_owned(), Question { client: *client, canvas });
        out.send(*client, &message, Some(failed));
        Ok(())
    }

    fn reply(&mut self, op: &Js, out: &mut Effects) {
        let reply = op.prop("reply");
        let id = text(&reply, "id").unwrap_or_default();
        if self.pending.get(&id.to_owned()).is_none_or(|asked| asked.client != client(op)) {
            return;
        }
        let outcome = match (reply.get("page"), text(&reply, "error")) {
            (Some(page), None) if is_page(page) => ("ok", page.clone()),
            (None, Some(error)) if utf16_len(error) <= TITLE_LIMIT => ("error", Js::str(error)),
            _ => ("error", Js::str("Invalid answer of the extension page")),
        };
        self.end(id, outcome, out);
    }

    fn end(&mut self, id: &str, outcome: (&str, Js), out: &mut Effects) {
        if self.pending.remove(&id.to_owned()).is_some() {
            out.finish(id, vec![outcome]);
        }
    }
}

/// `{ title, text, truncated }`, within the limits.
fn is_page(page: &Js) -> bool {
    let within = |key, limit| text(page, key).is_some_and(|text| utf16_len(text) <= limit);
    matches!(page, Js::Obj(fields) if only_keys(fields, &["title", "text", "truncated"]))
        && within("title", TITLE_LIMIT)
        && within("text", TEXT_LIMIT)
        && matches!(page.get("truncated"), Some(Js::Bool(_)))
}

fn canvas(value: &Js) -> Option<Canvas> {
    let part = |key| text(value, key).filter(|text| !text.is_empty()).map(str::to_owned);
    part("workspaceId").zip(part("canvasId"))
}

fn canvases(value: &Js) -> Vec<Canvas> {
    match value {
        Js::Arr(canvases) => canvases.iter().filter_map(canvas).collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// The effects of an operation, or why it was refused.
    fn run(relay: &mut ExtensionPageRelay, op: Value) -> Value {
        let done = relay.run(&Js::parse(&op.to_string()).unwrap()).unwrap();
        let done: Value = serde_json::from_str(&done.stringify().unwrap()).unwrap();
        if done["refused"].is_null() {
            done["effects"].clone()
        } else {
            done["refused"].clone()
        }
    }

    fn shows(relay: &mut ExtensionPageRelay, client: u32, canvases: &[&str]) -> Value {
        let canvases: Vec<_> =
            canvases.iter().map(|id| json!({ "workspaceId": "w", "canvasId": id })).collect();
        run(relay, json!({ "op": "advertise", "client": client, "canvases": canvases }))
    }

    fn ask(relay: &mut ExtensionPageRelay, id: &str, canvas: &str) -> Value {
        run(relay, json!({ "op": "ask", "id": id, "workspaceId": "w", "canvasId": canvas }))
    }

    fn reply(relay: &mut ExtensionPageRelay, client: u32, reply: Value) -> Value {
        run(relay, json!({ "op": "reply", "client": client, "reply": reply }))
    }

    #[test]
    fn asks_the_window_that_shows_the_canvas() {
        let mut relay = ExtensionPageRelay::default();
        assert_eq!(ask(&mut relay, "0", "a"), NOT_SHOWN);
        shows(&mut relay, 1, &["a"]);
        shows(&mut relay, 2, &["b"]);
        let sent = ask(&mut relay, "1", "a");
        assert_eq!(sent[0]["send"], 1);
        let message: Value = serde_json::from_str(sent[0]["text"].as_str().unwrap()).unwrap();
        let request = json!({ "id": "1", "workspaceId": "w", "canvasId": "a" });
        assert_eq!(message, json!({ "type": "extension-page-request", "request": request }));
        let page = json!({ "title": "Board", "text": "3 tasks", "truncated": false });
        // Another window's answer does not count.
        assert_eq!(reply(&mut relay, 2, json!({ "id": "1", "page": page })), json!([]));
        let answered = reply(&mut relay, 1, json!({ "id": "1", "page": page }));
        assert_eq!(answered, json!([{ "finish": "1", "ok": page }]));
        assert_eq!(reply(&mut relay, 1, json!({ "id": "1", "page": page })), json!([]));
    }

    #[test]
    fn a_question_ends_when_its_page_closes() {
        let mut relay = ExtensionPageRelay::default();
        let closed = |id| json!([{ "finish": id, "error": "The extension page was closed" }]);
        shows(&mut relay, 1, &["a", "b"]);
        ask(&mut relay, "1", "a");
        assert_eq!(shows(&mut relay, 1, &["a"]), json!([]));
        assert_eq!(shows(&mut relay, 1, &["b"]), closed("1"));
        ask(&mut relay, "2", "b");
        assert_eq!(run(&mut relay, json!({ "op": "disconnect", "client": 1 })), closed("2"));
        assert_eq!(ask(&mut relay, "3", "b"), NOT_SHOWN);
    }

    #[test]
    fn refuses_answers_that_are_no_page() {
        let mut relay = ExtensionPageRelay::default();
        shows(&mut relay, 1, &["a"]);
        let invalid = "Invalid answer of the extension page";
        for (answer, error) in [
            (json!({ "error": "The page is still loading." }), "The page is still loading."),
            (json!({}), invalid),
            (json!({ "page": { "title": "", "text": 1, "truncated": false } }), invalid),
            (json!({ "page": { "title": "", "text": "", "truncated": false, "x": 1 } }), invalid),
            (
                json!({ "page": { "title": "", "text": "x".repeat(20_001), "truncated": true } }),
                invalid,
            ),
        ] {
            ask(&mut relay, "1", "a");
            let mut answer = answer;
            answer["id"] = json!("1");
            let ended = json!([{ "finish": "1", "error": error }]);
            assert_eq!(reply(&mut relay, 1, answer), ended);
        }
        ask(&mut relay, "2", "a");
        let late = json!([{ "finish": "2", "error": "The extension page did not answer in 10s" }]);
        assert_eq!(run(&mut relay, json!({ "op": "timeout", "id": "2" })), late);
    }
}
