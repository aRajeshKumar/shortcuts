//! Copilot CLI processes: `copilot --headless --no-auto-update --stdio` and its
//! `Content-Length` framed JSON-RPC ([`CopilotConnection`]). The child gets exactly
//! the environment it is started with, the token included, never this process's own.
//!
//! A chat turn on one is a [`crate::copilot_run`], from opening the session to
//! detaching; [`Conn::follow`] gives a run what the CLI sends while it lasts.
//! [`Conn::dispose`] kills the CLI's process tree.
//!
//! Copilot's own terminal app gives its session over a socket instead
//! ([`Conn::joined`]). What happens there outside a chat's turn is kept for the turn
//! that takes it over ([`Outside`]).
//!
//! Nothing here logs what messages carry; nothing is resent; every CLI stops with
//! this process.

use std::collections::{HashMap, VecDeque};
use std::net::TcpStream;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use coc_native_core::codex::client::Said;
use coc_native_core::copilot::connection::DISPOSED_REASON;
use coc_native_core::copilot::{CopilotConnection, CopilotEvent, CopilotSpawnOptions};
use coc_native_core::jsonrpc_stdio::Event;
use coc_native_core::ralph::json::Js;
use coc_native_core::transcripts::json::{field_str, Json};
use serde_json::{json, Value};
use tokio::sync::oneshot;

use crate::copilot_run::Run;
use crate::wsl_agent::WslAgent;

/// Gets a request's result as JSON text, or the error's message.
type Waiter = oneshot::Sender<Result<String, String>>;

/// Begins the ids of the messages that CoC sends (`clientTurnId`).
pub(crate) const OWN_MESSAGE: &str = "coc-";
/// Why a connection to the terminal app is over.
const TERMINAL_CLOSED: &str = "Copilot's terminal was closed or went on to another session";
/// How many turns that no chat took over are kept.
const MAX_KEPT: usize = 8;

/// The message a person wrote in the terminal, when `event` is one: its id and
/// text.
pub(crate) fn typed(event: &Json) -> Option<(&str, &str)> {
    if event.get("type").and_then(Json::as_str) != Some("user.message") {
        return None;
    }
    let data = event.get("data")?;
    let set = |of: &Json, key: &str| !matches!(of.get(key), None | Some(Json::Null));
    let own = field_str(Some(data), "clientTurnId").is_some_and(|id| id.starts_with(OWN_MESSAGE));
    let automatic = matches!(data.get("isAutopilotContinuation"), Some(Json::Bool(true)));
    // Other messages are of skills, sub-agents and schedules.
    if own || automatic || set(data, "source") || set(event, "agentId") {
        return None;
    }
    let text = field_str(Some(data), "content").filter(|text| !text.trim().is_empty())?;
    Some((field_str(Some(data), "messageId")?, text))
}

/// A turn that a message of the terminal began, with its events so far.
struct OutsideTurn {
    message: String,
    events: Vec<Json>,
    over: bool,
}

/// The session of the terminal app, and what happens there outside a chat's turn.
struct Outside {
    session: String,
    turns: Mutex<VecDeque<OutsideTurn>>,
    /// Hears of each message written there, on the connection's thread.
    hear: Box<dyn Fn(Said) + Send + Sync>,
}

impl Outside {
    /// An event of the session, for the run that follows it if one does.
    fn on_event(&self, routes: &Routes, event: &Json) {
        // Held to the end: no run takes over meanwhile.
        let mut turns = lock(&self.turns);
        let mut starts = None;
        if !routes.run(Some(&self.session)).is_some_and(|run| run.on_event(event)) {
            let goes_on = turns.back().is_some_and(|turn| !turn.over);
            if let Some((message, _)) = typed(event).filter(|_| !goes_on) {
                starts = Some(message.to_owned());
                if turns.len() == MAX_KEPT {
                    turns.pop_front();
                }
                let message = message.to_owned();
                turns.push_back(OutsideTurn { message, events: Vec::new(), over: false });
            }
            if let Some(turn) = turns.back_mut().filter(|turn| !turn.over) {
                turn.events.push(event.clone());
                turn.over = event.get("type").and_then(Json::as_str) == Some("session.idle");
            }
        }
        if let Some((id, text)) = typed(event) {
            (self.hear)(Said {
                id: id.to_owned(),
                thread: self.session.clone(),
                text: text.trim().to_owned(),
                starts,
            });
        }
    }
}

/// Where a connection's messages go: answers by request id, and the sessions
/// that runs follow. Everything else goes to who started the CLI.
#[derive(Default)]
struct Routes {
    waiters: Mutex<HashMap<u32, Waiter>>,
    sessions: Mutex<HashMap<String, Arc<Run>>>,
    /// Set for the terminal app.
    outside: Option<Outside>,
}

impl Routes {
    fn run(&self, session_id: Option<&str>) -> Option<Arc<Run>> {
        lock(&self.sessions).get(session_id?).cloned()
    }

    /// The CLI is gone: runs and their requests fail with `reason`.
    fn close(&self, reason: &str) {
        let waiters = std::mem::take(&mut *lock(&self.waiters));
        for waiter in waiters.into_values() {
            let _ = waiter.send(Err(reason.to_owned()));
        }
        let runs = std::mem::take(&mut *lock(&self.sessions));
        for run in runs.into_values() {
            run.closed(reason);
        }
    }
}

/// One CLI child and where its messages go.
pub(crate) struct Conn {
    connection: CopilotConnection,
    routes: Arc<Routes>,
    /// What runs the CLI in a WSL distribution, when it is not on this computer.
    wsl: Option<Arc<WslAgent>>,
    version: OnceLock<String>,
}

impl Conn {
    /// The CLI's version, once it has agreed on the protocol.
    pub(crate) fn version(&self) -> &str {
        self.version.get().map_or("", String::as_str)
    }

    pub(crate) fn set_version(&self, version: String) {
        let _ = self.version.set(version);
    }

    /// Start the CLI; `lines` gets what no run asked for.
    pub(crate) async fn start(
        options: CopilotSpawnOptions,
        wsl: Option<Arc<WslAgent>>,
        lines: impl Fn(Vec<Value>) + Send + Sync + 'static,
    ) -> Result<Arc<Conn>, String> {
        let routes: Arc<Routes> = Arc::default();
        let callback_routes = Arc::clone(&routes);
        let connection = tokio::task::spawn_blocking(move || {
            CopilotConnection::spawn(&options, move |batch| {
                hand_on(batch, &callback_routes, &lines);
            })
        })
        .await
        .map_err(|error| error.to_string())??;
        Ok(Arc::new(Conn { connection, routes, wsl, version: OnceLock::new() }))
    }

    /// The connection that the terminal app `pid` opened with `session`; `hear` gets
    /// each message written there, on the connection's thread.
    pub(crate) fn joined(
        stream: TcpStream,
        pid: u32,
        session: &str,
        hear: impl Fn(Said) + Send + Sync + 'static,
        lines: impl Fn(Vec<Value>) + Send + Sync + 'static,
    ) -> Result<Arc<Conn>, String> {
        let outside =
            Outside { session: session.to_owned(), turns: Mutex::default(), hear: Box::new(hear) };
        let routes = Arc::new(Routes { outside: Some(outside), ..Routes::default() });
        let callback_routes = Arc::clone(&routes);
        let hand_on = move |batch| hand_on(batch, &callback_routes, &lines);
        let connection = CopilotConnection::joined(stream, pid, TERMINAL_CLOSED, hand_on)
            .map_err(|error| error.to_string())?;
        Ok(Arc::new(Conn { connection, routes, wsl: None, version: OnceLock::new() }))
    }

    /// Give `run` the terminal's session: with `message`, the turn that this one
    /// began there, from its start; otherwise a turn that runs. `false` when the
    /// message's turn is not known.
    pub(crate) fn take_over(&self, run: &Arc<Run>, message: Option<&str>) -> bool {
        let Some(outside) = &self.routes.outside else { return false };
        let mut turns = lock(&outside.turns);
        let at = turns.iter().position(|turn| match message {
            Some(message) => turn.message == message,
            None => !turn.over,
        });
        let turn = at.and_then(|at| turns.remove(at));
        if message.is_some() && turn.is_none() {
            return false;
        }
        for event in turn.iter().flat_map(|turn| &turn.events) {
            run.on_event(event);
        }
        self.follow(&outside.session, Arc::clone(run));
        true
    }

    pub(crate) fn pid(&self) -> u32 {
        self.connection.pid()
    }

    /// Whether the CLI is gone.
    pub(crate) fn is_closed(&self) -> bool {
        self.connection.closed_reason().is_some()
    }

    #[cfg(test)]
    pub(crate) fn process_running(&self) -> bool {
        self.connection.process_running()
    }

    pub(crate) fn wait_for_exit(&self, limit: Duration) -> Result<(), String> {
        self.connection.wait_for_exit(limit)
    }

    /// Send a request and wait for its result, as JSON text.
    pub(crate) async fn call(&self, method: &str, params: &str) -> Result<String, String> {
        let gone = || self.connection.closed_reason().unwrap_or_else(|| DISPOSED_REASON.into());
        let answer = self.request(method, params).ok_or_else(gone)?;
        answer.await.unwrap_or_else(|_| Err(gone()))
    }

    /// Close the CLI's stdin, which lets it finish and exit.
    pub(crate) fn end_input(&self) {
        self.connection.end_input();
    }

    /// Kill the CLI's process tree, also what it started in WSL; runs and
    /// requests on it fail.
    pub(crate) async fn dispose(self: Arc<Self>) {
        self.connection.dispose();
        self.routes.close(DISPOSED_REASON);
        if let Some(wsl) = &self.wsl {
            wsl.stop().await;
        }
        // Dropping the last handle waits for the child's threads.
        let _ = tokio::task::spawn_blocking(move || drop(self)).await;
    }

    /// Send a request for a run; `None` when the CLI is gone.
    pub(crate) fn request(
        &self,
        method: &str,
        params: &str,
    ) -> Option<oneshot::Receiver<Result<String, String>>> {
        let (tx, rx) = oneshot::channel();
        // The waiter is in place before the CLI can answer.
        let mut waiters = lock(&self.routes.waiters);
        let id = self.connection.request(method, Some(params)).ok()?;
        waiters.insert(id, tx);
        Some(rx)
    }

    pub(crate) fn respond(&self, id: &str, result: &str) {
        let _ = self.connection.respond(id, result);
    }

    pub(crate) fn respond_error(&self, id: &str, code: f64, message: &str) {
        self.connection.respond_error(id, code, message);
    }

    /// Give `run` the events and questions of session `id`.
    pub(crate) fn follow(&self, id: &str, run: Arc<Run>) {
        lock(&self.routes.sessions).insert(id.to_owned(), run);
    }

    pub(crate) fn unfollow(&self, id: &str, run: &Arc<Run>) {
        let mut sessions = lock(&self.routes.sessions);
        if sessions.get(id).is_some_and(|followed| Arc::ptr_eq(followed, run)) {
            sessions.remove(id);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// [`route`] a batch in the CLI's order: `lines` has what came before an
/// answer when that answer's caller goes on.
fn hand_on(batch: Vec<CopilotEvent>, routes: &Routes, lines: &impl Fn(Vec<Value>)) {
    let mut unrouted = Vec::new();
    for event in batch {
        if matches!(event, Event::Response { .. }) && !unrouted.is_empty() {
            lines(std::mem::take(&mut unrouted));
        }
        unrouted.extend(route(event, routes));
    }
    if !unrouted.is_empty() {
        lines(unrouted);
    }
}

/// Hand one CLI event to the run it belongs to, or make it a line for who started the CLI.
fn route(event: CopilotEvent, routes: &Routes) -> Option<Value> {
    Some(match event {
        Event::Notification { method, params } => {
            if method == "session.event"
                && (routes.outside.is_some() || !lock(&routes.sessions).is_empty())
            {
                let parsed = Some(params.as_str()).and_then(Json::parse);
                let session = field_str(parsed.as_ref(), "sessionId");
                let event = parsed.as_ref().and_then(|parsed| parsed.get("event"));
                if let Some(outside) = &routes.outside {
                    if let Some(event) = event.filter(|_| session == Some(&*outside.session)) {
                        outside.on_event(routes, event);
                    }
                    return None;
                }
                if let Some(run) = routes.run(session) {
                    if let Some(event) = event {
                        run.on_event(event);
                    }
                    return None;
                }
            }
            json!({ "kind": "notification", "method": method, "params": params })
        }
        Event::Request { id, method, params } => {
            if method == "userInput.request" {
                let parsed = Some(params.as_str()).and_then(Json::parse);
                if let Some(run) = routes.run(field_str(parsed.as_ref(), "sessionId")) {
                    let params = Some(params.as_str()).and_then(Js::parse).unwrap_or(Js::Undef);
                    run.on_user_input(id, params);
                    return None;
                }
            }
            json!({ "kind": "request", "requestId": id, "method": method, "params": params })
        }
        Event::Response { id, outcome } => {
            if let Some(waiter) = lock(&routes.waiters).remove(&id) {
                let _ = waiter.send(outcome.map_err(|error| error.message));
            }
            return None;
        }
        Event::Closed { reason } => {
            routes.close(&reason);
            json!({ "kind": "closed", "reason": reason })
        }
    })
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    #[test]
    fn an_answer_never_overtakes_the_events_before_it() {
        let routes = Routes::default();
        let (tx, answer) = oneshot::channel();
        let answer = RefCell::new(answer);
        lock(&routes.waiters).insert(1, tx);
        let event =
            |method: &str| Event::Notification { method: method.into(), params: "{}".into() };
        let batch = vec![
            event("before"),
            Event::Response { id: 1, outcome: Ok("{}".into()) },
            event("after"),
        ];
        let heard = RefCell::new(Vec::new());
        hand_on(batch, &routes, &|lines: Vec<Value>| {
            let answered = answer.borrow_mut().try_recv().is_ok();
            assert_eq!(answered, !heard.borrow().is_empty());
            heard.borrow_mut().extend(lines.iter().map(|line| line["method"].clone()));
        });
        assert_eq!(heard.into_inner(), ["before", "after"]);
    }
}
