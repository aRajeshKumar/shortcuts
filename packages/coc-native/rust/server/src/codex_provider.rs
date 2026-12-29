//! Codex as a chat turn's [`Provider`]: a prepared turn on a `codex
//! app-server` of coc-server's own ([`clients`]), with the commands Codex asks
//! about screened here:
//!
//! - The thread starts, or resumes the chat's session; its options are
//!   `planCodexThread`'s (model normalized, effort, folder, no approvals and a
//!   full-access sandbox), with `untrusted` approvals while the
//!   dangerous-command guard is on, so Codex asks before a command.
//! - The input is the prompt with the system message in front, and the
//!   attached images Codex reads ([`turn_input`]).
//! - CoC's tools are the `coc_llm_tools` MCP server in the thread config, on
//!   top of the chat's own `codexThreadConfig`; the effective skills folder is
//!   offered as a skill root.
//! - A chat's process stays warm for its next turn ([`clients`], the bounded
//!   idle lifetime `COC_WARM_CLIENT_TTL_MS`); a turn
//!   with its own environment variables gets a process of its own, stopped
//!   with it.
//! - A new process must have the account that chats use, or the turn waits for the
//!   person ([`crate::provider_accounts`]). Not with a proxy, which has its own.
//! - With `codex.baseUrl` set, the process sends its requests to that proxy,
//!   and a turn fails when the proxy does not answer. A changed address gives
//!   the chat a new process.
//! - The turn runs on `codex_turns`' loop ([`start_turn`]): text and tool
//!   events go into the chat's live turn, the idle and wall-clock timers stop
//!   it, a stop interrupts it (`Request aborted`), a
//!   message steers it (`turn/steer`).
//! - CoC gives a thread's result, a project's answer or another message of its
//!   own only after the turn. So while the agent only waits in `wait_agent`
//!   (for any agents, or the ones it names), with no sub-agent of its thread
//!   running (seen in this turn's items, or from an earlier turn as
//!   `thread/loaded/list` and `thread/read` tell), a message of the server's
//!   own that waits in the chat, or comes, steers [`END_TURN`] in once per
//!   wait (`Waiting`): the wait ends, then the turn, then the message has its
//!   turn. A wait that nothing in the chat can end (no message waits either)
//!   gets [`NOTHING_TO_WAIT_FOR`] instead after `COC_CODEX_IDLE_WAIT_MS`
//!   (30 s); one hint per wait. Without Codex's word on earlier sub-agents,
//!   [`END_TURN`] still goes in and the hint does not.
//! - Every command Codex asks about is screened layer by layer
//!   ([`Guard::check_wrapped`]); without the guard all are declined.
//! - Usage and compactions come from the thread's rollout
//!   (`~/.codex/sessions`, `COC_CODEX_SESSIONS_DIR`): read every
//!   [`USAGE_POLL`] during the turn, and once more at its end.
//! - A compaction (`compactSession`) resumes the thread in a process of its
//!   own; the chat's parked one ends first. The rollout says what it freed.
//! - With `chat.agentTerminal` on, a chat's process listens on this computer, so
//!   that Codex's own terminal can work in the same session ([`terminal`]). A
//!   message written there has its turn in the chat like any other, which takes
//!   over what Codex already does; one that joined a reply is only stored. A
//!   command is approved on either side, and Esc there is a stop. A session begun
//!   there (`/new`) gets a chat of its own with the process
//!   ([`Provider::hand_over`]); the process starts with the thread config too, or
//!   such a session would be without CoC's tools.
//! - A chat of a sandbox in WSL has its process there ([`crate::wsl_agent`]),
//!   on this computer's Codex config and sessions.
//!
//! Not here yet (the turn fails with a message that says so): a Codex found only
//! as `node codex.js` (the native binary of `@openai/codex` is looked for from
//! CoC's own folder up).

pub mod clients;
mod terminal;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use coc_base::claude_proxy::codex_args;
use coc_native_core::agent_rules;
use coc_native_core::agent_rules::models::context_window;
use coc_native_core::agent_turn::TurnTimersConfig;
use coc_native_core::codex::client::{CodexClient, ThreadOptions, ABORTED, ASKING_POLICY};
use coc_native_core::codex::compaction_watch::{CompactionWatch, WatchedCompaction};
use coc_native_core::codex::items::COC_LLM_TOOLS_MCP_SERVER_NAME;
use coc_native_core::codex::options::{turn_input, APPROVAL_POLICY, SANDBOX_MODE};
use coc_native_core::codex::service::normalize_model;
use coc_native_core::codex::{rollout, rpc, CodexAppServerSpawnOptions};
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::ralph::json::Js;
use coc_native_core::skills::effective::find_effective_skills_folder;
use serde_json::{json, Map, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;

use crate::agent_git;
use crate::chat_database::ChatDatabase;
use crate::chat_delivery::has_server_message;
use crate::chat_turns::{
    CocTools, CompactError, Compaction, Event, Heard, Links, Prepared, Provider, Reply, Settings,
    Steer, TerminalApp,
};
use crate::codex_turns::{start_turn, Out, TurnHandle, TurnStart};
use crate::one_shot::{OneShots, Question, Reply as Answer};
use crate::provider_accounts::{ProviderAccounts, StartError};
use crate::proxy_check::{self, Problem};
use crate::terminal_messages::Messages;
use crate::turn_guard::Guard;
use crate::turn_writes;
use crate::wsl_agent::{host_folder, host_images, WslAgent, WslAgents};

use clients::{CodexClients, Launch, Lease, Thread};

/// How often the rollout is read during a turn.
pub const USAGE_POLL: Duration = Duration::from_millis(3000);
/// How long a call of a CoC tool may take.
const TOOL_TIMEOUT_SEC: u64 = 31_536_000;
/// What a turn that only waits is told when a message of the server's own
/// waits for it. The message itself comes after the turn, as always.
pub const END_TURN: &str =
    "A message for this chat has arrived (a thread result, a project answer \
     or another message from CoC). CoC delivers it when you end your turn. End your turn now.";
/// What a turn is told when its wait for nothing has lasted `IDLE_WAIT_MS` and
/// no sub-agent of its thread runs.
pub const NOTHING_TO_WAIT_FOR: &str =
    "Nothing in this chat can end this wait: no sub-agent of yours is running. \
     If you wait for a CoC thread, a project or a person: CoC delivers their messages \
     as a new turn when you end this one. End your turn now.";
/// The reply to a message of the terminal that Codex read in the turn before
/// its own could start.
const JOINED_EARLIER: &str = "Codex read this message while it wrote the reply above.";
/// How long a wait for nothing runs before it is told so (`COC_CODEX_IDLE_WAIT_MS`).
const IDLE_WAIT_MS: f64 = 30_000.0;
/// How long Codex may take to let go of a thread.
const LEAVE_TIMEOUT: Duration = Duration::from_secs(15);
/// The variable a shared process reads the token of CoC's tools from.
const TOOLS_TOKEN_VAR: &str = "COC_LLM_TOOLS_TOKEN";
/// How long the look for running sub-agents may take.
const CHILDREN_TIMEOUT: Duration = Duration::from_secs(10);
/// Variables a provider's process never gets: the owner switches are for this
/// server alone.
const SWITCH_PREFIXES: [&str; 3] = ["COC_STORE_OWNER_", "COC_SERVICE_OWNER_", "COC_TURN_OWNER_"];

/// What Codex processes start with.
#[derive(Clone, Debug)]
pub struct CodexLaunch {
    /// Where the search for `node_modules/@openai` starts and walks up from: the real
    /// folder of CoC's script.
    pub start_dir: PathBuf,
    /// A program to start instead of the installed Codex (tests).
    pub program: Option<(String, Vec<String>)>,
    pub home: PathBuf,
    /// The environment the processes get.
    pub env: HashMap<String, String>,
}

impl CodexLaunch {
    /// For this process, with CoC's script at `entry`.
    pub fn for_process(entry: &Path) -> Option<Self> {
        let env = std::env::vars_os()
            .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
            .collect();
        Some(Self {
            start_dir: coc_base::paths::real_entry(entry).parent()?.to_owned(),
            program: None,
            home: coc_base::paths::home_dir()?,
            env,
        })
    }

    fn var(&self, name: &str) -> Option<&str> {
        self.env.get(name).map(String::as_str).filter(|value| !value.is_empty())
    }

    /// A number setting: a missing, empty or bad value is `default`.
    fn number(&self, name: &str, default: f64) -> f64 {
        let value = self.var(name).and_then(|value| value.trim().parse::<f64>().ok());
        value.filter(|n| n.is_finite() && *n >= 0.0).map_or(default, f64::floor)
    }

    /// Where Codex keeps its threads' rollouts.
    fn sessions_root(&self) -> PathBuf {
        match self.var("COC_CODEX_SESSIONS_DIR") {
            Some(dir) => PathBuf::from(dir),
            None => self.home.join(".codex").join("sessions"),
        }
    }

    /// How the process starts, with `extra` added to its environment and its
    /// requests sent to the proxy at `base_url`, if any; in a distribution
    /// with `wsl`.
    fn spawn(
        &self,
        base_url: &str,
        extra: Option<&Map<String, Value>>,
        wsl: Option<&WslAgent>,
    ) -> Result<CodexAppServerSpawnOptions, String> {
        let mut env: Vec<(String, String)> = self
            .env
            .iter()
            .filter(|(key, _)| {
                !SWITCH_PREFIXES.iter().any(|prefix| key.starts_with(prefix))
                    && !key.ends_with("_RUST_FRONT")
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        for (key, value) in extra.into_iter().flatten() {
            let value = match value {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            env.retain(|(name, _)| name != key);
            env.push((key.clone(), value));
        }
        env.sort();
        let (command, mut prefix_args) = match (wsl, &self.program) {
            (Some(wsl), _) => {
                let launch = wsl.launch(&[], env.iter().map(|(name, value)| (name, value)))?;
                env = launch.env;
                (launch.command, launch.args)
            }
            (None, Some(program)) => program.clone(),
            (None, None) => {
                (find_codex(&self.start_dir)?.to_string_lossy().into_owned(), Vec::new())
            }
        };
        prefix_args.extend(codex_args(base_url));
        Ok(CodexAppServerSpawnOptions { command, prefix_args, env: Some(env) })
    }
}

/// The native Codex binary of `@openai/codex` for this platform, in `start`
/// or a folder above it (coc's `resolveCodexExecutablePath`). A packaged
/// desktop app has its programs in `app.asar.unpacked`.
pub(crate) fn find_codex(start: &Path) -> Result<PathBuf, String> {
    let (triple, package) = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "x86_64") => ("x86_64-apple-darwin", "codex-darwin-x64"),
        ("macos", "aarch64") => ("aarch64-apple-darwin", "codex-darwin-arm64"),
        ("windows", "x86_64") => ("x86_64-pc-windows-msvc", "codex-win32-x64"),
        ("windows", "aarch64") => ("aarch64-pc-windows-msvc", "codex-win32-arm64"),
        ("linux", "x86_64") => ("x86_64-unknown-linux-musl", "codex-linux-x64"),
        ("linux", "aarch64") => ("aarch64-unknown-linux-musl", "codex-linux-arm64"),
        _ => return Err("Codex has no native binary for this platform".to_string()),
    };
    let exe = if cfg!(windows) { "codex.exe" } else { "codex" };
    let start: PathBuf = start
        .iter()
        .map(|part| if part == "app.asar" { "app.asar.unpacked".as_ref() } else { part })
        .collect();
    let packages = ["node_modules/@openai", "node_modules/@openai/codex/node_modules/@openai"];
    let found = start.ancestors().find_map(|dir| {
        packages.iter().find_map(|folder| {
            let vendor = dir.join(folder).join(package).join("vendor").join(triple);
            [vendor.join("bin").join(exe), vendor.join("codex").join(exe)]
                .into_iter()
                .find(|candidate| candidate.is_file())
        })
    });
    found.ok_or_else(|| {
        "Codex CLI not found: install @openai/codex with its native package for this platform"
            .to_string()
    })
}

/// Runs chat turns on Codex.
#[derive(Clone)]
pub struct CodexProvider {
    launch: Arc<CodexLaunch>,
    clients: CodexClients,
    /// Whose sign-in chats use; not checked without it (tests).
    accounts: Option<ProviderAccounts>,
    chats: ChatDatabase,
    questions: OneShots,
    wsl: WslAgents,
    /// How long a wait for nothing runs before it is told so.
    idle_wait: Duration,
    terminals: Messages,
}

/// The thread config of CoC's tools.
fn tools_config(tools: &CocTools) -> Value {
    let mut names = tools.names.clone();
    names.sort();
    names.dedup();
    json!({
        COC_LLM_TOOLS_MCP_SERVER_NAME: {
            "url": tools.url,
            "http_headers": { "Authorization": format!("Bearer {}", tools.token) },
            "tool_timeout_sec": TOOL_TIMEOUT_SEC,
            "enabled_tools": names,
        }
    })
}

/// The thread config the turn's threads load with, as JSON text.
fn thread_config(
    settings: &Settings,
    tools: Option<&CocTools>,
    wsl: Option<&WslAgent>,
) -> Result<Option<String>, String> {
    let mut config = match &settings.codex_thread_config {
        Some(Value::Object(config)) if !config.is_empty() => config.clone(),
        _ => Map::new(),
    };
    if let Some(tools) = tools.filter(|tools| !tools.names.is_empty()) {
        let servers = tools_config(tools);
        let servers = wsl.map_or(Ok(servers.clone()), |wsl| wsl.mcp_servers(&servers))?;
        config.insert("mcp_servers".into(), servers);
    }
    Ok((!config.is_empty()).then(|| Value::Object(config).to_string()))
}

/// `config` as arguments of a process: what the sessions load with that Codex's
/// own terminal begins there. The token of CoC's `tools` is not one of them.
fn config_args(config: &str, tools: Option<&CocTools>) -> Vec<String> {
    let mut config: Map<String, Value> = serde_json::from_str(config).unwrap_or_default();
    config.remove("mcp_servers");
    let mut settings: Vec<(String, Value)> = config.into_iter().collect();
    if let Some(tools) = tools.filter(|tools| !tools.names.is_empty()) {
        let mut server = tools_config(tools)[COC_LLM_TOOLS_MCP_SERVER_NAME].take();
        server["http_headers"].take();
        for (key, value) in server.as_object_mut().into_iter().flat_map(std::mem::take) {
            settings.push((format!("mcp_servers.{COC_LLM_TOOLS_MCP_SERVER_NAME}.{key}"), value));
        }
        let headers =
            format!("mcp_servers.{COC_LLM_TOOLS_MCP_SERVER_NAME}.env_http_headers.Authorization");
        settings.push((headers, TOOLS_TOKEN_VAR.into()));
    }
    // JSON's strings, numbers and lists are TOML's.
    let one_value = |value: &Value| !value.is_null() && !value.is_object();
    let settings = settings.into_iter().filter(|(_, value)| one_value(value));
    settings.flat_map(|(key, value)| ["-c".to_owned(), format!("{key}={value}")]).collect()
}

/// The input of a turn: text, or text and images.
fn input(
    prompt: &str,
    system_message: Option<&str>,
    attachments: &[Value],
    wsl: Option<&WslAgent>,
) -> String {
    let files: Vec<String> = attachments
        .iter()
        .filter(|attachment| attachment["type"] == "file")
        .filter_map(|attachment| attachment["path"].as_str().map(str::to_owned))
        .collect();
    let turn = turn_input(prompt, system_message, &files);
    if turn.image_paths.is_empty() {
        return Value::String(turn.text).to_string();
    }
    let mut parts = Vec::new();
    if !turn.text.is_empty() {
        parts.push(json!({ "type": "text", "text": turn.text }));
    }
    for path in turn.image_paths {
        let path = wsl.map_or_else(|| path.clone(), |wsl| wsl.path(&path));
        parts.push(json!({ "type": "local_image", "path": path }));
    }
    Value::Array(parts).to_string()
}

/// A number as JavaScript writes it: no `.0` on a whole one.
fn number(value: f64) -> Value {
    match value.fract() == 0.0 && value.abs() < 9e15 {
        true => (value as i64).into(),
        false => value.into(),
    }
}

/// The event for a compaction in the rollout.
fn compaction_event(found: &WatchedCompaction) -> Value {
    let mut event = json!({
        "id": format!("codex-compaction-{}", found.offset),
        "phase": "completed",
        "trigger": "threshold",
        "execution": "blocking",
    });
    if let Some(before) = found.tokens_before {
        event["tokensBefore"] = number(before);
    }
    if let Some(after) = found.tokens_after {
        event["tokensAfter"] = number(after);
    }
    event
}

/// What a turn keeps of its thread's rollout.
struct Rollout {
    root: PathBuf,
    thread: Option<String>,
    path: Option<PathBuf>,
    compactions: CompactionWatch,
}

impl Rollout {
    fn locate(&mut self) -> Option<PathBuf> {
        let thread = self.thread.as_deref()?;
        let found = rollout::locate(thread, &self.root, self.path.as_deref());
        if found.is_some() {
            self.path.clone_from(&found);
        }
        found
    }

    /// Compactions since the last scan, as events.
    fn scan(&mut self) -> Vec<Event> {
        let path = if self.compactions.needs_rollout() { self.locate() } else { None };
        let found = self.compactions.scan(path.as_deref());
        found.iter().map(|found| Event::Compaction(compaction_event(found))).collect()
    }

    /// The context meter now.
    fn usage(&mut self) -> Option<(f64, Option<f64>)> {
        let thread = self.thread.clone()?;
        let (usage, path) = rollout::read_context_usage(&thread, &self.root, self.path.as_deref())?;
        self.path = Some(path);
        Some((usage.current_tokens, usage.token_limit))
    }
}

/// Run `work` on `rollout` off the async threads.
async fn with_rollout<T: Send + 'static>(
    rollout: &mut Option<Rollout>,
    work: impl FnOnce(&mut Rollout) -> T + Send + 'static,
) -> Option<T> {
    let mut taken = rollout.take()?;
    let (back, value) = tokio::task::spawn_blocking(move || {
        let value = work(&mut taken);
        (taken, value)
    })
    .await
    .ok()?;
    *rollout = Some(back);
    Some(value)
}

/// How a turn's outputs ended.
enum End {
    Done { response: String, token_usage: Option<String> },
    Failed(String),
}

/// One turn on its client, followed to its end.
struct Turn<'a> {
    handle: TurnHandle,
    lease: &'a Lease,
    wsl: Option<Arc<WslAgent>>,
    events: mpsc::UnboundedSender<Event>,
    guard: Guard,
    thread: Option<String>,
    rollout: Option<Rollout>,
    tools_told: bool,
    chats: ChatDatabase,
    chat: String,
    terminals: Messages,
    waiting: Waiting,
    idle_wait: Duration,
}

/// What the agent of a turn waits for, from the turn's items: its `wait_agent`
/// call that runs, if any, and Codex's own sub-agents that run.
#[derive(Default)]
struct Waiting {
    /// A running wait (`collaboration/wait_agent`), for the agents it names
    /// or for any.
    wait: bool,
    /// By thread id. One whose end the turn does not see counts as running.
    agents: HashSet<String>,
    /// [`END_TURN`] or [`NOTHING_TO_WAIT_FOR`] went in during this wait.
    told: bool,
}

impl Waiting {
    /// Take in one app-server event (exec JSON text); whether it changed
    /// what the agent waits for.
    fn see(&mut self, event: &str) -> bool {
        if !event.contains("collabAgentToolCall") && !event.contains("subAgentActivity") {
            return false;
        }
        let Ok(event) = serde_json::from_str::<Value>(event) else { return false };
        let item = &event["item"];
        let started = match event["type"].as_str() {
            Some("item.started") => true,
            Some("item.completed") => false,
            _ => return false,
        };
        let agent = item["agentThreadId"].as_str().map(str::to_owned);
        let named = || {
            let ids = item["receiverThreadIds"].as_array().into_iter().flatten();
            ids.filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>()
        };
        match (item["type"].as_str(), item["tool"].as_str(), item["kind"].as_str()) {
            // Whatever it names: one that ended, or never was, wakes nobody.
            (Some("collabAgentToolCall"), Some("wait"), _) => {
                if started != self.wait {
                    (self.wait, self.told) = (started, false);
                }
                true
            }
            (Some("collabAgentToolCall"), Some("spawnAgent"), _) if !started => {
                self.agents.extend(named());
                true
            }
            (Some("subAgentActivity"), _, Some("started" | "interacted")) if !started => {
                self.agents.extend(agent);
                true
            }
            (Some("subAgentActivity"), _, Some("completed" | "interrupted")) if !started => {
                agent.is_some_and(|agent| self.agents.remove(&agent))
            }
            _ => false,
        }
    }

    /// Whether the agent only waits, for nothing of its own, and was not told
    /// to end its turn in this wait yet.
    fn only_waits(&self) -> bool {
        self.wait && self.agents.is_empty() && !self.told
    }
}

impl Turn<'_> {
    async fn follow(&mut self, outputs: &mut mpsc::Receiver<Out>, links: Links) -> End {
        let Links { mut steers, cancel, .. } = links;
        let mut server_messages = self.chats.server_messages();
        let mut listening = true;
        let (answers, mut answered) = mpsc::unbounded_channel::<(u64, bool)>();
        let mut usage =
            tokio::time::interval_at(tokio::time::Instant::now() + USAGE_POLL, USAGE_POLL);
        let (mut stopped, mut steerable) = (false, true);
        // Questions still open when the turn ends are dropped with this.
        let mut tasks = JoinSet::new();
        let mut checks = HashMap::new();
        // When a wait for nothing is looked at again (`end_idle_wait`).
        let mut idle: Option<tokio::time::Instant> = None;
        loop {
            idle = match (self.waiting.only_waits(), idle) {
                (false, _) => None,
                (true, None) => Some(tokio::time::Instant::now() + self.idle_wait),
                (true, idle) => idle,
            };
            let out = tokio::select! {
                out = outputs.recv() => out,
                () = cancel.cancelled(), if !stopped => {
                    stopped = true;
                    self.handle.stop();
                    continue;
                }
                message = steers.recv(), if steerable => {
                    match message {
                        // It came from there.
                        Some(message) if self.said_there(&message.text) => {
                            let thread = self.thread.as_deref().unwrap_or_default();
                            let said = self.terminals.take(thread, &message.text, Some(false));
                            let _ = message.taken.send(said.is_some());
                        }
                        Some(message) => {
                            let (client, thread) = (self.lease.client(), self.thread.clone());
                            // Not one of `tasks`: Codex may take the message and end
                            // the turn at once, and its answer must still be heard.
                            tokio::spawn(steer(client, thread, message, self.wsl.clone()));
                        }
                        None => steerable = false,
                    }
                    continue;
                }
                Some((approval, allow)) = answered.recv() => {
                    self.handle.answer(approval, allow);
                    continue;
                }
                heard = server_messages.recv(), if listening => {
                    match heard {
                        Ok(chat) if chat != self.chat => {}
                        Err(RecvError::Closed) => listening = false,
                        // One that was missed may be this chat's.
                        Ok(_) | Err(RecvError::Lagged(_)) => self.end_wait().await,
                    }
                    continue;
                }
                _ = usage.tick() => {
                    self.poll().await;
                    continue;
                }
                () = tokio::time::sleep_until(idle.unwrap_or_else(tokio::time::Instant::now)),
                    if idle.is_some() =>
                {
                    // Not told: looked at again after another delay.
                    idle = None;
                    self.end_idle_wait().await;
                    continue;
                }
            };
            let Some(out) = out else {
                return End::Failed("Codex turn in coc-server ended without an outcome".into());
            };
            match out {
                Out::SessionId(id) => {
                    if self.thread.is_none() {
                        self.thread = Some(id.clone());
                        if let Some(rollout) = &mut self.rollout {
                            rollout.thread = Some(id.clone());
                        }
                        if let Some(thread) = self.lease.thread() {
                            self.lease.set_thread(Thread { id: Some(id.clone()), ..thread });
                        }
                        let _ = self.events.send(Event::Session(id));
                    }
                }
                Out::Inventory if !self.tools_told => {
                    self.tools_told = true;
                    let args = Js::obj(vec![
                        ("provider", Js::str("codex")),
                        ("capturedAt", Js::str(iso_from_millis(now_millis()))),
                    ]);
                    if let Ok(inventory) = agent_rules::run("inventory.unavailable", &args) {
                        let inventory =
                            serde_json::from_str(&inventory.stringify().unwrap_or_default());
                        let _ = self.events.send(Event::Tools(inventory.unwrap_or_default()));
                    }
                }
                Out::Approval(request) => {
                    let request: Value = serde_json::from_str(&request).unwrap_or_default();
                    let Some(approval) = request["approvalId"].as_u64() else { continue };
                    let command = request["command"].as_str().unwrap_or_default().to_owned();
                    let (guard, answers) = (self.guard.clone(), answers.clone());
                    let task = tasks.spawn(async move {
                        // Without the guard nobody answers: every command is
                        // declined.
                        let allow = guard.enabled && guard.check_wrapped(&command).await.is_ok();
                        let _ = answers.send((approval, allow));
                    });
                    checks.insert(approval, task);
                }
                Out::Answered(approval) => {
                    // Its card goes away with the question.
                    if let Some(check) = checks.remove(&approval) {
                        check.abort();
                    }
                }
                Out::Done { response, token_usage, .. } => {
                    // A turn that completed after it was stopped is still a stop.
                    if stopped {
                        return End::Failed(ABORTED.into());
                    }
                    return End::Done { response, token_usage };
                }
                Out::Error { message, .. } => return End::Failed(message),
                Out::Event { event, .. } => {
                    if self.waiting.see(&event) {
                        self.end_wait().await;
                    }
                }
                Out::Inventory | Out::Chunk(_) | Out::Tool(_) | Out::Ping => {}
            }
        }
    }

    /// Whether `text` is a message that the terminal gave Codex.
    fn said_there(&self, text: &str) -> bool {
        self.thread.as_ref().is_some_and(|thread| self.terminals.is_there(thread, text))
    }

    /// The one check, when the agent's wait changes or a message of the
    /// server's own comes: if the agent only waits and such a message waits in
    /// the chat, tell it to end its turn, once per wait. A turn that does not
    /// take it has ended anyway, and the message has its turn as usual.
    async fn end_wait(&mut self) {
        if !self.waiting.only_waits() || !has_server_message(&self.chats, &self.chat).await {
            return;
        }
        // A sub-agent of an earlier turn that runs may still end the wait.
        if children_run(self.lease.client(), self.thread.clone()).await != Some(true) {
            self.tell(END_TURN);
        }
    }

    /// A wait for nothing that has lasted, with no message of the server's
    /// own: unless a sub-agent of the thread still runs, from an earlier turn
    /// too, nothing can end it, and the agent is told so. A look that fails
    /// tells nothing.
    async fn end_idle_wait(&mut self) {
        if !self.waiting.only_waits() {
            return;
        }
        if children_run(self.lease.client(), self.thread.clone()).await == Some(false) {
            self.tell(NOTHING_TO_WAIT_FOR);
        }
    }

    /// Steer `text` in, once per wait. A turn that does not take it has ended
    /// anyway.
    fn tell(&mut self, text: &str) {
        self.waiting.told = true;
        let (client, thread) = (self.lease.client(), self.thread.clone());
        let (taken, _) = oneshot::channel();
        let message = Steer { text: text.into(), attachments: Vec::new(), taken };
        // As a user's message: Codex may end the turn at once.
        tokio::spawn(steer(client, thread, message, self.wsl.clone()));
    }

    /// The rollout's usage and compactions so far.
    async fn poll(&mut self) {
        let read =
            with_rollout(&mut self.rollout, |rollout| (rollout.usage(), rollout.scan())).await;
        let Some((usage, compactions)) = read else { return };
        if let Some((current, limit)) = usage {
            let mut usage = json!({ "currentTokens": number(current) });
            if let Some(limit) = limit {
                usage["tokenLimit"] = number(limit);
            }
            let _ = self.events.send(Event::Usage(usage));
        }
        for event in compactions {
            let _ = self.events.send(event);
        }
    }
}

/// Whether a sub-agent of `thread` runs a turn, from any turn; `None` when
/// Codex does not say in time.
async fn children_run(client: Arc<CodexClient>, thread: Option<String>) -> Option<bool> {
    let thread = thread?;
    tokio::time::timeout(CHILDREN_TIMEOUT, any_child_runs(&client, &thread)).await.ok()?
}

/// Whether a sub-agent of `thread` runs a turn: Codex loads every thread a
/// thread spawns, in any turn, on the same process, with its parent and
/// status. `None` when Codex does not say.
async fn any_child_runs(client: &CodexClient, thread: &str) -> Option<bool> {
    let loaded = ask(client, "thread/loaded/list", json!({})).await?;
    let ids = loaded["data"].as_array()?.iter().filter_map(Value::as_str);
    for id in ids.filter(|id| *id != thread) {
        // One unloaded since the list is not running.
        let Some(read) = ask(client, "thread/read", json!({ "threadId": id })).await else {
            continue;
        };
        let child = &read["thread"];
        if child["parentThreadId"] == thread && child["status"]["type"] == "active" {
            return Some(true);
        }
    }
    Some(false)
}

/// Codex's answer to `method`, if it gave one.
async fn ask(client: &CodexClient, method: &'static str, params: Value) -> Option<Value> {
    let answer = client.ask(method, params.to_string()).await.ok()?.ok()?;
    serde_json::from_str(&answer).ok()
}

/// Steer the running turn of `thread`; not taken before the thread exists.
async fn steer(
    client: Arc<CodexClient>,
    thread: Option<String>,
    steer: Steer,
    wsl: Option<Arc<WslAgent>>,
) {
    let taken = match thread {
        Some(thread) => {
            let input = input(&steer.text, None, &steer.attachments, wsl.as_deref());
            client.steer(thread, input).await.unwrap_or(false)
        }
        None => false,
    };
    let _ = steer.taken.send(taken);
}

/// What a turn, or the terminal, runs Codex with.
struct Setup {
    wsl: Option<Arc<WslAgent>>,
    cwd: Option<String>,
    attachments: Vec<Value>,
    /// How Codex starts, and how the process of the chat does.
    codex: CodexAppServerSpawnOptions,
    spawn: CodexAppServerSpawnOptions,
    launch: Launch,
    config: Option<String>,
    skill_roots: Vec<String>,
    options: ThreadOptions,
}

impl Setup {
    /// What the client's threads load with.
    fn configure(&self, client: &CodexClient) {
        client.set_thread_config(self.config.clone());
        client.set_skill_roots(self.skill_roots.clone());
    }
}

impl CodexProvider {
    pub fn new(
        launch: CodexLaunch,
        accounts: Option<ProviderAccounts>,
        chats: ChatDatabase,
        wsl: WslAgents,
    ) -> Self {
        let ttl = launch.number("COC_WARM_CLIENT_TTL_MS", clients::DEFAULT_TTL_MS);
        let pinned = launch.number("COC_PINNED_WARM_MAX", clients::DEFAULT_PINNED_MAX);
        let idle_wait = launch.number("COC_CODEX_IDLE_WAIT_MS", IDLE_WAIT_MS);
        Self {
            idle_wait: Duration::from_millis(idle_wait as u64),
            launch: Arc::new(launch),
            clients: CodexClients::new(ttl, pinned, chats.warmth().clone()),
            accounts,
            chats,
            questions: OneShots::default(),
            terminals: Messages::default(),
            wsl,
        }
    }

    /// The account has changed: [`CodexClients::renew`].
    pub(crate) async fn renew(&self) {
        self.clients.renew().await;
    }

    async fn setup(&self, turn: &Prepared) -> Result<Setup, String> {
        let settings = &turn.settings;
        if !settings.read_only_directories.is_empty() {
            return Err(
                "Codex cannot enforce mixed read-only and read-write Project members. Switch to Copilot or Claude."
                    .into(),
            );
        }
        let wsl = self.wsl.find("codex", &settings.working_directory).await?;
        let cwd = host_folder(&settings.working_directory)?;
        let attachments = host_images(&settings.working_directory, &settings.attachments)?;
        let cwd = Some(cwd).filter(|cwd| !cwd.is_empty());
        let proxy = settings.codex_base_url.as_str();
        if !proxy.is_empty() {
            proxy_check::check(proxy).await.map_err(Problem::into_text)?;
        }
        let env = settings.environment_variables.clone().filter(|env| !env.is_empty());
        let mut launch = CodexLaunch::clone(&self.launch);
        if wsl.is_none() {
            launch.env.extend(agent_git::env_of(&self.chats));
        }
        let mut spawn = launch.spawn(proxy, env.as_ref(), wsl.as_deref())?;
        let config = thread_config(settings, turn.tools.as_ref(), wsl.as_deref())?;
        let skills = find_effective_skills_folder(&turn.prompt.skill_directories);
        // As Codex opens them.
        let path = |path: String| wsl.as_ref().map_or(path.clone(), |wsl| wsl.path(&path));
        let skill_roots = skills.map(|folder| vec![path(folder.root)]).unwrap_or_default();
        let policy = if settings.guard_commands { ASKING_POLICY } else { APPROVAL_POLICY };
        let options = ThreadOptions {
            model: normalize_model(settings.model.as_deref()),
            working_directory: cwd.clone().map(path),
            sandbox_mode: Some(SANDBOX_MODE.into()),
            approval_policy: Some(policy.into()),
            reasoning_effort: settings.reasoning_effort.clone().filter(|effort| !effort.is_empty()),
            base_instructions: None,
            ephemeral: false,
        };
        let shared = settings.terminal && settings.keep_warm && wsl.is_none();
        let launch = Launch { args: spawn.prefix_args.clone(), env, shared };
        let codex = spawn.clone();
        if let Some(config) = config.as_deref().filter(|_| shared) {
            spawn.prefix_args.extend(config_args(config, turn.tools.as_ref()));
            let token = turn.tools.as_ref().map(|tools| format!("Bearer {}", tools.token));
            let env = spawn.env.get_or_insert_default();
            env.extend(token.map(|token| (TOOLS_TOKEN_VAR.to_owned(), token)));
        }
        Ok(Setup { wsl, cwd, attachments, codex, spawn, launch, config, skill_roots, options })
    }

    /// The process for `turn`.
    async fn lease(&self, turn: &Prepared, setup: &Setup) -> Result<Lease, StartError> {
        let settings = &turn.settings;
        // One with its own environment is for this turn alone, unless the
        // terminal may join it.
        let warm = settings.keep_warm && (setup.launch.env.is_none() || setup.launch.shared);
        let key = warm.then_some(turn.ask.turn.process_id.as_str());
        let Setup { spawn, launch, wsl, .. } = setup;
        let accounts = self.accounts.as_ref().filter(|_| settings.codex_base_url.is_empty());
        self.clients.acquire(key, settings.pin_warm, spawn, launch, wsl.clone(), accounts).await
    }

    async fn turn(&self, turn: &Prepared, links: Links) -> Reply {
        let settings = &turn.settings;
        let failed = |error: String| Reply {
            error: Some(error),
            session_id: settings.session_id.clone(),
            model: normalize_model(settings.model.as_deref()),
            ..Reply::default()
        };
        let setup = match self.setup(turn).await {
            Ok(setup) => setup,
            Err(message) => return failed(message),
        };
        // The terminal gave Codex this message, so a turn that runs has it.
        let said = settings.session_id.as_deref();
        let said = said.and_then(|session| self.terminals.take(session, turn.ask.text(), None));
        if said.as_ref().is_some_and(|said| said.starts.is_none()) {
            let joined = JOINED_EARLIER.to_owned();
            return Reply { text: joined, error: None, ..failed(String::new()) };
        }
        let reply = match turn_writes::Reply::of(&turn.ask.turn.process_id, Some(&self.chats)) {
            Ok(reply) => reply,
            Err(message) => return failed(message),
        };
        let start = || self.lease(turn, &setup);
        let started = match &self.accounts {
            Some(accounts) => accounts.hold(turn, &links, start).await,
            None => start().await,
        };
        let lease = match started {
            Ok(lease) => lease,
            Err(error) => return failed(error.into()),
        };
        lease.begin_turn();
        let client = lease.client();
        if said.is_none() {
            // Another config would end the terminal's turn.
            setup.configure(&client);
        }
        let Setup { wsl, cwd, attachments, codex, spawn, options, .. } = setup;
        let model = options.model.clone();
        let guard = links.guard.clone();
        let message = turn.prompt.system_message.as_ref();
        let noted = wsl.as_ref().map(|wsl| wsl.with_note(message));
        let system = noted.as_ref().or(message).and_then(|message| message["content"].as_str());
        let session = settings.session_id.clone().filter(|id| !id.is_empty());
        let mut rollout = Some(Rollout {
            root: self.launch.sessions_root(),
            thread: session.clone(),
            path: None,
            compactions: CompactionWatch::default(),
        });
        let resumed = session.is_some();
        with_rollout(&mut rollout, move |rollout| {
            let path = rollout.locate();
            rollout.compactions.begin(path.as_deref(), resumed);
        })
        .await;
        lease.set_thread(Thread { id: session.clone(), spawn: codex, options: options.clone() });
        let start = TurnStart {
            spawn,
            thread_id: session.clone(),
            options,
            input: input(&turn.prompt.prompt, system, &attachments, wsl.as_deref()),
            adopts: said.and_then(|said| said.starts),
            context_window: model.as_ref().and_then(|model| {
                match context_window(&Js::str(model)) {
                    Js::Num(size) => Some(size),
                    _ => None,
                }
            }),
            timers: TurnTimersConfig {
                timeout_ms: settings.timeout_ms,
                idle_ms: settings.idle_timeout_ms,
                grace_ms: 0.0,
            },
            diff_directory: cwd,
            reply: Some(reply),
        };
        let (handle, mut outputs) = match start_turn(&client, start).await {
            Ok(started) => started,
            Err(message) => {
                lease.end_turn(false).await;
                return failed(message);
            }
        };
        let cancel = links.cancel.clone();
        let mut run = Turn {
            handle,
            lease: &lease,
            wsl,
            events: links.events.clone(),
            guard,
            thread: session.clone(),
            rollout,
            tools_told: false,
            chats: self.chats.clone(),
            chat: turn.ask.turn.process_id.clone(),
            terminals: self.terminals.clone(),
            waiting: Waiting::default(),
            idle_wait: self.idle_wait,
        };
        let end = run.follow(&mut outputs, links).await;
        // The written reply has settled once the outputs end.
        while outputs.recv().await.is_some() {}
        if client.is_shared() && matches!(&end, End::Failed(why) if why == ABORTED) {
            // Stopped in the terminal, if not here.
            cancel.cancel();
        }
        let thread = run.thread.clone();
        let answered = matches!(end, End::Done { .. });
        let mut reply = match end {
            End::Done { response, token_usage } => {
                // The rollout's last word on usage and compactions.
                let mut rollout = run.rollout.take();
                let read = with_rollout(&mut rollout, |rollout| {
                    let compactions = rollout.scan();
                    let usage = rollout.usage();
                    let model = rollout.locate().and_then(|path| rollout::read_model(&path));
                    (compactions, usage, model)
                })
                .await;
                let (compactions, context, rollout_model) = read.unwrap_or_default();
                for event in compactions {
                    let _ = run.events.send(event);
                }
                let usage =
                    token_usage.and_then(|usage| serde_json::from_str::<Value>(&usage).ok());
                let usage = match (usage, context) {
                    (Some(usage), Some((current, limit))) => {
                        Some(turn_usage(usage, current, limit))
                    }
                    (usage, _) => usage,
                };
                Reply {
                    error: None,
                    text: response,
                    session_id: thread.clone(),
                    model: model.clone().or(rollout_model),
                    usage,
                    user_message_event_id: None,
                    // The live turn has them, as the tool events wrote them.
                    tool_calls: None,
                }
            }
            End::Failed(message) => Reply { session_id: session.or(thread), ..failed(message) },
        };
        if reply.error.is_some() {
            // What streamed before it failed.
            if let Some(live) = self.chats.live_turns().get(&turn.ask.turn.process_id) {
                if let Js::Str(text) = live.live().prop("content") {
                    reply.text = text;
                }
            }
        }
        lease.end_turn(answered && !cancel.is_cancelled()).await;
        reply
    }
}

/// The usage with the rollout's occupancy and window in it.
fn turn_usage(usage: Value, current: f64, limit: Option<f64>) -> Value {
    let mut context = json!({ "currentTokens": number(current) });
    if let Some(limit) = limit {
        context["tokenLimit"] = number(limit);
    }
    let args =
        Js::obj(vec![("usage", Js::from_value(&usage)), ("context", Js::from_value(&context))]);
    match agent_rules::run("codex.turnUsage", &args) {
        Ok(next) => serde_json::from_str(&next.stringify().unwrap_or_default()).unwrap_or(usage),
        Err(_) => usage,
    }
}

#[async_trait]
impl Provider for CodexProvider {
    async fn run(&self, turn: &Prepared, links: Links) -> Reply {
        self.turn(turn, links).await
    }

    async fn answer(&self, question: Question, codex_base_url: &str) -> Result<Answer, String> {
        let spawn = self.launch.spawn(codex_base_url, question.environment.as_ref(), None)?;
        // The answer keeps to the limit itself, and stops the turn past it.
        self.questions.ask_codex(spawn, codex_base_url, &question).await
    }

    async fn compact(&self, compaction: &Compaction) -> Result<Js, CompactError> {
        let proxy = compaction.codex_base_url.as_str();
        if !proxy.is_empty() {
            proxy_check::check(proxy).await.map_err(Problem::into_text)?;
        }
        let wsl = self.wsl.find("codex", &compaction.working_directory).await?;
        let spawn = self.launch.spawn(proxy, None, wsl.as_deref())?;
        // A process of its own resumes the thread, which the chat's own one,
        // while it still has it, would not allow. Codex takes no instructions.
        self.clients.evict(&compaction.chat).await;
        let (root, thread) = (self.launch.sessions_root(), compaction.session_id.clone());
        let done = tokio::task::spawn_blocking(move || {
            // Codex tells what was freed in the rollout; its totals only stand
            // in for a rollout that does not say.
            let mark = rollout::locate(&thread, &root, None).and_then(|path| {
                let tokens = rollout::read_tail_usage(&path).map(|usage| usage.current_tokens);
                rollout::size(&path).map(|offset| (path, offset, tokens))
            });
            let done = rpc::compact_thread(&spawn, &thread)?;
            let tokens = |tokens: Option<f64>| tokens.map_or(Js::Undef, Js::Num);
            let freed = mark.and_then(|(path, offset, before)| {
                let last = rollout::scan_compactions(&path, offset).compactions.pop()?;
                Some(Js::obj(vec![
                    ("before", tokens(last.tokens_before.or(before))),
                    ("after", tokens(last.tokens_after)),
                ]))
            });
            let totals = vec![
                ("firstTotal", tokens(done.first_total)),
                ("latestTotal", tokens(done.latest_total)),
            ];
            Ok((freed.unwrap_or(Js::Undef), Js::obj(totals)))
        });
        let done: Result<_, rpc::CompactError> = done.await.map_err(|error| error.to_string())?;
        let (rollout, done) = done.map_err(|error| match error {
            rpc::CompactError::Unsupported => CompactError::Unsupported,
            rpc::CompactError::Failed(message) => CompactError::Failed(message),
        })?;
        let args = Js::obj(vec![("rollout", rollout), ("done", done)]);
        Ok(agent_rules::run("codex.compactResult", &args)?)
    }

    async fn terminal(
        &self,
        chat: &str,
        turn: Option<&Prepared>,
        heard: Heard,
    ) -> Result<Option<TerminalApp>, String> {
        let Some(turn) = turn else {
            let Some(lease) = self.clients.join(chat) else { return Ok(None) };
            return terminal::app(&self.terminals, lease, heard).map(Some);
        };
        let setup = self.setup(turn).await?;
        if setup.wsl.is_some() {
            return Err("Codex's terminal can't be opened for a folder in WSL yet.".into());
        }
        let session = turn.settings.session_id.clone().filter(|id| !id.is_empty());
        let session =
            session.ok_or("Send a message first: Codex has no session for this chat yet.")?;
        let lease = self.lease(turn, &setup).await?;
        let client = lease.client();
        if !client.is_shared() {
            lease.release(true).await;
            return Err("Codex's terminal needs a Codex process that stays between replies: COC_WARM_CLIENT_TTL_MS is 0.".into());
        }
        setup.configure(&client);
        let Setup { codex, spawn, options, .. } = setup;
        let load = client.load_thread(spawn, session.clone(), options.clone()).await;
        if let Err(message) = load.unwrap_or_else(|_| Err("Codex's process has ended.".into())) {
            lease.release(false).await;
            return Err(message);
        }
        lease.set_thread(Thread { id: Some(session), spawn: codex, options });
        terminal::app(&self.terminals, lease, heard).map(Some)
    }

    fn has_message(&self, session: &str, text: &str) -> bool {
        self.terminals.is_there(session, text)
    }

    async fn let_go(&self, chat: &str) -> Result<(), String> {
        let lease = self.clients.join(chat).ok_or("The chat's Codex process has ended.")?;
        let thread = lease.thread().and_then(|thread| thread.id).unwrap_or_default();
        let left = tokio::time::timeout(LEAVE_TIMEOUT, lease.client().leave_thread(thread)).await;
        lease.release(true).await;
        let left = left.map_err(|_| "Codex still works on the session before.")?;
        left.unwrap_or(Ok(()))
    }

    fn hand_over(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        self.clients.rename(from, to, session)
    }

    async fn leave(&self, chat: &str) {
        self.clients.evict(chat).await;
    }

    async fn leave_many(&self, chats: &[&str]) -> Result<(), String> {
        for key in chats {
            self.clients.evict_idle(key).await?;
        }
        Ok(())
    }

    async fn stop(&self) {
        self.clients.stop().await;
    }
}

#[cfg(test)]
mod tests;
