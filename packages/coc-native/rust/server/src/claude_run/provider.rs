//! Claude as a [`Provider`] of the chat turns the queue runs: it prepares
//! the CLI ([`super::prepare`]), starts the turn in [`Runs`] and answers the
//! permission question (the dangerous-command guard) and the tool inventory. The
//! reply goes into the chat's live turn as it streams ([`crate::turn_writes`]).
//!
//! Where the Claude Code CLI is, and the settings that go with it, is asked for
//! (`claude-cli`). A sandbox in WSL has its CLI in the distribution
//! ([`crate::wsl_agent`]).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use coc_native_core::agent_rules;
use coc_native_core::claude::options::is_screened_shell_tool;
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::ralph::json::Js;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinHandle};
use tokio::time::timeout;

use super::prepare::{self, content, ready, Asker, Cli, Host, Ready};
use super::terminal::{self, Open, Terminals};
use super::turn::Command;
use super::{Handle, Request, Runs};
use crate::agent_git;
use crate::chat_turns::{
    CompactError, Compaction, Event, Heard, Links, Prepared, Provider, Reply, Rewind, Steer,
    TerminalApp,
};
use crate::claude_turns::lock;
use crate::one_shot::{Question, Reply as Answer};
use crate::provider_accounts::{Mismatch, ProviderAccounts};
use crate::rpc::{self, Upstream};
use crate::turn_guard::Guard;
use crate::turn_writes;
use crate::wsl_agent::{host_folder, host_images, WslAgent, WslAgents};

/// Runs prepared chat turns on the Claude Code CLI.
#[derive(Clone)]
pub struct ClaudeProvider {
    runs: Runs,
    node: Upstream,
    wsl: WslAgents,
    terminals: Terminals,
    accounts: Option<ProviderAccounts>,
    /// The processes of stopped turns that still end, by chat.
    endings: Arc<Mutex<HashMap<String, JoinHandle<()>>>>,
}

/// How a try at a turn ended.
enum Tried {
    Done(Reply),
    /// The CLI ended without taking the prompt: nothing ran, so it can be sent again.
    NotTaken(Reply),
    /// The CLI has another account than chats use, and did not get the prompt.
    Account(Mismatch),
}

fn not_run(turn: &Prepared, error: String) -> Reply {
    let session_id = turn.settings.session_id.clone();
    Reply { error: Some(error), session_id, ..Reply::default() }
}

/// The run of a chat's turn in [`Runs`], for the operations on it
/// (`stopTasks` ends the background tasks of a finished reply).
pub fn chat_run(process_id: &str) -> String {
    format!("chat:{process_id}")
}

/// Stops the turn when nobody follows it any more.
pub(super) struct StopOnDrop(pub Handle);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.stop.send_replace(true);
    }
}

/// Permission questions still waiting for the user; dropped with the turn.
#[derive(Default)]
struct Questions(HashMap<u64, AbortHandle>);

impl Questions {
    fn cancel(&mut self, id: u64) {
        if let Some(question) = self.0.remove(&id) {
            question.abort();
        }
    }
}

impl Drop for Questions {
    fn drop(&mut self) {
        for question in self.0.values() {
            question.abort();
        }
    }
}

/// The CLI's `can_use_tool`, asked in ask mode with the guard on: shell calls
/// go through the guard, and nothing else is allowed.
pub(super) async fn permission(guard: &Guard, payload: &Value) -> Value {
    let tool = payload["toolName"].as_str().unwrap_or_default();
    let refused = if is_screened_shell_tool(tool) {
        let command = payload["input"]["command"].as_str().unwrap_or_default();
        guard.check(command).await.err()
    } else {
        Some(format!(
            "{tool} is not permitted in ask mode. Ask the user to switch to autopilot if this \
             tool is required."
        ))
    };
    match refused {
        None => json!({ "behavior": "allow" }),
        Some(message) => json!({ "behavior": "deny", "message": message }),
    }
}

/// The session's tools, from the CLI's `init` frame when it sent one.
fn inventory(frame: Option<&str>, turn: &Prepared) -> Result<Value, String> {
    let now = Js::str(iso_from_millis(now_millis()));
    let answer = match frame.and_then(Js::parse) {
        Some(frame) => {
            let names = turn.tools.iter().flat_map(|tools| &tools.names);
            let coc = names.map(|name| Js::obj(vec![("name", Js::str(name))])).collect();
            agent_rules::run(
                "inventory.claude",
                &Js::obj(vec![
                    ("tools", frame.prop("tools")),
                    ("mcpServers", frame.prop("mcp_servers")),
                    ("cocTools", Js::Arr(coc)),
                    ("capturedAt", now),
                ]),
            )
        }
        None => agent_rules::run(
            "inventory.unavailable",
            &Js::obj(vec![("provider", Js::str("claude")), ("capturedAt", now)]),
        ),
    }?;
    Ok(parsed(&answer.to_json()))
}

fn parsed(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

impl ClaudeProvider {
    pub(crate) fn new(
        runs: Runs,
        node: Upstream,
        wsl: WslAgents,
        accounts: Option<ProviderAccounts>,
    ) -> Self {
        let (terminals, endings) = (Terminals::default(), Arc::default());
        Self { runs, node, wsl, terminals, accounts, endings }
    }

    /// What the account of a new CLI is checked against. Not in WSL, nor for a chat
    /// with a proxy or a sign-in of its own.
    fn checks(&self, turn: &Prepared, request: &Request) -> Option<ProviderAccounts> {
        let set = |name: &str| {
            let mut env = request.launch.env.iter().flatten();
            env.any(|(key, value)| key == name && !value.is_empty())
        };
        let own = turn.settings.environment_variables.as_ref();
        let own = own.is_some_and(|own| own.contains_key("CLAUDE_CONFIG_DIR"));
        let checked = request.wsl.is_none() && !own && !set("ANTHROPIC_BASE_URL");
        self.accounts.clone().filter(|_| checked)
    }

    /// The CLI to run in `folder`, and what runs it in WSL.
    pub(super) async fn cli(&self, folder: &str) -> Result<(Cli, Option<Arc<WslAgent>>), String> {
        let cli = rpc::query_and_wait(&self.node, "claude-cli", &json!({}))
            .await
            .map_err(|error| format!("It is not known where Claude is: {error}"))?;
        let mut cli: Cli = serde_json::from_value(cli)
            .map_err(|error| format!("It is not known where Claude is: {error}"))?;
        if let Some(error) = cli.error.take() {
            return Err(error);
        }
        Ok((cli, self.wsl.find("claude", folder).await?))
    }

    /// The chat's reply as it is written.
    fn writer(&self, turn: &Prepared) -> Result<turn_writes::Reply, String> {
        turn_writes::Reply::of(&turn.ask.turn.process_id, self.runs.chats.as_ref())
    }

    async fn prepare(
        &self,
        turn: &Prepared,
        reply: Option<turn_writes::Reply>,
    ) -> Result<Ready, String> {
        let (cli, wsl) = self.cli(&turn.settings.working_directory).await?;
        let mut turn = turn.clone();
        let chats = self.runs.chats.clone();
        tokio::task::spawn_blocking(move || {
            let settings = &mut turn.settings;
            settings.attachments = host_images(&settings.working_directory, &settings.attachments)?;
            let mut host = Host::this();
            if let Some(chats) = chats.filter(|_| wsl.is_none()) {
                host.add(agent_git::env_of(&chats));
            }
            ready(&turn, &cli, &host, wsl, reply)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// One try at the turn.
    async fn attempt(&self, turn: &Prepared, links: &mut Links) -> Tried {
        let failed = |error: String| Tried::Done(not_run(turn, error));
        let prepared = tokio::select! {
            biased;
            () = links.cancel.cancelled() => return failed("Request aborted".to_owned()),
            prepared = async { self.prepare(turn, Some(self.writer(turn)?)).await } => prepared,
        };
        let Ready { mut request, model } = match prepared {
            Ok(ready) => ready,
            Err(error) => return failed(error),
        };
        request.accounts = self.checks(turn, &request);
        let session_id = request.session_id.clone();
        let (handle, lines) = match self.runs.start(chat_run(&turn.ask.turn.process_id), request) {
            Ok(started) => started,
            Err(error) => return failed(error.message),
        };
        let follow = Follow {
            turn,
            links,
            handle: StopOnDrop(handle),
            questions: Questions::default(),
            reply: Reply { session_id: Some(session_id), model, ..Reply::default() },
        };
        let ending = follow.handle.0.ending.clone();
        let end = follow.run(lines).await;
        if let Some(ending) = lock(&ending).take() {
            lock(&self.endings).insert(turn.ask.turn.process_id.clone(), ending);
        }
        end
    }
}

const OTHER_SETTINGS: &str = "Claude's terminal was opened with another mode, model or effort. Close it to send with these, or change them back.";
const IN_TERMINAL: &str = "The chat is open in Claude's terminal. Close that first.";

impl ClaudeProvider {
    /// Run the turn in the chat's terminal.
    async fn run_there(&self, open: &Arc<Open>, turn: &Prepared, links: &mut Links) -> Reply {
        let ready = async {
            let ready = self.prepare(turn, None).await?;
            if !turn.ask.from_terminal && !open.runs_as(&ready.request.launch.args) {
                return Err(OTHER_SETTINGS.to_owned());
            }
            Ok((ready.model, self.writer(turn)?))
        };
        match ready.await {
            Ok((model, writer)) => {
                // One of its own, from while the terminal was on another session.
                self.runs.close_live(Some(&turn.ask.turn.process_id), None);
                let reply =
                    terminal::run(open, &self.terminals.messages, turn, links, writer).await;
                Reply { model, ..reply }
            }
            Err(error) => not_run(turn, error),
        }
    }

    /// The chat's terminal while it is on `session`.
    fn terminal_on(&self, chat: &str, session: &str) -> Option<Arc<Open>> {
        self.terminals.of(chat).filter(|open| open.is_on(session))
    }
}

#[async_trait]
impl Provider for ClaudeProvider {
    async fn run(&self, turn: &Prepared, mut links: Links) -> Reply {
        let session = turn.settings.session_id.as_deref().unwrap_or_default();
        if let Some(open) = self.terminal_on(&turn.ask.turn.process_id, session) {
            return self.run_there(&open, turn, &mut links).await;
        }
        let mut sent = false;
        loop {
            // From before the look at the account, to miss no change after it.
            let changes = self.accounts.as_ref().map(ProviderAccounts::changes);
            match self.attempt(turn, &mut links).await {
                Tried::Done(reply) => return reply,
                Tried::NotTaken(reply) => {
                    if sent || links.cancel.is_cancelled() {
                        return reply;
                    }
                    sent = true;
                    eprintln!(
                        "[coc-server] Claude ended the turn without taking the prompt; sending it once more"
                    );
                }
                Tried::Account(found) => {
                    let checked = self.accounts.as_ref().zip(changes);
                    let (accounts, changes) = checked.expect("they found it");
                    if let Err(error) = accounts.settle(turn, found, changes, &links).await {
                        return not_run(turn, error);
                    }
                }
            }
        }
    }

    async fn terminal(
        &self,
        chat: &str,
        turn: Option<&Prepared>,
        heard: Heard,
    ) -> Result<Option<TerminalApp>, String> {
        // It never joins a CLI that runs: it takes its place.
        let Some(turn) = turn else { return Ok(None) };
        let settings = &turn.settings;
        if settings.session_id.as_ref().is_none_or(String::is_empty) {
            return Err("Send a message first: Claude has no session for this chat yet.".into());
        }
        let ready = self.prepare(turn, None).await?;
        if ready.request.wsl.is_some() {
            return Err("Claude's terminal can't be opened for a folder in WSL yet.".into());
        }
        self.runs.close_idle(&[chat]).await.map_err(|_| {
            "The agent is working where a terminal can't join it. Open the terminal when the reply is done."
        })?;
        let cwd = host_folder(&settings.working_directory)?;
        self.terminals.app(chat, ready, cwd, heard).await.map(Some)
    }

    fn has_message(&self, session: &str, text: &str) -> bool {
        self.terminals.messages.is_there(session, text)
    }

    async fn let_go(&self, chat: &str) -> Result<(), String> {
        // Claude has left the session when it is on another one.
        let there = self.terminals.of(chat).map(|_| ());
        there.ok_or_else(|| "Claude's terminal has ended.".to_owned())
    }

    fn hand_over(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        self.terminals.hand_over(from, to, session)
    }

    async fn compact(&self, compaction: &Compaction) -> Result<Js, CompactError> {
        if self.terminal_on(&compaction.chat, &compaction.session_id).is_some() {
            return Err(IN_TERMINAL.to_owned().into());
        }
        // Its CLI would go on with the whole history.
        self.runs.close_live(None, Some(&compaction.session_id));
        self.compact_session(compaction).await
    }

    async fn rewind(&self, rewind: &Rewind) -> Result<Option<String>, CompactError> {
        if self.terminals.is_on(&rewind.session_id) {
            return Err(IN_TERMINAL.to_owned().into());
        }
        self.runs.close_live(None, Some(&rewind.session_id));
        let (cli, _) = self.cli(&rewind.working_directory).await?;
        let rewind = rewind.clone();
        let fork = tokio::task::spawn_blocking(move || {
            prepare::rewind(&rewind.session_id, &rewind.event_id, &cli, &Host::this())
        });
        Ok(Some(fork.await.map_err(|error| error.to_string())??))
    }

    async fn answer(&self, question: Question, _codex_base_url: &str) -> Result<Answer, String> {
        let (cli, _) = self.cli("").await?;
        let limit = question.limit;
        let asker = Asker::Turns(&cli);
        let answer = timeout(limit, self.runs.ask_with(&asker, &question)).await;
        let late = |_| Err(format!("Request timed out after {}ms", limit.as_millis()));
        answer.unwrap_or_else(late)
    }

    async fn work_ended(&self, chat: &str) {
        let ending = lock(&self.endings).remove(chat);
        if let Some(ending) = ending {
            let _ = ending.await;
        }
    }

    async fn leave(&self, chat: &str) {
        self.terminals.leave(chat).await;
        self.runs.close_live(Some(chat), None);
    }

    async fn leave_many(&self, chats: &[&str]) -> Result<(), String> {
        for chat in chats {
            self.terminals.leave(chat).await;
        }
        self.runs.close_idle(chats).await
    }

    async fn stop(&self) {
        self.terminals.leave_all().await;
        self.runs.close_live(None, None);
        self.runs.stop_in_wsl().await;
    }
}

/// A started turn, followed to its end.
struct Follow<'a> {
    turn: &'a Prepared,
    links: &'a mut Links,
    handle: StopOnDrop,
    questions: Questions,
    /// The reply so far.
    reply: Reply,
}

impl Follow<'_> {
    async fn run(mut self, mut lines: mpsc::UnboundedReceiver<Value>) -> Tried {
        let (mut stopped, mut steers) = (false, true);
        loop {
            tokio::select! {
                biased;
                () = self.links.cancel.cancelled(), if !stopped => {
                    stopped = true;
                    self.handle.0.stop.send_replace(true);
                }
                steer = self.links.steers.recv(), if steers => match steer {
                    Some(steer) => self.steer(steer).await,
                    None => steers = false,
                },
                Some(answer) = self.links.end_tasks.recv() => {
                    // Dropped when the run is over: that is a no.
                    let _ = self.handle.0.commands.send(Command::StopTasks { answer });
                }
                line = lines.recv() => {
                    let Some(line) = line else {
                        self.reply.error.get_or_insert("Claude ended without a result".into());
                        return Tried::Done(self.reply);
                    };
                    if line["kind"] == "done" {
                        return self.done(&line);
                    }
                    self.line(&line);
                }
            }
        }
    }

    async fn steer(&self, steer: Steer) {
        let Steer { text, attachments, taken } = steer;
        let content = tokio::task::spawn_blocking(move || content(&text, &attachments)).await;
        let sent = match content {
            Ok(content) => {
                self.handle.0.commands.send(Command::Steer { content, answer: taken }).map_err(
                    |unsent| match unsent.0 {
                        Command::Steer { answer, .. } | Command::StopTasks { answer } => answer,
                    },
                )
            }
            Err(_) => Err(taken),
        };
        if let Err(taken) = sent {
            let _ = taken.send(false);
        }
    }

    fn event(&self, event: Event) {
        let _ = self.links.events.send(event);
    }

    fn line(&mut self, line: &Value) {
        let text = |key: &str| line[key].as_str().unwrap_or_default();
        match text("kind") {
            // The CLI is up: the chat's session is the one it was given.
            "account" => {
                self.event(Event::Session(self.reply.session_id.clone().unwrap_or_default()))
            }
            "sessionId" => {
                self.reply.session_id = Some(text("text").to_owned());
                self.event(Event::Session(text("text").to_owned()));
            }
            "chunk" => self.reply.text.push_str(text("text")),
            "usage" => self.event(Event::Usage(line["usage"].clone())),
            "backgroundTasks" => self.event(Event::BackgroundTasks(parsed(text("json")))),
            "compaction" => self.event(Event::Compaction(parsed(text("json")))),
            "ask" => self.ask(line),
            "cancelAsk" => self.questions.cancel(line["id"].as_u64().unwrap_or_default()),
            "log" if matches!(text("level"), "warn" | "error") => {
                eprintln!("[coc-server] {} {}", text("message"), line["fields"]);
            }
            _ => {}
        }
    }

    fn ask(&mut self, line: &Value) {
        let id = line["id"].as_u64().unwrap_or_default();
        let payload = parsed(line["payload"].as_str().unwrap_or_default());
        let out = Arc::clone(&self.handle.0.out);
        if line["type"] == "permission" {
            let guard = self.links.guard.clone();
            let question = tokio::spawn(async move {
                out.answer(id, Ok(permission(&guard, &payload).await));
            });
            self.questions.0.insert(id, question.abort_handle());
            return;
        }
        match inventory(payload["frame"].as_str(), self.turn) {
            Ok(inventory) => {
                self.event(Event::Tools(inventory));
                out.answer(id, Ok(Value::Null));
            }
            Err(error) => out.answer(id, Err(error)),
        }
    }

    fn done(mut self, line: &Value) -> Tried {
        if let Ok(mismatch) = serde_json::from_value(line["mismatch"].clone()) {
            return Tried::Account(mismatch);
        }
        let result = &line["result"];
        let text = |key: &str| result[key].as_str().map(str::to_owned);
        if result["success"] == true {
            self.reply.text = text("response").unwrap_or_default();
            self.reply.usage = text("tokenUsage").map(|usage| parsed(&usage));
            self.reply.user_message_event_id = text("userMessageEventId");
        } else {
            self.reply.error = Some(text("error").unwrap_or_default());
        }
        match line["retry"] == true {
            true => Tried::NotTaken(self.reply),
            false => Tried::Done(self.reply),
        }
    }
}
