//! Freehand (Microsoft Research's minimal agent harness), which speaks the
//! Agent Client Protocol: as a [`Provider`] of the chat turns the queue runs
//! here, its models, and one question outside any chat.
//!
//! `freehand acp` serves ACP v1 on stdio. Model and reasoning effort are flags
//! of the program, so they go before the subcommand; `freehand models` lists
//! the models, one `slug` or `slug  (name)` per line.
//!
//! - Every turn starts an agent of its own ([`AcpTurn`]) and ends it. The
//!   conversation is in the agent's session store, which the next turn loads.
//! - ACP has no message into a running turn, no rewind, no compaction and no
//!   fork: a message waits for the next turn.
//! - Freehand sends no usage, so that and its own compactions are read from its
//!   session journal every [`USAGE_POLL`] and once more at the end.
//! - Shell commands it asks permission for go through the guard. The rest is
//!   allowed in a chat, and refused for a question outside one.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use coc_native_core::acp::freehand::{
    journal_path, journal_size, parse_compactions, parse_usage, read_since,
};
use coc_native_core::acp::session::{Attachment, PermissionVerdict, ToolBridge};
use coc_native_core::acp::turn::TurnEvent;
use coc_native_core::acp::{AcpSpawnOptions, AcpTurn, TurnError, TurnOutput, TurnSpec};
use coc_native_core::agent_rules::{self, models::context_window};
use coc_native_core::agent_turn::text_blocks::separate_text_block;
use coc_native_core::agent_turn::timers::{TimerKind, TurnTimers, TurnTimersConfig};
use coc_native_core::child_process::{find_program, inherited_env, probe_stdout};
use coc_native_core::codex::client::ABORTED;
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::ralph::json::Js;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use crate::agent_git;
use crate::chat_database::ChatDatabase;
use crate::chat_turns::{CocTools, Event, Links, Prepared, Provider, Reply};
use crate::codex_provider::USAGE_POLL;
use crate::one_shot::{Question, Reply as Answer};
use crate::turn_guard::Guard;
use crate::turn_writes;
use crate::wsl_agent::{tool_bridge, StdioServer};

/// Names the program, for one that is not on PATH.
pub const PATH_VAR: &str = "COC_FREEHAND_PATH";
/// Its data folder, `~/.freehand` unless set.
const HOME_VAR: &str = "FREEHAND_HOME";
const NOT_FOUND: &str = "Freehand is not installed. Install it (macOS, Linux or WSL) with `uv tool install freehand-ai` or `pip install freehand-ai`, run `freehand login`, then restart CoC.";
const MODELS_TIMEOUT: Duration = Duration::from_secs(20);

/// The program, or how to install it.
pub fn find() -> Result<String, String> {
    match std::env::var(PATH_VAR) {
        Ok(program) if !program.is_empty() => Ok(program),
        _ => find_program(&["freehand"], &[]).ok_or_else(|| NOT_FOUND.to_owned()),
    }
}

/// The models it offers, as the pickers list them.
pub fn models() -> Result<Vec<Js>, String> {
    let program = find()?;
    let folder = std::env::temp_dir().to_string_lossy().into_owned();
    let listed = probe_stdout(
        &program,
        &["models".to_owned()],
        &folder,
        Some(&inherited_env()),
        MODELS_TIMEOUT,
    );
    Ok(parse_models(&listed.ok_or("`freehand models` did not list its models")?))
}

fn parse_models(listed: &str) -> Vec<Js> {
    let model = |line: &str| {
        let (id, rest) = match line.split_once(char::is_whitespace) {
            Some((id, rest)) => (id, rest.trim_start()),
            None => (line, ""),
        };
        let name = match rest {
            "" => id,
            _ => rest.strip_prefix('(')?.strip_suffix(')').filter(|name| !name.is_empty())?,
        };
        Some(Js::obj(vec![("id", Js::str(id)), ("name", Js::str(name))]))
    };
    listed.lines().map(str::trim).filter(|line| !line.is_empty()).filter_map(model).collect()
}

/// The program's arguments for a turn.
fn arguments(model: Option<&str>, effort: Option<&str>) -> Vec<String> {
    let flag = |flag: &str, value: Option<&str>| {
        let value = value.filter(|value| !value.is_empty());
        value.into_iter().flat_map(|value| [flag.to_owned(), value.to_owned()]).collect::<Vec<_>>()
    };
    [flag("--model", model), flag("--effort", effort), vec!["acp".to_owned()]].concat()
}

/// Runs prepared chat turns on Freehand.
#[derive(Clone)]
pub struct FreehandProvider {
    chats: ChatDatabase,
    /// Started instead of the installed program, with these arguments first (tests).
    program: Option<(String, Vec<String>)>,
}

/// What a turn runs on.
struct Request {
    program: Option<(String, Vec<String>)>,
    model: Option<String>,
    effort: Option<String>,
    folder: String,
    environment: Vec<(String, String)>,
    session: Option<String>,
    strict_resume: bool,
    system: String,
    mcp_servers: Vec<(String, String)>,
    tools: Option<CocTools>,
    prompt: String,
    attachments: Vec<Attachment>,
    timers: TurnTimersConfig,
}

impl Request {
    fn spec(&self) -> Result<TurnSpec, String> {
        let mut env: HashMap<String, String> = inherited_env().into_iter().collect();
        env.extend(self.environment.iter().cloned());
        let (command, first) = match &self.program {
            Some(program) => program.clone(),
            None => (find()?, Vec::new()),
        };
        Ok(TurnSpec {
            spawn: AcpSpawnOptions {
                command,
                args: [first, arguments(self.model.as_deref(), self.effort.as_deref())].concat(),
                cwd: Some(self.folder.clone()),
                env: Some(env.into_iter().collect()),
            },
            cwd: self.folder.clone(),
            session_id: self.session.clone(),
            strict_resume: self.strict_resume,
            system_text: self.system.trim().to_owned(),
            mcp_servers: self.mcp_servers.clone(),
            bridge: self.tools.as_ref().map(bridge).transpose()?,
        })
    }

    /// Freehand's data folder as the agent sees it.
    fn home(&self) -> PathBuf {
        let own = self.environment.iter().find(|(name, _)| name == HOME_VAR);
        let set = own.map(|(_, value)| value.clone()).or_else(|| std::env::var(HOME_VAR).ok());
        match set.filter(|home| !home.is_empty()) {
            Some(home) => home.into(),
            None => Path::new(&coc_base::paths::home_dir().unwrap_or_default()).join(".freehand"),
        }
    }
}

/// CoC's tools over HTTP, or through this program when the agent can't.
fn bridge(tools: &CocTools) -> Result<ToolBridge, String> {
    let StdioServer { command, args, env } = tool_bridge(&tools.url, &tools.token)?;
    Ok(ToolBridge {
        http_url: tools.url.clone(),
        http_headers: vec![("Authorization".to_owned(), format!("Bearer {}", tools.token))],
        command,
        args,
        env,
    })
}

/// Who hears of the turn and answers for it.
struct Listeners {
    events: Option<mpsc::UnboundedSender<Event>>,
    /// Allows a shell command; without one every permission is refused.
    guard: Option<Guard>,
    reply: Option<turn_writes::Reply>,
}

impl Listeners {
    fn event(&self, event: Event) {
        if let Some(events) = &self.events {
            let _ = events.send(event);
        }
    }
}

/// The part of Freehand's journal that this turn writes.
struct Journal {
    file: PathBuf,
    start: u64,
    window: Option<f64>,
}

fn stored(value: &Js) -> Value {
    value.stringify().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

impl Journal {
    fn open(request: &Request, session: &str) -> Option<Self> {
        let file = journal_path(&request.home(), session)?;
        let window = match context_window(&Js::opt_str(request.model.as_deref())) {
            Js::Num(size) => Some(size),
            _ => None,
        };
        Some(Self { start: journal_size(&file), file, window })
    }

    /// Node's `TokenUsage`, and its `CompactionEvent`s, so far.
    fn read(&self) -> (Option<Value>, Vec<Value>) {
        let Some(text) = read_since(&self.file, self.start) else { return (None, Vec::new()) };
        let number = |value: Option<f64>| value.map_or(Js::Undef, Js::Num);
        let rule = |name: &str, args: Js| agent_rules::run(name, &args).ok().map(|js| stored(&js));
        let usage = parse_usage(&text, self.window).and_then(|usage| {
            let journal = Js::obj(vec![
                ("inputTokens", Js::Num(usage.input_tokens)),
                ("outputTokens", Js::Num(usage.output_tokens)),
                ("cacheReadTokens", Js::Num(usage.cache_read_tokens)),
                ("cacheWriteTokens", Js::Num(usage.cache_write_tokens)),
                ("totalTokens", Js::Num(usage.total_tokens)),
                ("turnCount", Js::Num(usage.turn_count)),
                ("tokenLimit", number(usage.token_limit)),
                ("currentTokens", number(usage.current_tokens)),
                ("costUsd", number(usage.cost_usd)),
            ]);
            rule("acp.freehandUsage", Js::obj(vec![("journal", journal)]))
        });
        let compactions = parse_compactions(&text).into_iter().filter_map(|record| {
            rule(
                "acp.freehandCompaction",
                Js::obj(vec![
                    ("offset", Js::Num(record.offset as f64)),
                    ("completed", Js::Bool(record.completed)),
                    ("trigger", Js::str(record.trigger)),
                    ("tokensBefore", number(record.tokens_before)),
                    ("tokensAfter", number(record.tokens_after)),
                    ("error", Js::opt_str(record.error.as_deref())),
                ]),
            )
        });
        (usage, compactions.collect())
    }
}

/// What a turn came to.
#[derive(Default)]
struct End {
    error: Option<String>,
    text: String,
    session: Option<String>,
    usage: Option<Value>,
}

/// A turn that runs.
struct Running<'a> {
    agent: &'a AcpTurn,
    request: &'a Request,
    listeners: &'a Listeners,
    timers: TurnTimers,
    began: Instant,
    journal: Option<Journal>,
    told: HashSet<String>,
    end: End,
    last_chunk: Option<String>,
    /// The tool calls that run, and the questions that wait: the agent is then
    /// blocked, not idle.
    tools: HashSet<String>,
    asking: usize,
    /// The input a call got after its start, as JSON.
    inputs: HashMap<String, String>,
}

impl Running<'_> {
    fn now(&self) -> f64 {
        self.began.elapsed().as_secs_f64() * 1000.0
    }

    async fn follow(
        mut self,
        mut outputs: mpsc::UnboundedReceiver<Vec<TurnOutput>>,
        stop: &CancellationToken,
    ) -> End {
        let (mut stopped, mut late) = (false, None);
        let mut asked = JoinSet::new();
        let mut usage =
            tokio::time::interval_at(tokio::time::Instant::now() + USAGE_POLL, USAGE_POLL);
        loop {
            let due = self.timers.next_deadline().map(|at| (at - self.now()).max(0.0));
            let due = async {
                match due {
                    Some(ms) => tokio::time::sleep(Duration::from_secs_f64(ms / 1000.0)).await,
                    None => std::future::pending().await,
                }
            };
            let batch = tokio::select! {
                biased;
                () = stop.cancelled(), if !stopped => {
                    stopped = true;
                    self.agent.cancel();
                    continue;
                }
                batch = outputs.recv() => batch,
                Some(done) = asked.join_next() => {
                    self.asking -= 1;
                    if let Ok((ask, approved)) = done {
                        let verdict = PermissionVerdict { approved, lasting: false };
                        self.agent.answer(ask, (!stopped).then_some(verdict));
                    }
                    continue;
                }
                _ = usage.tick(), if self.journal.is_some() => {
                    if let Some(usage) = self.read_journal().await {
                        self.listeners.event(Event::Usage(usage));
                    }
                    continue;
                }
                () = due => {
                    let now = self.now();
                    for timer in self.timers.take_due(now) {
                        let blocked = !self.tools.is_empty() || self.asking > 0;
                        let limit = &self.request.timers;
                        let why = match timer {
                            TimerKind::Timeout => {
                                format!("Request timed out after {}ms", limit.timeout_ms)
                            }
                            TimerKind::Idle if self.timers.idle_fired(now, blocked) => format!(
                                "Request idle-timed out after {}ms with no activity",
                                limit.idle_ms
                            ),
                            _ => continue,
                        };
                        late.get_or_insert(why);
                        self.agent.dispose();
                    }
                    continue;
                }
            };
            let Some(batch) = batch else {
                self.end.error = late.or(Some("Freehand ended without an outcome".to_owned()));
                return self.end;
            };
            for output in batch {
                match output {
                    TurnOutput::Permission { ask, request, .. } => {
                        self.asking += 1;
                        let guard = self.listeners.guard.clone();
                        asked.spawn(async move { (ask, permitted(guard, &request).await) });
                    }
                    TurnOutput::Ended { stop_reason } => {
                        if let Some(usage) = self.read_journal().await {
                            let known = self.end.usage.get_or_insert_with(|| json!({}));
                            if let (Value::Object(known), Value::Object(usage)) = (known, usage) {
                                known.extend(usage);
                            }
                        }
                        let stopped = stopped || stop_reason.as_deref() == Some("cancelled");
                        self.end.error = late.or(stopped.then(|| ABORTED.to_owned()));
                        return self.end;
                    }
                    TurnOutput::Error(error) => {
                        let why = match error {
                            _ if stopped => ABORTED.to_owned(),
                            TurnError::NoLoadSession => {
                                self.end.session = self.request.session.clone();
                                "Freehand cannot resume sessions (no loadSession capability)".into()
                            }
                            TurnError::Failed(message) => format!("Freehand error: {message}"),
                        };
                        self.end.error = late.or(Some(why));
                        return self.end;
                    }
                    output => self.output(output).await,
                }
            }
        }
    }

    async fn output(&mut self, output: TurnOutput) {
        match output {
            TurnOutput::SkippedServer(server) => eprintln!(
                "[coc-server] Freehand can't use the MCP server {} ({})",
                server.name, server.transport
            ),
            TurnOutput::LoadFailed(message) => {
                eprintln!("[coc-server] Freehand starts a new session: {message}");
            }
            TurnOutput::Opened { session_id } => {
                self.listeners.event(Event::Session(session_id.clone()));
                let args = Js::obj(vec![
                    ("provider", Js::str("freehand")),
                    ("capturedAt", Js::str(iso_from_millis(now_millis()))),
                ]);
                if let Ok(inventory) = agent_rules::run("inventory.unavailable", &args) {
                    self.listeners.event(Event::Tools(stored(&inventory)));
                }
                self.journal = Journal::open(self.request, &session_id);
                self.end.session = Some(session_id);
                let now = self.now();
                self.timers.start(now);
                self.agent.prompt(self.request.prompt.clone(), self.request.attachments.clone());
            }
            TurnOutput::Activity => {
                let now = self.now();
                self.timers.activity(now);
            }
            TurnOutput::Event(event) => self.event(event).await,
            TurnOutput::Permission { .. } | TurnOutput::Ended { .. } | TurnOutput::Error(_) => {}
        }
    }

    async fn event(&mut self, event: TurnEvent) {
        let parsed = |text: Option<String>| {
            text.and_then(|text| serde_json::from_str::<Value>(&text).ok()).unwrap_or(json!({}))
        };
        let told = match event {
            TurnEvent::Text { text, new_block } => {
                let chunk = match new_block {
                    true => separate_text_block(self.last_chunk.as_deref(), &text),
                    false => text,
                };
                self.end.text.push_str(&chunk);
                if let Some(reply) = &self.listeners.reply {
                    reply.chunk(&chunk).await;
                }
                self.last_chunk = Some(chunk);
                return;
            }
            TurnEvent::Usage { used, size, cost } => {
                let update = json!({ "used": used, "size": size, "cost": cost });
                let previous = self.end.usage.as_ref().map_or(Js::Undef, Js::from_value);
                let args =
                    Js::obj(vec![("update", Js::from_value(&update)), ("previous", previous)]);
                if let Ok(usage) = agent_rules::run("acp.usage", &args) {
                    self.end.usage = Some(stored(&usage));
                }
                return;
            }
            // The row of a call has the input it ended with.
            TurnEvent::ToolInput { id, parameters } => {
                self.inputs.insert(id, parameters);
                return;
            }
            TurnEvent::ToolStart { id, name, parameters } => {
                self.tools.insert(id.clone());
                json!({ "type": "tool-start", "toolCallId": id, "toolName": name, "parameters": parsed(parameters) })
            }
            TurnEvent::ToolProgress { id, name, message } => json!({
                "type": "tool-progress", "toolCallId": id, "toolName": name, "progressMessage": message
            }),
            TurnEvent::ToolCompleted { id, name, result } => {
                self.tools.remove(&id);
                let input = self.inputs.remove(&id);
                json!({ "type": "tool-complete", "toolCallId": id, "toolName": name, "parameters": parsed(input), "result": result })
            }
            TurnEvent::ToolFailed { id, name, error } => {
                self.tools.remove(&id);
                let input = self.inputs.remove(&id);
                json!({ "type": "tool-failed", "toolCallId": id, "toolName": name, "parameters": parsed(input), "error": error })
            }
        };
        if let Some(reply) = &self.listeners.reply {
            reply.tool(&told.to_string()).await;
        }
    }

    /// The usage in the journal; its compactions are told on the way, each once
    /// and again when it changes.
    async fn read_journal(&mut self) -> Option<Value> {
        let journal = self.journal.take()?;
        let read = tokio::task::spawn_blocking(move || {
            let read = journal.read();
            (journal, read)
        });
        let (journal, (usage, compactions)) = read.await.ok()?;
        self.journal = Some(journal);
        for compaction in compactions {
            if self.told.insert(compaction.to_string()) {
                self.listeners.event(Event::Compaction(compaction));
            }
        }
        usage
    }
}

async fn permitted(guard: Option<Guard>, request: &str) -> bool {
    let Some(guard) = guard else { return false };
    let request: Value = serde_json::from_str(request).unwrap_or_default();
    match request["kind"].as_str() {
        Some("shell") => {
            guard.check(request["fullCommandText"].as_str().unwrap_or_default()).await.is_ok()
        }
        _ => true,
    }
}

/// Start an agent for `request` and follow it to its end.
async fn run(request: Request, listeners: Listeners, stop: &CancellationToken) -> End {
    let failed = |error: String| End {
        error: Some(error),
        session: request.session.clone(),
        ..End::default()
    };
    if stop.is_cancelled() {
        return failed(ABORTED.to_owned());
    }
    let spec = match request.spec() {
        Ok(spec) => spec,
        Err(message) => return failed(message),
    };
    let (out, outputs) = mpsc::unbounded_channel();
    let agent = AcpTurn::start(spec, Box::new(move |batch| _ = out.send(batch)));
    let running = Running {
        agent: &agent,
        request: &request,
        listeners: &listeners,
        timers: TurnTimers::new(request.timers),
        began: Instant::now(),
        journal: None,
        told: HashSet::new(),
        end: End::default(),
        last_chunk: None,
        tools: HashSet::new(),
        inputs: HashMap::new(),
        asking: 0,
    };
    let end = running.follow(outputs, stop).await;
    // This waits for the agent's thread.
    let _ = tokio::task::spawn_blocking(move || drop(agent)).await;
    end
}

impl FreehandProvider {
    pub fn new(chats: ChatDatabase) -> Self {
        Self { chats, program: None }
    }
}

#[async_trait]
impl Provider for FreehandProvider {
    async fn run(&self, turn: &Prepared, mut links: Links) -> Reply {
        let settings = &turn.settings;
        let failed = |error: String| Reply {
            error: Some(error),
            session_id: settings.session_id.clone(),
            model: settings.model.clone(),
            ..Reply::default()
        };
        if !settings.read_only_directories.is_empty() {
            return failed(
                "Freehand cannot enforce read-only Project members. Switch to Copilot or Claude."
                    .into(),
            );
        }
        let reply = match turn_writes::Reply::of(&turn.ask.turn.process_id, Some(&self.chats)) {
            Ok(reply) => reply,
            Err(message) => return failed(message),
        };
        // Messages for the running turn wait for the next one.
        links.steers.close();
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        let system = turn.prompt.system_message.as_ref().map(|message| text(&message["content"]));
        let files = settings.attachments.iter();
        let request = Request {
            program: self.program.clone(),
            model: settings.model.clone(),
            effort: settings.reasoning_effort.clone(),
            folder: settings.working_directory.clone(),
            environment: [
                environment(settings.environment_variables.as_ref()),
                agent_git::env_of(&self.chats),
            ]
            .concat(),
            session: settings.session_id.clone().filter(|id| !id.is_empty()),
            strict_resume: settings.strict_resume,
            system: system.unwrap_or_default(),
            mcp_servers: settings
                .mcp_servers
                .iter()
                .flatten()
                .map(|(name, config)| (name.clone(), config.to_string()))
                .collect(),
            tools: turn.tools.clone(),
            prompt: turn.prompt.prompt.clone(),
            attachments: files
                .map(|file| Attachment { path: text(&file["path"]), kind: text(&file["type"]) })
                .collect(),
            timers: TurnTimersConfig {
                timeout_ms: settings.timeout_ms,
                idle_ms: settings.idle_timeout_ms,
                grace_ms: 0.0,
            },
        };
        let listeners = Listeners {
            events: Some(links.events.clone()),
            guard: Some(links.guard.clone()),
            reply: Some(reply),
        };
        let end = run(request, listeners, &links.cancel).await;
        Reply {
            error: end.error,
            text: end.text,
            session_id: end.session,
            model: settings.model.clone(),
            usage: end.usage,
            ..Reply::default()
        }
    }

    async fn answer(&self, question: Question, _codex_base_url: &str) -> Result<Answer, String> {
        ask(question).await
    }
}

/// The answer to a question outside any chat, in a new session that is refused
/// every permission.
pub async fn ask(question: Question) -> Result<Answer, String> {
    let stop = CancellationToken::new();
    let _stop = stop.clone().drop_guard();
    let folder = question.folder.unwrap_or_else(|| std::env::temp_dir().to_string_lossy().into());
    let request = Request {
        program: None,
        model: question.model.clone(),
        effort: question.effort,
        folder,
        environment: environment(question.environment.as_ref()),
        session: None,
        strict_resume: false,
        system: question.instructions.unwrap_or_default(),
        mcp_servers: Vec::new(),
        tools: None,
        prompt: question.prompt,
        attachments: Vec::new(),
        timers: TurnTimersConfig {
            timeout_ms: question.limit.as_millis() as f64,
            ..TurnTimersConfig::default()
        },
    };
    let listeners = Listeners { events: None, guard: None, reply: None };
    let end = run(request, listeners, &stop).await;
    match end.error {
        Some(error) => Err(error),
        None => Ok(Answer {
            text: end.text,
            session_id: end.session.unwrap_or_default(),
            model: question.model,
            usage: end.usage.as_ref().map_or(Js::Undef, Js::from_value),
        }),
    }
}

fn environment(set: Option<&serde_json::Map<String, Value>>) -> Vec<(String, String)> {
    let set = set.into_iter().flatten();
    set.filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned()))).collect()
}

#[cfg(test)]
mod tests;
