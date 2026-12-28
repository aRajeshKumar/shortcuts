//! Codex chat turns, on a [`CodexClient`]: the `codex app-server` process and its
//! protocol, and the translation of its events into reply text, tool events,
//! `ToolCall` records and usage ([`ExecTurn`], with file diffs from
//! [`FileDiffTracker`]).
//!
//! A turn has its own idle window and wall-clock cap ([`TurnTimers`]): any
//! app-server event is activity, a turn with a running tool or an unanswered
//! approval is blocked rather than idle, an answered approval is activity. When one
//! runs out the turn is interrupted, as a stop does, and once it has stopped it
//! fails with a text that says which. A stopped turn ends `Request aborted`. The
//! reply goes into the chat's live turn ([`crate::turn_writes`]) as it comes; a
//! stopped turn fails its open tool calls.
//!
//! A client belongs to a chat, to one turn, or is shared; a shared one stops its
//! process whenever no turn runs. Nothing is resent, and all of them stop with this
//! process.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use coc_native_core::agent_turn::{TimerKind, TurnTimers, TurnTimersConfig};
use coc_native_core::codex::client::{CodexClient, ThreadOptions, TurnId, TurnOutput, CLOSED};
use coc_native_core::codex::exec_turn::{ExecAction, ExecTurn};
use coc_native_core::codex::file_diffs::FileDiffTracker;
use coc_native_core::codex::CodexAppServerSpawnOptions;
use coc_native_core::transcripts::json::Json;
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::chat_database::ChatDatabase;
use crate::internal::{ChannelError, ErrorCode};
use crate::turn_writes::Reply;

/// How often a running turn's stream gets a `ping` line, so a reader that went away
/// is noticed on a quiet turn.
pub const HEARTBEAT: Duration = Duration::from_secs(10);
/// Lines buffered per turn before the turn waits for its reader.
const LINE_QUEUE: usize = 1024;

/// How long `models` may run.
pub const MODELS_TIMEOUT: Duration = Duration::from_secs(30);

/// A running turn: its client, its handle there, where an answered approval
/// is told (activity for the turn's idle window), and whether it was stopped.
#[derive(Clone)]
pub(crate) struct TurnHandle {
    client: Arc<CodexClient>,
    turn: TurnId,
    answered: mpsc::UnboundedSender<()>,
    stopped: Arc<AtomicBool>,
}

impl TurnHandle {
    /// Stop the turn (`turn/interrupt`); it ends `Request aborted`, and a
    /// written reply fails its open tool calls.
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.client.cancel(self.turn);
    }

    /// Answer an [`Out::Approval`].
    pub(crate) fn answer(&self, approval: u64, allow: bool) {
        self.client.answer_approval(self.turn, approval, allow);
        let _ = self.answered.send(());
    }
}

/// The running turns, by run id.
type Runs = Arc<Mutex<HashMap<String, TurnHandle>>>;

/// The Codex clients and running turns this process holds.
#[derive(Clone, Default)]
pub struct CodexTurns {
    clients: Arc<Mutex<HashMap<String, Arc<CodexClient>>>>,
    runs: Runs,
    /// The chat database, when this process owns it: turns run with
    /// `writesTurn` are written there.
    chats: Option<ChatDatabase>,
}

fn invalid(message: impl Into<String>) -> ChannelError {
    ChannelError::new(ErrorCode::InvalidArgument, message)
}

fn text_field<'a>(body: &'a Value, key: &str) -> Result<&'a str, ChannelError> {
    body[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid(format!("`{key}` is required")))
}

fn optional_text(body: &Value, key: &str) -> Option<String> {
    body[key].as_str().map(str::to_owned)
}

fn spawn_options(body: &Value) -> Result<CodexAppServerSpawnOptions, ChannelError> {
    let spawn = &body["spawn"];
    let command = text_field(spawn, "command")?.to_owned();
    let prefix_args = match &spawn["prefixArgs"] {
        Value::Null => Vec::new(),
        Value::Array(args) => args
            .iter()
            .map(|arg| arg.as_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| invalid("`spawn.prefixArgs` must be strings"))?,
        _ => return Err(invalid("`spawn.prefixArgs` must be strings")),
    };
    let env = match &spawn["env"] {
        Value::Null => None,
        Value::Object(env) => Some(
            env.iter()
                .map(|(key, value)| value.as_str().map(|value| (key.clone(), value.to_owned())))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| invalid("`spawn.env` values must be strings"))?,
        ),
        _ => return Err(invalid("`spawn.env` must be an object")),
    };
    Ok(CodexAppServerSpawnOptions { command, prefix_args, env })
}

fn thread_options(options: &Value) -> ThreadOptions {
    ThreadOptions {
        model: optional_text(options, "model"),
        working_directory: optional_text(options, "workingDirectory"),
        sandbox_mode: optional_text(options, "sandboxMode"),
        approval_policy: optional_text(options, "approvalPolicy"),
        reasoning_effort: optional_text(options, "modelReasoningEffort"),
        base_instructions: optional_text(options, "baseInstructions"),
        ephemeral: options["ephemeral"].as_bool().unwrap_or(false),
    }
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

/// What a running turn produces, in order: the lines of `run`. `Done` or
/// `Error` comes last, once.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Out {
    /// An app-server event came, as exec JSON text; this many tools run. The
    /// `run` line has only the count.
    Event {
        active_tools: usize,
        event: String,
    },
    SessionId(String),
    Inventory,
    /// Reply text (already in the written reply, if there is one).
    Chunk(String),
    /// A tool event as JSON text (already in the written reply).
    Tool(String),
    /// Codex asks to run a command: `{"approvalId","command","cwd"}` as JSON
    /// text. Answer with [`TurnHandle::answer`].
    Approval(String),
    /// The approval of this id was answered elsewhere: in Codex's own terminal.
    Answered(u64),
    /// Nothing happened for a while.
    Ping,
    Done {
        response: String,
        token_usage: Option<String>,
        tool_calls: String,
    },
    /// The turn failed; `timeout` names the timer that ran out, if one did.
    Error {
        message: String,
        timeout: Option<&'static str>,
    },
}

impl Out {
    fn error(message: impl Into<String>) -> Self {
        Self::Error { message: message.into(), timeout: None }
    }

    /// The line of `run`.
    fn line(self) -> Value {
        match self {
            Self::Event { active_tools, .. } => {
                json!({ "kind": "event", "activeTools": active_tools })
            }
            Self::SessionId(id) => json!({ "kind": "sessionId", "text": id }),
            Self::Inventory => json!({ "kind": "inventory" }),
            Self::Chunk(text) => json!({ "kind": "chunk", "text": text }),
            Self::Tool(text) => json!({ "kind": "tool", "text": text }),
            Self::Approval(request) => json!({ "kind": "approval", "request": request }),
            // Only a shared client tells it, and `run` has none.
            Self::Answered(_) | Self::Ping => json!({ "kind": "ping" }),
            Self::Done { response, token_usage, tool_calls } => json!({
                "kind": "done", "response": response, "tokenUsage": token_usage,
                "toolCalls": tool_calls,
            }),
            Self::Error { message, timeout: None } => {
                json!({ "kind": "error", "message": message })
            }
            Self::Error { message, timeout: Some(kind) } => {
                json!({ "kind": "error", "message": message, "timeout": kind })
            }
        }
    }
}

/// A turn to run on a client.
pub(crate) struct TurnStart {
    /// How the client starts its process, if it has none.
    pub spawn: CodexAppServerSpawnOptions,
    /// `None` starts a thread.
    pub thread_id: Option<String>,
    pub options: ThreadOptions,
    /// The SDK-style input as JSON text.
    pub input: String,
    /// The turn of the thread to take over, which Codex's own terminal started
    /// with its message; the input is not sent then.
    pub adopts: Option<String>,
    /// The model's known context window, for the usage's meter.
    pub context_window: Option<f64>,
    pub timers: TurnTimersConfig,
    /// The folder whose repository the file diffs are read from.
    pub diff_directory: Option<String>,
    /// Where the reply is written, if it is.
    pub reply: Option<Reply>,
}

/// Start `start` on `client`: its handle, and its outputs, which end after
/// [`Out::Done`] or [`Out::Error`]. The turn is stopped when `outputs` is
/// dropped. A written reply settles before `outputs` ends.
pub(crate) async fn start_turn(
    client: &Arc<CodexClient>,
    start: TurnStart,
) -> Result<(TurnHandle, mpsc::Receiver<Out>), String> {
    let TurnStart {
        spawn,
        thread_id,
        options,
        input,
        adopts,
        context_window,
        timers,
        diff_directory,
        reply,
    } = start;
    // The files dirty before the turn.
    let mut diffs = FileDiffTracker::new(diff_directory.clone());
    if diff_directory.is_some() {
        diffs = tokio::task::spawn_blocking(move || {
            diffs.start();
            diffs
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    let (batches_tx, batches) = mpsc::unbounded_channel();
    let sink = Box::new(move |batch: Vec<TurnOutput>| {
        let _ = batches_tx.send(batch);
    });
    let turn = match adopts {
        Some(turn) => client.adopt_turn(thread_id.unwrap_or_default(), turn, options, sink),
        None => client.run_turn(spawn, thread_id, options, input, sink),
    };
    let (answered_tx, answered) = mpsc::unbounded_channel();
    let handle = TurnHandle {
        client: Arc::clone(client),
        turn,
        answered: answered_tx,
        stopped: Arc::new(AtomicBool::new(false)),
    };
    let (out, outputs) = mpsc::channel(LINE_QUEUE);
    let stopped = Arc::clone(&handle.stopped);
    let client = Arc::clone(client);
    tokio::spawn(async move {
        let mut run = Run {
            client,
            turn,
            out,
            exec: ExecTurn::new(context_window),
            diffs,
            timers: Timers::start(timers),
            pending_approvals: 0,
            answered,
            reply,
        };
        run.drive(batches).await;
        if let Some(reply) = &run.reply {
            // coc's `settleStoppedTools`: a stopped turn leaves no call running.
            if stopped.load(Ordering::SeqCst) {
                reply.settle_stopped();
            }
        }
    });
    Ok((handle, outputs))
}

impl CodexTurns {
    /// The client `body` names, made on first use.
    fn client(&self, body: &Value) -> Result<Arc<CodexClient>, ChannelError> {
        let id = text_field(body, "client")?;
        let idle_close = body["idleClose"].as_bool().unwrap_or(false);
        let mut clients = self.clients.lock().unwrap_or_else(|e| e.into_inner());
        Ok(Arc::clone(
            clients.entry(id.to_owned()).or_insert_with(|| Arc::new(CodexClient::new(idle_close))),
        ))
    }

    fn running(&self, run: &str) -> Option<TurnHandle> {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).get(run).cloned()
    }

    /// Stop the turn of [`Self::run`] `run`, if it still runs; its lines end
    /// once it has.
    pub(crate) fn stop(&self, run: &str) {
        if let Some(running) = self.running(run) {
            running.stop();
        }
    }

    pub(crate) async fn run(&self, body: Value) -> Result<mpsc::Receiver<Value>, ChannelError> {
        let run_id = text_field(&body, "run")?.to_owned();
        let spawn = spawn_options(&body)?;
        let input = text_field(&body, "inputJson")?.to_owned();
        let thread_id = optional_text(&body, "threadId").filter(|id| !id.is_empty());
        let options = thread_options(&body["options"]);
        let context_window = body["contextWindow"].as_f64();
        let timers = TurnTimersConfig {
            timeout_ms: optional_ms(&body, "timeoutMs")?,
            idle_ms: optional_ms(&body, "idleTimeoutMs")?,
            grace_ms: 0.0,
        };
        let diff_directory = optional_text(&body, "diffDirectory").filter(|dir| !dir.is_empty());
        let thread_config = match body.get("threadConfig") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(config)) => Some(Some(config.clone())),
            Some(_) => return Err(invalid("`threadConfig` must be JSON text or null")),
        };
        let skill_roots = match body.get("skillRoots") {
            None => None,
            Some(Value::Array(roots)) => Some(
                roots
                    .iter()
                    .map(|root| root.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(|| invalid("`skillRoots` must be strings"))?,
            ),
            Some(_) => return Err(invalid("`skillRoots` must be strings")),
        };
        if self.running(&run_id).is_some() {
            return Err(invalid(format!("turn `{run_id}` is already running")));
        }
        let reply = Reply::asked(&body, self.chats.as_ref())?;
        let client = self.client(&body)?;
        if let Some(config) = thread_config {
            client.set_thread_config(config);
        }
        if let Some(roots) = skill_roots {
            client.set_skill_roots(roots);
        }
        let start = TurnStart {
            spawn,
            thread_id,
            options,
            input,
            adopts: None,
            context_window,
            timers,
            diff_directory,
            reply,
        };
        let (running, mut outputs) = start_turn(&client, start)
            .await
            .map_err(|error| ChannelError::new(ErrorCode::Internal, error))?;
        let runs = Arc::clone(&self.runs);
        runs.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), running.clone());

        let (lines, answer) = mpsc::channel(LINE_QUEUE);
        tokio::spawn(async move {
            // Once the reader is gone the turn is interrupted, and runs to its end
            // unread.
            let mut gone = false;
            loop {
                tokio::select! {
                    out = outputs.recv() => {
                        let Some(out) = out else { break };
                        if !gone && lines.send(out.line()).await.is_err() {
                            gone = true;
                            running.client.cancel(running.turn);
                        }
                    }
                    () = lines.closed(), if !gone => {
                        gone = true;
                        running.client.cancel(running.turn);
                    }
                }
            }
            runs.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
        });
        Ok(answer)
    }
}

async fn sleep_until(at: Option<tokio::time::Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// One running turn and where its lines go.
struct Run {
    client: Arc<CodexClient>,
    turn: TurnId,
    out: mpsc::Sender<Out>,
    exec: ExecTurn,
    diffs: FileDiffTracker,
    reply: Option<Reply>,
    timers: Timers,
    /// `approval` lines sent and not answered yet.
    pending_approvals: usize,
    answered: mpsc::UnboundedReceiver<()>,
}

/// A turn's idle window and wall-clock cap, on a clock that starts with it.
struct Timers {
    state: TurnTimers,
    started: tokio::time::Instant,
}

impl Timers {
    fn start(config: TurnTimersConfig) -> Self {
        let mut state = TurnTimers::new(config);
        state.start(0.0);
        Self { state, started: tokio::time::Instant::now() }
    }

    fn now(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0
    }

    /// When the next timer is due, if one is armed.
    fn next(&self) -> Option<tokio::time::Instant> {
        let at = self.state.next_deadline()?;
        Some(self.started + Duration::from_secs_f64(at.max(0.0) / 1000.0))
    }

    fn activity(&mut self) {
        let now = self.now();
        self.state.activity(now);
    }

    /// The timeout that ran out, if one did: its kind and message.
    fn fired(&mut self, blocked: bool) -> Option<(&'static str, String)> {
        let now = self.now();
        for kind in self.state.take_due(now) {
            match kind {
                TimerKind::Timeout => {
                    let ms = self.state.timeout_ms().unwrap_or(0.0);
                    return Some((
                        "wallClock",
                        format!("Request timed out after {}ms", js_number(ms)),
                    ));
                }
                TimerKind::Idle if self.state.idle_fired(now, blocked) => {
                    let ms = self.state.idle_ms().unwrap_or(0.0);
                    return Some((
                        "idle",
                        format!(
                            "Request idle-timed out after {}ms with no activity",
                            js_number(ms)
                        ),
                    ));
                }
                _ => {}
            }
        }
        None
    }
}

/// A millisecond count as JavaScript prints a number.
fn js_number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e21 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

/// An optional millisecond field: absent or `null` is 0 (off).
fn optional_ms(body: &Value, key: &str) -> Result<f64, ChannelError> {
    match &body[key] {
        Value::Null => Ok(0.0),
        Value::Number(n) => Ok(n.as_f64().unwrap_or(0.0)),
        _ => Err(invalid(format!("`{key}` must be a number"))),
    }
}

/// Runs `command` with `args`: stdout on a clean exit, else the error's message.
pub(crate) async fn exec_file(
    spawn: &CodexAppServerSpawnOptions,
    args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    let argv: Vec<String> =
        spawn.prefix_args.iter().cloned().chain(args.iter().map(|arg| (*arg).to_owned())).collect();
    let mut command = tokio::process::Command::new(&spawn.command);
    command
        .args(&argv)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(env) = &spawn.env {
        command.env_clear().envs(env.iter().map(|(key, value)| (key, value)));
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let child = command.spawn().map_err(|error| {
        coc_native_core::child_process::spawn_error_message(&spawn.command, &error)
    })?;
    let line = std::iter::once(spawn.command.as_str())
        .chain(argv.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    // A run past the timeout is killed (dropping the child) and fails, with what it
    // wrote to stderr so far unknown: none.
    let Ok(output) = tokio::time::timeout(timeout, child.wait_with_output()).await else {
        return Err(format!("Command failed: {line}\n"));
    };
    let output = output.map_err(|error| error.to_string())?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(format!("Command failed: {line}\n{stderr}"))
    }
}

/// Why a turn's stream stopped early.
enum Stop {
    /// The reader is gone: the turn was cancelled.
    Gone,
    /// The turn failed with this message (a Codex `turn.failed` or `error`).
    Failed(String),
}

impl Run {
    async fn drive(&mut self, mut batches: mpsc::UnboundedReceiver<Vec<TurnOutput>>) {
        let mut heartbeat =
            tokio::time::interval_at(tokio::time::Instant::now() + HEARTBEAT, HEARTBEAT);
        loop {
            let next = self.timers.next();
            tokio::select! {
                () = sleep_until(next), if next.is_some() => {
                    let blocked = self.exec.active_tool_count() > 0 || self.pending_approvals > 0;
                    if let Some((kind, message)) = self.timers.fired(blocked) {
                        self.client.cancel(self.turn);
                        self.ended(&mut batches, &mut heartbeat).await;
                        let _ = self.send(Out::Error { message, timeout: Some(kind) }).await;
                        return;
                    }
                }
                Some(()) = self.answered.recv() => {
                    self.pending_approvals = self.pending_approvals.saturating_sub(1);
                    self.timers.activity();
                }
                batch = batches.recv() => {
                    let Some(batch) = batch else {
                        let _ = self.send(Out::error(CLOSED)).await;
                        return;
                    };
                    for output in batch {
                        match self.output(output).await {
                            Ok(true) => {}
                            Ok(false) => return,
                            Err(Stop::Gone) => {
                                self.client.cancel(self.turn);
                                return;
                            }
                            Err(Stop::Failed(message)) => {
                                // The turn can't go on.
                                self.client.cancel(self.turn);
                                let _ = self.send(Out::error(message)).await;
                                return;
                            }
                        }
                    }
                }
                _ = self.out.closed() => {
                    self.client.cancel(self.turn);
                    return;
                }
                _ = heartbeat.tick() => {
                    if self.send(Out::Ping).await.is_err() {
                        self.client.cancel(self.turn);
                        return;
                    }
                }
            }
        }
    }

    /// Wait for a cancelled turn to end, leaving out what it still says. A next
    /// turn that starts before that would share its process, and on the same
    /// thread Codex would add its message to the cancelled turn.
    async fn ended(
        &self,
        batches: &mut mpsc::UnboundedReceiver<Vec<TurnOutput>>,
        heartbeat: &mut tokio::time::Interval,
    ) {
        loop {
            tokio::select! {
                batch = batches.recv() => if batch.is_none() { return },
                _ = heartbeat.tick() => if self.send(Out::Ping).await.is_err() { return },
            }
        }
    }

    /// Reply text into the chat's live turn, its row stored when due.
    async fn write_chunk(&self, text: &str) {
        if let Some(reply) = &self.reply {
            reply.chunk(text).await;
        }
    }

    async fn send(&self, line: Out) -> Result<(), Stop> {
        self.out.send(line).await.map_err(|_| Stop::Gone)
    }

    /// One output of the client; `Ok(false)` once the turn ended.
    async fn output(&mut self, output: TurnOutput) -> Result<bool, Stop> {
        match output {
            TurnOutput::Event(text) => {
                // Every app-server event is activity, whatever its type.
                self.timers.activity();
                let event = Json::parse(&text).unwrap_or(Json::Null);
                let actions = self.exec.push(&event, now_ms());
                let active = self.exec.active_tool_count();
                self.send(Out::Event { active_tools: active, event: text }).await?;
                self.apply(actions).await?;
                Ok(true)
            }
            TurnOutput::Approval(request) => {
                self.pending_approvals += 1;
                self.send(Out::Approval(request)).await?;
                Ok(true)
            }
            TurnOutput::Answered(approval) => {
                self.pending_approvals = self.pending_approvals.saturating_sub(1);
                self.timers.activity();
                self.send(Out::Answered(approval)).await?;
                Ok(true)
            }
            TurnOutput::Done => {
                let actions = self.exec.finish();
                self.apply(actions).await?;
                // An empty chunk ends a reply.
                self.write_chunk("").await;
                self.send(Out::Done {
                    response: self.exec.response(),
                    token_usage: self.exec.token_usage(),
                    tool_calls: self.exec.tool_calls(),
                })
                .await?;
                Ok(false)
            }
            TurnOutput::Error(message) => {
                self.send(Out::error(message)).await?;
                Ok(false)
            }
        }
    }

    /// Send the exec actions in order, adding file diffs where one asks.
    async fn apply(&mut self, actions: Vec<ExecAction>) -> Result<(), Stop> {
        let mut queue: VecDeque<ExecAction> = actions.into();
        while let Some(action) = queue.pop_front() {
            let line = match action {
                ExecAction::SessionId(id) => Out::SessionId(id),
                ExecAction::Inventory => Out::Inventory,
                ExecAction::Chunk(text) => {
                    self.write_chunk(&text).await;
                    Out::Chunk(text)
                }
                ExecAction::Tool(text) => {
                    if let Some(reply) = &self.reply {
                        reply.tool(&text).await;
                    }
                    Out::Tool(text)
                }
                ExecAction::Fail(message) => return Err(Stop::Failed(message)),
                ExecAction::Enrich(changes) => {
                    let parameters = self.enrich(&changes).await;
                    let more = self.exec.enriched(parameters, now_ms());
                    for (index, action) in more.into_iter().enumerate() {
                        queue.insert(index, action);
                    }
                    continue;
                }
            };
            self.send(line).await?;
        }
        Ok(())
    }

    /// `{changes, diff?}` for a finished file change.
    async fn enrich(&mut self, changes: &str) -> Json {
        let changes = Json::parse(changes).unwrap_or(Json::Arr(Vec::new()));
        let paths: Vec<String> = changes
            .as_array()
            .unwrap_or_default()
            .iter()
            .filter_map(|change| change.get("path").and_then(Json::as_str).map(str::to_owned))
            .collect();
        let mut tracker = std::mem::take(&mut self.diffs);
        let (tracker, diff) = tokio::task::spawn_blocking(move || {
            let diff = tracker.diff(&paths);
            (tracker, diff)
        })
        .await
        .unwrap_or_else(|_| (FileDiffTracker::default(), None));
        self.diffs = tracker;
        let mut fields = vec![("changes".to_owned(), changes)];
        if let Some(diff) = diff {
            fields.push(("diff".to_owned(), Json::Str(diff)));
        }
        Json::Obj(fields)
    }
}
