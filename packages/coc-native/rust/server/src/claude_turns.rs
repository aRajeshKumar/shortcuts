//! Claude Code CLI processes.
//!
//! A [`Query`] is one CLI process with its stream-json protocol
//! ([`ClaudeConnection`]) and the Agent SDK's end-of-run rule ([`ClaudeRun`],
//! with its busy-session ceiling and the input that stays open until the run
//! ends). Chat turns ([`crate::claude_run`]), the model list and `/compact` use
//! one.
//!
//! A query lives until its CLI exits or its owner closes it ([`Query::close`]
//! gives the CLI [`CLOSE_GRACE`] to exit, [`Query::kill`] does not); its process
//! tree goes with it, also when this process stops.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use coc_native_core::claude::connection::DISPOSED_REASON;
use coc_native_core::claude::{
    Ceiling, ClaudeConnection, ClaudeEvent, ClaudeRun, ClaudeSpawnOptions,
};
use coc_native_core::jsonrpc_stdio::Event;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};

use crate::chat_database::ChatDatabase;
use crate::claude_run::{ClaudeProvider, Runs};
use crate::internal::{ChannelError, ErrorCode};
use crate::provider_accounts::ProviderAccounts;
use crate::rpc::Upstream;
use crate::wsl_agent::{WslAgent, WslAgents};

/// How long a closed query waits for the CLI to exit before killing it (the SDK's).
pub const CLOSE_GRACE: Duration = Duration::from_millis(2_000);
/// How long after a `result` the run may stay busy before it counts as ended (the SDK's).
pub const RUN_END_CEILING: Duration = Duration::from_millis(600_000);

pub(crate) fn invalid(message: impl Into<String>) -> ChannelError {
    ChannelError::new(ErrorCode::InvalidArgument, message)
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// The line for the CLI's answer to `initialize`.
fn initialized(outcome: Result<String, String>) -> Value {
    match outcome {
        Ok(response) => json!({
            "kind": "initialized",
            "response": serde_json::from_str::<Value>(&response).unwrap_or(json!({})),
        }),
        Err(message) => json!({ "kind": "initializeFailed", "message": message }),
    }
}

/// One query's state.
struct QueryState {
    run: ClaudeRun,
    bidirectional: bool,
    closing: bool,
    closed: bool,
    inputs: usize,
    /// Bumped to clear (or re-arm) the busy-session ceiling.
    ceiling: u64,
    /// The query's lines; `None` once the `closed` line went out.
    out: Option<mpsc::UnboundedSender<Value>>,
    /// The `initialize` request, until it is answered. Its line keeps its
    /// place among the frames.
    initialize: Option<u32>,
    waiting: HashMap<u32, oneshot::Sender<Result<String, String>>>,
}

/// One CLI process and its run.
pub(crate) struct Query {
    connection: ClaudeConnection,
    state: Mutex<QueryState>,
    /// Bumped whenever the run may have ended (or the query closes).
    run_changed: watch::Sender<u64>,
    /// Bumped once the CLI exited.
    exited: watch::Sender<bool>,
    /// What runs the CLI in a WSL distribution, when it is not on this computer.
    wsl: Option<Arc<WslAgent>>,
}

impl Query {
    fn send(state: &QueryState, line: Value) {
        if let Some(out) = &state.out {
            let _ = out.send(line);
        }
    }

    fn bump_run(&self) {
        self.run_changed.send_modify(|n| *n += 1);
    }

    fn arm_ceiling(self: &Arc<Self>, state: &mut QueryState) {
        state.ceiling += 1;
        let generation = state.ceiling;
        let query = Arc::clone(self);
        tokio::spawn(async move {
            tokio::time::sleep(RUN_END_CEILING).await;
            let mut state = lock(&query.state);
            if state.ceiling == generation && !state.closed {
                state.run.expire();
                drop(state);
                query.bump_run();
            }
        });
    }

    fn on_event(self: &Arc<Self>, event: ClaudeEvent) {
        match event {
            Event::Notification { method, params: line } => {
                let mut state = lock(&self.state);
                if method == "control_cancel_request" {
                    if let Some(id) = serde_json::from_str::<Value>(&line)
                        .ok()
                        .and_then(|message| message.get("request_id").cloned())
                        .filter(|id| id.is_string() || id.is_number())
                    {
                        Self::send(
                            &state,
                            json!({ "kind": "cancel", "requestId": id.to_string() }),
                        );
                    }
                }
                let step = state.run.message(&line);
                if step.ceiling != Ceiling::Keep {
                    state.ceiling += 1;
                }
                if step.ceiling == Ceiling::Arm && !state.closing {
                    self.arm_ceiling(&mut state);
                }
                let ended = state.run.ended();
                if step.deliver {
                    Self::send(&state, json!({ "kind": "frame", "line": line }));
                }
                drop(state);
                if ended {
                    self.bump_run();
                }
            }
            Event::Request { id, method, params } => {
                let request = serde_json::from_str::<Value>(&params).unwrap_or(Value::Null);
                let state = lock(&self.state);
                Self::send(
                    &state,
                    json!({ "kind": "request", "requestId": id, "subtype": method, "request": request }),
                );
            }
            Event::Response { id, outcome } => {
                let mut state = lock(&self.state);
                if state.initialize == Some(id) {
                    state.initialize = None;
                    Self::send(&state, initialized(outcome));
                } else if let Some(waiter) = state.waiting.remove(&id) {
                    let _ = waiter.send(outcome);
                }
            }
            Event::Closed { reason } => self.closed(reason),
        }
    }

    /// The CLI exited (or was killed): fail what waits, send `closed`.
    fn closed(&self, reason: String) {
        let mut state = lock(&self.state);
        if state.closed {
            return;
        }
        state.closed = true;
        state.ceiling += 1;
        if state.initialize.take().is_some() {
            Self::send(&state, initialized(Err(reason.clone())));
        }
        for (_, waiter) in state.waiting.drain() {
            let _ = waiter.send(Err(reason.clone()));
        }
        let exit_error = state.run.exit_error(&reason);
        Self::send(&state, json!({ "kind": "closed", "reason": reason, "exitError": exit_error }));
        state.out = None;
        drop(state);
        self.exited.send_replace(true);
        self.bump_run();
    }

    /// Start a CLI and send `initialize` (JSON text), as the SDK does. Its
    /// lines (see `open` in the module docs) come on the receiver.
    pub(crate) fn start(
        options: &ClaudeSpawnOptions,
        initialize: Option<&str>,
        bidirectional: bool,
        wsl: Option<Arc<WslAgent>>,
    ) -> Result<(Arc<Self>, mpsc::UnboundedReceiver<Value>), String> {
        let (out, lines) = mpsc::unbounded_channel::<Value>();
        let (events_tx, mut events) = mpsc::unbounded_channel::<ClaudeEvent>();
        let connection = ClaudeConnection::spawn(options, move |batch| {
            for event in batch {
                let _ = events_tx.send(event);
            }
        })?;
        let _ = out.send(json!({ "kind": "spawned", "pid": connection.pid() }));
        let query = Arc::new(Self {
            connection,
            state: Mutex::new(QueryState {
                run: ClaudeRun::new(bidirectional),
                bidirectional,
                closing: false,
                closed: false,
                inputs: 0,
                ceiling: 0,
                out: Some(out),
                initialize: None,
                waiting: HashMap::new(),
            }),
            run_changed: watch::channel(0).0,
            exited: watch::channel(false).0,
            wsl,
        });
        {
            // Under the lock, so the answer finds it.
            let mut state = lock(&query.state);
            match query.connection.request("initialize", initialize) {
                Ok(id) => state.initialize = Some(id),
                Err(error) => Self::send(&state, initialized(Err(error.to_string()))),
            }
        }
        // The CLI's events, in order.
        let driver = Arc::clone(&query);
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                driver.on_event(event);
            }
        });
        Ok((query, lines))
    }

    pub(crate) fn pid(&self) -> u32 {
        self.connection.pid()
    }

    /// End what a CLI in WSL started there.
    pub(crate) async fn stop_in_wsl(&self) {
        if let Some(wsl) = &self.wsl {
            wsl.stop().await;
        }
    }

    pub(crate) fn is_closed(&self) -> bool {
        lock(&self.state).closed
    }

    pub(crate) async fn wait_process(self: &Arc<Self>) -> Result<(), String> {
        let query = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            query.connection.wait_for_exit(Duration::from_secs(10))
        })
        .await
        .map_err(|error| error.to_string())??;
        self.stop_in_wsl().await;
        Ok(())
    }

    fn request(&self, subtype: &str) -> Result<oneshot::Receiver<Result<String, String>>, String> {
        let (tx, rx) = oneshot::channel();
        // Under the lock, so the answer finds its waiter.
        let mut state = lock(&self.state);
        let id = self.connection.request(subtype, None).map_err(|error| error.to_string())?;
        state.waiting.insert(id, tx);
        Ok(rx)
    }

    /// Write a user message (JSON text); `false` once the query is closing.
    pub(crate) fn input(&self, message: &str) -> Result<bool, String> {
        {
            let mut state = lock(&self.state);
            if state.closing || state.closed {
                return Ok(false);
            }
            state.inputs += 1;
            state.run.input();
            state.ceiling += 1;
            self.connection.notify("", Some(message)).map_err(|error| error.to_string())?;
        }
        self.bump_run();
        Ok(true)
    }

    /// The input ended: close the CLI's stdin once the run ends.
    pub(crate) fn end_input(self: &Arc<Self>) {
        let query = Arc::clone(self);
        tokio::spawn(async move {
            let mut changes = query.run_changed.subscribe();
            loop {
                {
                    let state = lock(&query.state);
                    if state.closing || state.closed {
                        return;
                    }
                    if state.inputs == 0 || !state.bidirectional || state.run.ended() {
                        break;
                    }
                }
                if changes.changed().await.is_err() {
                    return;
                }
            }
            query.connection.end_input();
        });
    }

    /// A control request to the CLI, with its response (JSON text).
    pub(crate) async fn control(&self, subtype: &str) -> Result<String, String> {
        self.request(subtype)?.await.unwrap_or_else(|_| Err(DISPOSED_REASON.to_owned()))
    }

    /// Answer a CLI request; `Ok` is JSON text.
    pub(crate) fn respond(&self, id: &str, answer: Result<&str, &str>) -> Result<(), String> {
        match answer {
            Ok(result) => self.connection.respond(id, result).map_err(|error| error.to_string()),
            Err(error) => {
                self.connection.respond_error(id, 0.0, error);
                Ok(())
            }
        }
    }

    /// Close stdin, give the CLI [`CLOSE_GRACE`] to exit, then kill its tree.
    pub(crate) async fn close(&self) {
        {
            let mut state = lock(&self.state);
            if state.closed {
                return;
            }
            state.closing = true;
            state.ceiling += 1;
        }
        self.bump_run();
        self.connection.end_input();
        let mut exited = self.exited.subscribe();
        let _ = tokio::time::timeout(CLOSE_GRACE, exited.wait_for(|exited| *exited)).await;
        self.kill();
    }

    /// Kill the CLI's tree now.
    pub(crate) fn kill(&self) {
        {
            let mut state = lock(&self.state);
            if let Some(wsl) = self.wsl.clone().filter(|_| !state.closed) {
                tokio::spawn(async move { wsl.stop().await });
            }
            state.closing = true;
            state.ceiling += 1;
        }
        self.connection.dispose();
        let reason = self.connection.closed_reason().unwrap_or_else(|| DISPOSED_REASON.to_owned());
        self.closed(reason);
    }
}

/// The Claude queries and turns this process runs.
#[derive(Clone, Default)]
pub struct ClaudeTurns {
    runs: Runs,
}

impl ClaudeTurns {
    /// Turns that can be written to `chats` (`writesTurn`).
    pub fn writing_to(chats: Option<ChatDatabase>) -> Self {
        Self { runs: Runs::writing_to(chats) }
    }

    /// The whole turns, and the sessions kept open between them.
    pub fn runs(&self) -> &Runs {
        &self.runs
    }

    /// The queue's way to run whole turns here, on the same live sessions.
    /// They check their account against `accounts`, when given.
    pub fn provider(
        &self,
        node: Upstream,
        wsl: WslAgents,
        accounts: Option<ProviderAccounts>,
    ) -> ClaudeProvider {
        ClaudeProvider::new(self.runs.clone(), node, wsl, accounts)
    }
}
