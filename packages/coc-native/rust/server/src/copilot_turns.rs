//! Copilot CLI processes: `copilot --headless --no-auto-update --stdio` and its
//! `Content-Length` framed JSON-RPC ([`CopilotConnection`]). The child gets exactly
//! the environment it is started with, the token included, never this process's own.
//!
//! A chat turn on one is a [`crate::copilot_run`], from opening the session to
//! detaching; [`Conn::follow`] gives a run what the CLI sends while it lasts.
//! [`Conn::dispose`] kills the CLI's process tree.
//!
//! Nothing here logs what messages carry; nothing is resent; every CLI stops with
//! this process.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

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

/// Where a connection's messages go: answers by request id, and the sessions
/// that runs follow. Everything else goes to who started the CLI.
#[derive(Default)]
struct Routes {
    waiters: Mutex<HashMap<u32, Waiter>>,
    sessions: Mutex<HashMap<String, Arc<Run>>>,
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
}

impl Conn {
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
        Ok(Arc::new(Conn { connection, routes, wsl }))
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
            if method == "session.event" && !lock(&routes.sessions).is_empty() {
                let parsed = Some(params.as_str()).and_then(Json::parse);
                if let Some(run) = routes.run(field_str(parsed.as_ref(), "sessionId")) {
                    if let Some(event) = parsed.as_ref().and_then(|parsed| parsed.get("event")) {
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
