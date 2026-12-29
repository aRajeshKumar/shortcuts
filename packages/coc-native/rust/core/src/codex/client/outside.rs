//! What another client of a shared app-server does on a thread of
//! [`super::CodexClient`]: Codex's own terminal, opened on the chat's thread.

use super::Params;
use crate::transcripts::json::Json;

/// What the ids of the client's own messages start with.
pub(super) const OWN_MESSAGE: &str = "coc-";
/// How many turns nobody took over are kept.
const MAX_KEPT: usize = 8;

/// A message somebody wrote in the terminal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Said {
    /// Codex's id of the message.
    pub id: String,
    pub thread: String,
    pub text: String,
    /// The turn it started, to take over with [`super::CodexClient::adopt_turn`];
    /// `None` when it joined one.
    pub starts: Option<String>,
}

/// Hears of each [`Said`], on the client's thread.
pub type Listener = Box<dyn Fn(Said) + Send>;

/// A turn the terminal started, with everything that came of it so far.
pub(super) struct OutsideTurn {
    pub thread_id: String,
    pub turn_id: String,
    pub notifications: Vec<(String, Params)>,
    /// Codex's open requests: id, method, params.
    pub requests: Vec<(String, String, Option<String>)>,
    pub ended: bool,
    /// Whether its message was told.
    told: bool,
}

/// The turns of the terminal that no caller has taken over yet.
#[derive(Default)]
pub(super) struct OutsideTurns(Vec<OutsideTurn>);

fn text_of<'a>(params: &'a Json, key: &str) -> Option<&'a str> {
    params.get(key).and_then(Json::as_str)
}

/// The text of a user message's content; a picture is only named.
fn message_text(item: &Json) -> String {
    let parts = item.get("content").and_then(Json::as_array).unwrap_or(&[]);
    let texts = parts.iter().filter_map(|part| match text_of(part, "type")? {
        "text" => text_of(part, "text").map(str::to_owned),
        "image" | "localImage" => Some("[image]".to_owned()),
        _ => None,
    });
    texts.collect::<Vec<_>>().join("\n").trim().to_owned()
}

impl OutsideTurns {
    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// Whether one still runs.
    pub fn any_runs(&self) -> bool {
        self.0.iter().any(|turn| !turn.ended)
    }

    pub fn running_on(&mut self, thread_id: &str) -> Option<&mut OutsideTurn> {
        self.0.iter_mut().find(|turn| !turn.ended && turn.thread_id == thread_id)
    }

    pub fn take(&mut self, turn_id: &str) -> Option<OutsideTurn> {
        let index = self.0.iter().position(|turn| turn.turn_id == turn_id)?;
        Some(self.0.remove(index))
    }

    /// Take in one notification of a thread the client has loaded. `own` says
    /// whether a turn of the client's runs on it. The message in it, if
    /// somebody else wrote one.
    pub fn see(&mut self, method: &str, params: &Json, raw: &Params, own: bool) -> Option<Said> {
        let thread_id = text_of(params, "threadId")?;
        let turn_id = params.get("turn").and_then(|turn| text_of(turn, "id"));
        if method == "turn/started" && !own {
            if self.0.len() == MAX_KEPT {
                self.0.remove(0);
            }
            self.0.push(OutsideTurn {
                thread_id: thread_id.to_owned(),
                turn_id: turn_id?.to_owned(),
                notifications: Vec::new(),
                requests: Vec::new(),
                ended: false,
                told: false,
            });
        }
        let turn = self.running_on(thread_id);
        let said = said(method, params);
        let Some(turn) = turn else { return said };
        turn.notifications.push((method.to_owned(), raw.clone()));
        if method == "turn/completed" && turn_id == Some(turn.turn_id.as_str()) {
            turn.ended = true;
        }
        let mut said = said?;
        if !std::mem::replace(&mut turn.told, true) {
            said.starts = Some(turn.turn_id.clone());
        }
        Some(said)
    }
}

/// The message of another client in a notification.
fn said(method: &str, params: &Json) -> Option<Said> {
    let item = params.get("item").filter(|_| method == "item/started")?;
    let own = text_of(item, "clientId").is_some_and(|id| id.starts_with(OWN_MESSAGE));
    if text_of(item, "type") != Some("userMessage") || own {
        return None;
    }
    let text = message_text(item);
    (!text.is_empty()).then(|| Said {
        id: text_of(item, "id").unwrap_or_default().to_owned(),
        thread: text_of(params, "threadId").unwrap_or_default().to_owned(),
        text,
        starts: None,
    })
}

/// The notifications that `turn` of a thread, as it is now, has come from.
pub(super) fn so_far(thread_id: &str, turn: &Json) -> Vec<(&'static str, Json)> {
    let turn_id = text_of(turn, "id").unwrap_or_default();
    let of_turn = |key: &str, value: Json| {
        Json::Obj(vec![
            ("threadId".to_owned(), Json::Str(thread_id.into())),
            ("turnId".to_owned(), Json::Str(turn_id.into())),
            (key.to_owned(), value),
        ])
    };
    let whole = || {
        let thread = ("threadId".to_owned(), Json::Str(thread_id.into()));
        Json::Obj(vec![thread, ("turn".to_owned(), turn.clone())])
    };
    let mut told = vec![("turn/started", whole())];
    for item in turn.get("items").and_then(Json::as_array).unwrap_or(&[]) {
        told.push(("item/started", of_turn("item", item.clone())));
        if item.get("completedAtMs").is_some_and(Json::truthy) {
            told.push(("item/completed", of_turn("item", item.clone())));
        } else if let Some(text) = text_of(item, "text").filter(|text| !text.is_empty()) {
            let mut delta = of_turn("delta", Json::Str(text.into()));
            if let (Json::Obj(entries), Some(id)) = (&mut delta, item.get("id")) {
                entries.push(("itemId".to_owned(), id.clone()));
            }
            // Only for a reply's text, not for a thought's.
            if text_of(item, "type") == Some("agentMessage") {
                told.push(("item/agentMessage/delta", delta));
            }
        }
    }
    if text_of(turn, "status") != Some("inProgress") {
        told.push(("turn/completed", whole()));
    }
    told
}
