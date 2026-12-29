//! Copilot as a chat turn's [`Provider`]: a prepared turn on a CLI of
//! coc-server's own ([`crate::copilot_clis`]), with the questions the CLI asks
//! answered here.
//!
//! With `chat.agentTerminal` on, a chat can go on in Copilot's own terminal app
//! ([`terminal`]): its turns run there while it is open, and a message written
//! there has its turn in the chat like any other.

mod terminal;

use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;
use coc_native_core::agent_rules;
use coc_native_core::codex::items::COC_LLM_TOOLS_MCP_SERVER_NAME;
use coc_native_core::dreams::iso_from_millis;
use coc_native_core::ralph::json::Js;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;

use crate::agent_git;
use crate::chat_database::ChatDatabase;
use crate::chat_turns::{
    send_options, CocTools, CompactError, Compaction, Event, Heard, Links, McpTokens, Prepared,
    Provider, Reply, Rewind, Steer, TerminalApp,
};
use crate::computer_use::{self, Control};
use crate::copilot_clis::{CliLease, CliRequest, CopilotClis, StartError};
use crate::copilot_provider::terminal::{Join, Joined, Terminals};
use crate::copilot_request::{self, cli_request, run_request};
use crate::copilot_run::{OnTerminal, Run, Shared, Writes};
use crate::copilot_turns::Conn;
use crate::one_shot::{OneShots, Question, Reply as Answer, STUCK};
use crate::provider_accounts::{Mismatch, ProviderAccounts};
use crate::provider_sign_ins::COPILOT;
use crate::terminal_messages::Messages;
use crate::turn_guard::{Decision, Guard};
use crate::turn_writes;
use crate::wsl_agent::{copilot_files, host_images, WslAgent, WslAgents};

/// The server of Microsoft Teams, which CoC signs in to itself.
const TEAMS_SERVER: &str = "Microsoft Teams";
/// How long a call of a CoC tool may take: the CLI's longest timer. One that asks
/// the user waits for the answer.
const TOOL_CALL_TIMEOUT_MS: u32 = i32::MAX as u32;
/// The reply to a message of the terminal that Copilot read in the turn before
/// its own could start.
const JOINED_EARLIER: &str = "Copilot read this message while it wrote the reply above.";

/// Runs chat turns on Copilot.
#[derive(Clone)]
pub struct CopilotProvider {
    clis: CopilotClis,
    chats: ChatDatabase,
    home: PathBuf,
    shared: Shared,
    questions: OneShots,
    wsl: WslAgents,
    terminals: Terminals,
}

/// CoC's tools as the CLI takes them.
fn coc_tools(tools: &CocTools) -> copilot_request::CocTools {
    let server = json!({
        "type": "http",
        "url": tools.url,
        "headers": { "Authorization": format!("Bearer {}", tools.token) },
        "tools": ["*"],
        "timeout": TOOL_CALL_TIMEOUT_MS,
    });
    copilot_request::CocTools {
        servers: Js::obj(vec![(COC_LLM_TOOLS_MCP_SERVER_NAME, Js::from_value(&server))]),
        excluded_tools: tools.overrides.iter().map(|name| format!("builtin:{name}")).collect(),
    }
}

/// The servers of `servers` CoC signs in to, by name with their address.
fn managed_servers(servers: &Js) -> Js {
    let teams = servers.prop(TEAMS_SERVER);
    let url = teams.prop("url");
    let remote = ["http", "sse"].into_iter().any(|kind| teams.prop("type") == Js::str(kind));
    let managed = remote && matches!(url, Js::Str(_));
    Js::obj(if managed { vec![(TEAMS_SERVER, url)] } else { Vec::new() })
}

/// The agent's background work. Without `shells` the turn waits for it; with them
/// the turn has ended and they still run.
fn background_tasks(shells: Option<&Value>) -> Value {
    let mut info = json!({
        "backgroundAgents": [],
        "backgroundShells": shells.unwrap_or(&json!([])),
        "backgroundTotalActive": shells.and_then(Value::as_array).map_or(0, Vec::len),
        "backgroundWaitingForDrain": shells.is_none(),
    });
    if shells.is_some() {
        info["afterTurn"] = true.into();
    }
    info
}

/// A field of a line that holds JSON text.
fn parsed(line: &Value, key: &str) -> Value {
    line[key].as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or_default()
}

/// `result` is the JSON text of a run's result.
fn reply(result: &str) -> Reply {
    let result = Js::parse(result).unwrap_or(Js::Undef);
    let text = |key: &str| match result.prop(key) {
        Js::Str(text) => Some(text),
        _ => None,
    };
    let failed = || text("error").unwrap_or_else(|| "Copilot did not answer".into());
    let usage = result.prop("tokenUsage").stringify();
    Reply {
        error: (result.prop("success") != Js::Bool(true)).then(failed),
        text: text("response").unwrap_or_default(),
        session_id: text("sessionId"),
        model: text("effectiveModel"),
        usage: usage
            .and_then(|usage| serde_json::from_str(&usage).ok())
            .filter(|usage: &Value| !usage.is_null()),
        user_message_event_id: text("userMessageEventId"),
        tool_calls: match result.prop("toolCalls") {
            Js::Arr(calls) => Some(calls.iter().map(stored).collect()),
            _ => None,
        },
    }
}

/// A run's record of a tool call with its times as the chat stores them.
fn stored(call: &Js) -> Js {
    fn iso(record: &mut Js, key: &str) {
        if let Js::Num(millis) = record.prop(key) {
            record.set(key, Js::Str(iso_from_millis(millis as i64)));
        }
    }
    let mut call = call.clone();
    iso(&mut call, "startTime");
    iso(&mut call, "endTime");
    for key in ["permissionRequest", "permissionResult"] {
        let mut record = call.prop(key);
        if record.truthy() {
            iso(&mut record, "timestamp");
            call.set(key, record);
        }
    }
    call
}

/// What answers the questions of a run.
#[derive(Clone)]
struct Answers {
    approve: bool,
    guard: Guard,
    mcp_tokens: Arc<dyn McpTokens>,
    events: mpsc::UnboundedSender<Event>,
    computer: Option<Arc<Control>>,
}

impl Answers {
    async fn answer(&self, kind: &str, payload: Value) -> Result<Js, String> {
        let request = &payload["request"];
        match kind {
            "elicitation" => {
                let declined = || Js::from_value(&json!({ "action": "decline" }));
                let Some(message) = computer_use::app_request(&payload) else {
                    return Ok(declined());
                };
                let Some(control) = &self.computer else { return Ok(declined()) };
                let Some(approver) = &self.guard.approver else { return Ok(declined()) };
                let mut all = control.all_apps.lock().await;
                if self.guard.stop.is_cancelled() {
                    return Ok(declined());
                }
                if !*all {
                    let request = json!({ "kind": "computer-use", "message": message });
                    let answer = tokio::select! {
                        biased;
                        () = self.guard.stop.cancelled() => Decision::Deny,
                        answer = approver.ask(&request) => answer?,
                    };
                    if answer == Decision::Deny || self.guard.stop.is_cancelled() {
                        return Ok(declined());
                    }
                    *all = answer == Decision::ApproveSession;
                }
                control.approved();
                Ok(Js::from_value(&json!({ "action": "accept", "content": { "choice": "allow" } })))
            }
            "permission" => {
                if request["kind"] == "mcp" && request["serverName"] == "computer-use" {
                    let allowed = self.computer.is_some()
                        && !self.guard.stop.is_cancelled()
                        && request["managedApprovalRequired"] != true;
                    return Ok(Js::from_value(
                        &json!({ "kind": if allowed { "approve-once" } else { "reject" } }),
                    ));
                }
                if request["kind"] == "shell" {
                    let command = request["fullCommandText"].as_str().unwrap_or_default();
                    if let Err(feedback) = self.guard.check(command).await {
                        let refused = json!({ "kind": "reject", "feedback": feedback });
                        return Ok(Js::from_value(&refused));
                    }
                }
                let kind = if self.approve { "approve-once" } else { "reject" };
                Ok(Js::obj(vec![("kind", Js::str(kind))]))
            }
            "mcpAuth" => self.mcp_tokens.answer(request).await.map(|token| Js::from_value(&token)),
            "inventory" => {
                let _ = self.events.send(Event::Tools(payload));
                Ok(Js::Undef)
            }
            _ => Err(format!("CoC does not answer {kind} questions of Copilot")),
        }
    }
}

async fn steer(run: &Arc<Run>, steer: Steer, wsl: Option<&WslAgent>, terminal: Option<&Messages>) {
    // One that joined the turn in the terminal is there already.
    if terminal.is_some_and(|all| all.take(&run.session_id(), &steer.text, Some(false)).is_some()) {
        let _ = steer.taken.send(true);
        return;
    }
    let mut message = json!({ "prompt": steer.text });
    if !steer.attachments.is_empty() {
        let attachments = Value::Array(steer.attachments);
        message["attachments"] = match wsl {
            Some(wsl) => wsl.to_linux(&attachments),
            None => attachments,
        };
    }
    let taken = run.steer(&Js::from_value(&message)).await;
    let _ = steer.taken.send(taken);
}

/// `request` with this computer's paths and MCP servers as the CLI in WSL uses
/// them.
fn move_to_wsl(request: &mut Js, wsl: &WslAgent) -> Result<(), String> {
    let value = |request: &Js, key: &str| {
        request
            .get(key)
            .filter(|value| **value != Js::Undef)
            .and_then(|value| serde_json::from_str::<Value>(&value.stringify()?).ok())
    };
    let paths = [
        "workingDirectory",
        "additionalDirectories",
        "readOnlyDirectories",
        "skillDirectories",
        "pluginDirectories",
        "attachments",
        "cocHome",
    ];
    for key in paths {
        if let Some(paths) = value(request, key) {
            request.set(key, Js::from_value(&wsl.to_linux(&paths)));
        }
    }
    if let Some(servers) = value(request, "mcpServers") {
        request.set("mcpServers", Js::from_value(&wsl.mcp_servers(&servers)?));
    }
    let message = wsl.with_note(value(request, "systemMessage").as_ref());
    request.set("systemMessage", Js::from_value(&message));
    request.set("cwd", Js::str(wsl.cwd()));
    request.set("tempDir", Js::str("/tmp"));
    request.set("inWsl", Js::Bool(true));
    Ok(())
}

/// Ask `method` with `params` about `session` on `conn`. What the CLI asks
/// meanwhile is refused: nobody follows the session.
async fn on_session(
    conn: &Conn,
    session: &str,
    method: &'static str,
    params: Vec<(&str, Js)>,
) -> Result<Js, String> {
    let call = |method: &'static str, params: Js| async move {
        let answer = conn.call(method, &params.stringify().unwrap_or_default()).await?;
        Ok::<Js, String>(Js::parse(&answer).unwrap_or(Js::Undef))
    };
    let id = || ("sessionId", Js::str(session));
    let resume = vec![
        id(),
        ("config", Js::obj(Vec::new())),
        ("requestPermission", Js::Bool(true)),
        ("requestUserInput", Js::Bool(false)),
    ];
    let resume = agent_rules::run("copilot.sessionParams", &Js::obj(resume))?;
    let resumed = call("session.resume", resume).await?.prop("sessionId");
    if resumed != Js::str(session) {
        return Err("Copilot did not go on with the chat's session.".to_owned());
    }
    let answer = call(method, Js::obj(vec![id()]).spread(params)).await;
    if let Err(error) = call("session.detach", Js::obj(vec![id()])).await {
        eprintln!("[coc-server] Copilot did not let go of a session: {error}");
    }
    answer
}

const COMPACT: &str = "session.history.compact";

/// Shorten the history of the terminal's session.
async fn compact_there(conn: &Conn, session: &str, asked: &Compaction) -> Result<Js, String> {
    let instructions = Js::opt_str(asked.instructions.as_deref());
    let params = vec![("sessionId", Js::str(session)), ("customInstructions", instructions)];
    let answer = conn.call(COMPACT, &Js::obj(params).stringify().unwrap_or_default()).await?;
    let answer = Js::parse(&answer).unwrap_or(Js::Undef);
    agent_rules::run("copilot.compactResult", &Js::obj(vec![("answer", answer)]))
}

/// Shorten the session's history on `conn`.
async fn compact(conn: &Conn, compaction: &Compaction) -> Result<Js, String> {
    let instructions = Js::opt_str(compaction.instructions.as_deref());
    let params = vec![("customInstructions", instructions)];
    let session = &compaction.session_id;
    let answer = on_session(conn, session, COMPACT, params).await?;
    agent_rules::run("copilot.compactResult", &Js::obj(vec![("answer", answer)]))
}

const ENDED_EARLY: &str = "Copilot SDK error: the turn ended early";

/// `reply`, with the text there was if it failed.
fn whole(live: &turn_writes::LiveTurn, mut reply: Reply) -> Reply {
    if reply.error.is_some() && reply.text.is_empty() {
        if let Js::Str(text) = live.live().prop("content") {
            reply.text = text;
        }
    }
    reply
}

impl CopilotProvider {
    pub fn new(clis: CopilotClis, chats: ChatDatabase, home: PathBuf, wsl: WslAgents) -> Self {
        let (shared, questions) = (Shared::default(), OneShots::default());
        Self { clis, chats, home, shared, questions, wsl, terminals: Terminals::default() }
    }

    /// The program that signs in: the terminal app, installed the first time.
    pub(crate) async fn sign_in_program(&self) -> Result<PathBuf, String> {
        terminal::program(&self.home, &self.clis.version().await?).await
    }

    /// Whose sign-in chats use.
    pub(crate) fn accounts(&self) -> Option<&ProviderAccounts> {
        self.clis.accounts()
    }

    /// The account has changed: [`CopilotClis::renew`].
    pub(crate) async fn renew(&self) {
        self.clis.renew().await;
    }

    /// A CLI in `folder` for one job alone.
    async fn cli_in(&self, folder: &str) -> Result<CliLease, String> {
        let wsl = self.wsl.find("copilot", folder).await?;
        let working_directory = Some(folder.to_owned());
        let request = CliRequest { working_directory, wsl, ..CliRequest::default() };
        Ok(self.clis.acquire(&request).await?)
    }

    /// The chat keeps its message until it may start: until its account is back,
    /// someone signed in, or the person picked another one on the card.
    async fn settle_account(
        &self,
        found: &Mismatch,
        mut changes: watch::Receiver<()>,
        links: &Links,
    ) -> Result<(), String> {
        let Some(approver) = &links.guard.approver else {
            return Err(StartError::Account(found.clone()).into());
        };
        let request = json!({
            "kind": "provider-account",
            "provider": COPILOT,
            "name": "Copilot",
            "computer": coc_base::logging::hostname(),
            "used": found.used,
            "source": found.source,
            "wanted": found.wanted,
        });
        let said = tokio::select! {
            biased;
            () = links.cancel.cancelled() => return Err("Request aborted".into()),
            _ = changes.changed() => return Ok(()),
            said = approver.ask(&request) => said?,
        };
        match (said, self.clis.accounts()) {
            (Decision::ApproveOnce, _) => Ok(()),
            (Decision::ApproveSession, Some(accounts)) if found.used.is_some() => {
                accounts.choose(COPILOT, found.used.as_deref())
            }
            _ => Err(format!("{found} The message was not sent.")),
        }
    }

    /// The turn's request, and the CLI it asks for.
    fn request(
        &self,
        turn: &Prepared,
        wsl: Option<Arc<WslAgent>>,
    ) -> Result<(Js, CliRequest), String> {
        let mut settings = turn.settings.clone();
        // A CLI in WSL opens any file of this computer.
        let files = if wsl.is_some() { host_images } else { copilot_files };
        settings.attachments = files(&settings.working_directory, &settings.attachments)?;
        let options = Value::Object(send_options(&turn.ask, &settings, &turn.prompt));
        let options = Js::from_value(&options);
        let tools = turn.tools.as_ref().map(coc_tools);
        let mut request = run_request(&options, tools.as_ref(), &self.home);
        let workspace =
            turn.ask.chat["metadata"]["workspaceId"].as_str().unwrap_or(&turn.ask.turn.repo_id);
        request.set("workspaceId", Js::str(workspace));
        if turn.settings.computer_use && request.prop("mcpServers").get("computer-use").is_some() {
            return Err("The MCP server name computer-use is reserved for the bundled Copilot helper. Remove the conflicting MCP configuration before enabling Computer Use.".into());
        }
        if !turn.settings.computer_use {
            let mut excluded = match request.prop("excludedTools") {
                Js::Arr(excluded) => excluded,
                _ => Vec::new(),
            };
            excluded.extend(["computer-use-exec_js", "computer-use-exec_js_reset"].map(Js::str));
            request.set("excludedTools", Js::Arr(excluded));
        }
        for want in ["Chunks", "Usage", "ToolInventory", "BackgroundTasks"] {
            request.set(&format!("wants{want}"), Js::Bool(true));
        }
        request.set("wantsOauthNotice", Js::Bool(turn.settings.sign_ins));
        let managed = managed_servers(&request.prop("mcpServers"));
        if !managed.spread_entries().is_empty() {
            request.set("wantsMcpAuth", Js::Bool(true));
            request.set("managedMcpAuthServers", managed);
        }
        let mut cli = cli_request(&request);
        match &wsl {
            Some(wsl) => move_to_wsl(&mut request, wsl)?,
            None => {
                let own = std::mem::take(&mut cli.env);
                cli.env.extend(agent_git::env_of(&self.chats));
                cli.env.extend(own);
            }
        }
        cli.wsl = wsl;
        Ok((request, cli))
    }

    /// The turn's end, from a run's lines.
    async fn follow(
        run: &Arc<Run>,
        lines: &mut mpsc::UnboundedReceiver<Vec<Value>>,
        links: Links,
        approve: bool,
        wsl: Option<Arc<WslAgent>>,
        terminal: Option<Messages>,
    ) -> Option<Reply> {
        let Links { events, mut steers, cancel, guard, mcp_tokens, .. } = links;
        let answers = Answers {
            approve,
            guard,
            mcp_tokens,
            events: events.clone(),
            computer: run.computer(),
        };
        let mut stopped = false;
        let mut steerable = true;
        // Questions still open when the turn ends are dropped with this.
        let mut tasks = JoinSet::new();
        loop {
            let batch = tokio::select! {
                batch = lines.recv() => batch?,
                () = cancel.cancelled(), if !stopped => {
                    stopped = true;
                    run.cancel();
                    continue;
                }
                message = steers.recv(), if steerable => {
                    match message {
                        Some(message) => {
                            let (run, wsl) = (Arc::clone(run), wsl.clone());
                            let terminal = terminal.clone();
                            // Not one of `tasks`: the CLI may take the message and end
                            // the turn at once, and its answer must still be heard.
                            tokio::spawn(async move {
                                steer(&run, message, wsl.as_deref(), terminal.as_ref()).await;
                            });
                        }
                        None => steerable = false,
                    }
                    continue;
                }
            };
            for line in batch {
                let event = match line["kind"].as_str().unwrap_or_default() {
                    "session" => {
                        Event::Session(line["sessionId"].as_str().unwrap_or_default().into())
                    }
                    "usage" => Event::Usage(parsed(&line, "usage")),
                    "compaction" => Event::Compaction(parsed(&line, "event")),
                    "backgroundTasks" => {
                        let shells = parsed(&line, "shells");
                        Event::BackgroundTasks(background_tasks(
                            Some(&shells).filter(|shells| shells.is_array()),
                        ))
                    }
                    "oauth" => Event::SignIn(parsed(&line, "event")),
                    "ask" => {
                        let (run, answers) = (Arc::clone(run), answers.clone());
                        tasks.spawn(async move {
                            let kind = line["type"].as_str().unwrap_or_default();
                            let answer = answers.answer(kind, parsed(&line, "payload")).await;
                            run.answer(line["id"].as_u64().unwrap_or_default(), answer);
                        });
                        continue;
                    }
                    "log" => {
                        if line["level"] == "warn" || line["level"] == "error" {
                            eprintln!("[coc-server] Copilot: {}", line["message"]);
                        }
                        continue;
                    }
                    "done" => return Some(reply(line["result"].as_str().unwrap_or_default())),
                    _ => continue,
                };
                let _ = events.send(event);
            }
        }
    }
}

#[async_trait]
impl Provider for CopilotProvider {
    async fn run(&self, turn: &Prepared, links: Links) -> Reply {
        let failed = |error: String| Reply {
            error: Some(error),
            session_id: turn.settings.session_id.clone(),
            model: turn.settings.model.clone(),
            ..Reply::default()
        };
        let database = match turn_writes::database(&self.chats) {
            Ok(database) => database,
            Err(message) => return failed(message),
        };
        let live = self.chats.live_turns().begin(&turn.ask.turn.process_id);
        let wsl = match self.wsl.find("copilot", &turn.settings.working_directory).await {
            Ok(wsl) => wsl,
            Err(message) => return failed(message),
        };
        let (mut request, mut asked) = match self.request(turn, wsl.clone()) {
            Ok(request) => request,
            Err(message) => return failed(message),
        };
        let computer_home = if turn.settings.computer_use {
            if wsl.is_some() {
                return failed("Computer Use cannot control a Windows desktop from WSL.".into());
            }
            match tempfile::Builder::new().prefix("coc-computer-use-").tempdir() {
                Ok(home) => {
                    let folder = home.path().to_string_lossy().into_owned();
                    asked.env.insert("COPILOT_HOME".into(), folder.clone());
                    asked.warm_key = None;
                    asked.pin = false;
                    request.set("configDirectory", Js::str(folder));
                    Some(home)
                }
                Err(error) => {
                    return failed(format!(
                        "Computer Use configuration could not be isolated: {error}"
                    ))
                }
            }
        } else {
            None
        };
        // While Copilot's terminal shows the chat, it goes on there.
        let chat = &turn.ask.turn.process_id;
        let session = turn.settings.session_id.as_deref().unwrap_or_default();
        let terminal = match self.terminals.of(chat).filter(|_| !turn.settings.computer_use) {
            Some(open) => tokio::select! {
                joined = open.joined(session) => joined,
                () = links.cancel.cancelled() => return failed("Request aborted".into()),
            },
            None => None,
        };
        let said = if turn.settings.computer_use {
            None
        } else {
            self.terminals.messages.take(session, turn.ask.text(), None)
        };
        if said.as_ref().is_some_and(|said| said.starts.is_none()) {
            let joined = JOINED_EARLIER.to_owned();
            return Reply { text: joined, error: None, ..failed(String::new()) };
        }
        let writes = Writes { live: Arc::clone(&live), database };
        let cancel = links.cancel.clone();
        let approve = turn.settings.approve_permissions;
        if let Some(Joined { conn, session }) = terminal {
            // One of its own, from while the terminal was on another session.
            self.clis.evict(chat).await;
            let on = OnTerminal { session, message: said.and_then(|said| said.starts) };
            let (run, mut lines) =
                copilot_request::start(&conn, &self.shared, request, Some(writes), Some(on));
            let messages = Some(self.terminals.messages.clone());
            let reply = Self::follow(&run, &mut lines, links, approve, wsl, messages).await;
            if run.was_stopped() {
                // In the terminal, if not here.
                cancel.cancel();
            }
            return whole(&live, reply.unwrap_or_else(|| failed(ENDED_EARLY.into())));
        }
        let started = loop {
            // From before the look at the account, to miss no change after it.
            let changes = self.clis.accounts().map(ProviderAccounts::changes);
            match (self.clis.acquire(&asked).await, changes) {
                (Err(StartError::Account(found)), Some(changes)) => {
                    // A schedule's run would hold up its next ones.
                    if turn.ask.payload["context"]["scheduleId"].is_string() {
                        return failed(StartError::Account(found).into());
                    }
                    if let Err(message) = self.settle_account(&found, changes, &links).await {
                        return failed(message);
                    }
                }
                (started, _) => break started,
            }
        };
        let cli = match started {
            Ok(cli) => cli,
            // A CLI that cannot start cannot resume either.
            Err(message) if turn.settings.strict_resume && turn.settings.session_id.is_some() => {
                return failed(format!("Session resume failed: {message}"));
            }
            Err(message) => return failed(format!("Copilot SDK error: {message}")),
        };
        let (run, mut lines) =
            copilot_request::start(cli.conn(), &self.shared, request, Some(writes), None);
        let reply = Self::follow(&run, &mut lines, links, approve, wsl, None).await;
        let mut reply = whole(&live, reply.unwrap_or_else(|| failed(ENDED_EARLY.into())));
        if turn.settings.computer_use {
            reply.session_id = None;
        }
        cli.release(reply.error.is_none() && !cancel.is_cancelled()).await;
        drop(computer_home);
        reply
    }

    async fn compact(&self, compaction: &Compaction) -> Result<Js, CompactError> {
        if let Some(open) = self.terminals.of(&compaction.chat) {
            if let Some(Joined { conn, session }) = open.joined(&compaction.session_id).await {
                return Ok(compact_there(&conn, &session, compaction).await?);
            }
        }
        // The chat's own CLI if it still runs, else one for this alone.
        let cli = match self.clis.parked(&compaction.chat) {
            Some(cli) => cli,
            None => self.cli_in(&compaction.working_directory).await?,
        };
        let compacted = compact(cli.conn(), compaction).await;
        cli.release(compacted.is_ok()).await;
        Ok(compacted?)
    }

    async fn rewind(&self, rewind: &Rewind) -> Result<Option<String>, CompactError> {
        // Its CLI would go on with the whole history.
        self.leave(&rewind.chat).await;
        let cli = self.cli_in(&rewind.working_directory).await?;
        let params = vec![("eventId", Js::str(&*rewind.event_id))];
        let session = &rewind.session_id;
        let done = on_session(cli.conn(), session, "session.history.truncate", params).await;
        cli.release(false).await;
        done?;
        Ok(None)
    }

    async fn answer(&self, question: Question, _codex_base_url: &str) -> Result<Answer, String> {
        let limit = question.limit;
        let cli = self.clis.acquire(&CliRequest::default()).await?;
        let questions = self.questions.clone();
        let (mut told, asked) = oneshot::channel();
        // On its own, so that the CLI is released also when nobody waits any more.
        tokio::spawn(async move {
            // The turn ends by the limit itself.
            let deadline = Instant::now() + limit + STUCK;
            let answer = tokio::select! {
                answer = questions.ask_copilot(cli.conn(), &question, Js::Undef, deadline) => answer,
                () = told.closed() => None,
            };
            let _ = told.send(answer);
            cli.release(false).await;
        });
        let late = || format!("Request timed out after {}ms", limit.as_millis());
        asked.await.ok().flatten().ok_or_else(late)?
    }

    async fn terminal(
        &self,
        chat: &str,
        turn: Option<&Prepared>,
        heard: Heard,
    ) -> Result<Option<TerminalApp>, String> {
        // It never joins a CLI that runs: it takes its place.
        let Some(turn) = turn else { return Ok(None) };
        if self.wsl.find("copilot", &turn.settings.working_directory).await?.is_some() {
            return Err("Copilot's terminal can't be opened for a folder in WSL yet.".into());
        }
        let session = turn.settings.session_id.clone().filter(|id| !id.is_empty());
        let session =
            session.ok_or("Send a message first: Copilot has no session for this chat yet.")?;
        let version = self.clis.version().await?;
        let program = terminal::program(&self.home, &version).await?;
        let (request, asked) = self.request(turn, None)?;
        let launch = self.clis.terminal(&asked, &program, &session).await?;
        let held = self.terminals.begin(chat);
        self.clis.evict_idle(chat).await.map_err(|_| {
            "The agent is working where a terminal can't join it. Open the terminal when the reply is done."
        })?;
        let join = Join { request, shared: self.shared.clone() };
        self.terminals.app(held, join, heard, launch).await.map(Some)
    }

    fn has_message(&self, session: &str, text: &str) -> bool {
        self.terminals.messages.is_there(session, text)
    }

    async fn let_go(&self, chat: &str) -> Result<(), String> {
        // The app has left the session when it is on another one.
        let there = self.terminals.of(chat).map(|_| ());
        there.ok_or_else(|| "Copilot's terminal has ended.".to_owned())
    }

    fn hand_over(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        self.terminals.hand_over(from, to, session)
    }

    async fn leave(&self, chat: &str) {
        self.terminals.leave(chat).await;
        self.clis.evict(chat).await;
    }

    async fn leave_many(&self, chats: &[&str]) -> Result<(), String> {
        for key in chats {
            self.terminals.leave(key).await;
            self.clis.evict_idle(key).await?;
        }
        Ok(())
    }

    async fn stop(&self) {
        self.clis.stop().await;
    }
}

#[cfg(test)]
mod tests;
