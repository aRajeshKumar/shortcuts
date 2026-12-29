//! The [`Runner`] of chat turns, one for every provider.
//!
//! Around a turn the chat is created or marked running, the user's message is
//! stored, and afterwards the chat is named, waiting messages are sent on and
//! schedules are told. The turn itself is prepared, run and stored by the steps of
//! [`crate::chat_turns`], and hands on the events that concern others: the system
//! prompt and effort used, background tasks, the session's tools and sign-ins.
//!
//! [`ChatTurns`] is also how others reach a running turn: to stop it, steer it,
//! end what providers keep for a chat, or shorten the history of its session
//! ([`crate::compaction`]).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::sqlite::{Database, Error};
use coc_native_core::store::process_ops::{begin_session, chat_on_session, get_process_json};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, oneshot, OwnedRwLockReadGuard, RwLock};
use tokio_util::sync::CancellationToken;

use crate::agent_tools::AgentTools;
use crate::chat_database::ChatDatabase;
use crate::chat_scripts::{self, ChatScripts};
use crate::chat_turns::{
    Ask, Event, Heard, Links, Prepared, Prompt, Provider, Reply, Settings, Steer, TerminalApp,
};
use crate::chats::new_chat_id;
use crate::copilot_request::configured_servers;
use crate::one_shot::{OneShots, Question};
use crate::rpc::{self, Upstream};
use crate::shell_scripts::ShellScripts;
use crate::teams_mcp_tokens::TeamsMcpTokens;
use crate::turn_after::{Ended, Naming, TurnAfter};
use crate::turn_end::TurnEnd;
use crate::turn_goal::{self, GoalChecker};
use crate::turn_guard::{Approvals, Guard};
use crate::turn_prompt::TurnPrompt;
use crate::turn_tools::{self, TurnTools};
use crate::turns::{run_task, Outcome, Runner, Turn};
use crate::{compaction, turn_settings, turn_writes};

/// The chat turns that run here.
#[derive(Clone)]
pub struct ChatTurns(Arc<Inner>);

struct Inner {
    chats: ChatDatabase,
    agent_tools: AgentTools,
    prompt: TurnPrompt,
    /// Set once the server has started ([`ChatTurns::runner`]).
    node: OnceLock<(Upstream, Providers)>,
    approvals: Approvals,
    scripts: ShellScripts,
    /// For the skills after a chat.
    models: OneShots,
    /// By chat.
    running: Mutex<HashMap<String, Running>>,
    /// Once this process ends.
    stopping: AtomicBool,
    /// What follows a turn, when that is this process's (`turn_after`).
    after: OnceLock<TurnAfter>,
    /// The chats whose turn has only background work left, as they get there.
    idle: broadcast::Sender<String>,
}

/// The providers whose turns run here, by name.
pub type Providers = Vec<(&'static str, Arc<dyn Provider>)>;

/// How long a stop waits for the turn's end to be stored: scripts that run
/// after a turn may take longer.
const STOP_WAIT: Duration = Duration::from_secs(5);

/// How often a chat whose terminal went on is looked at, until its reply is stored.
const STORED_POLL: Duration = Duration::from_millis(50);

/// How a chat's turn is reached while its task runs.
struct Running {
    cancel: CancellationToken,
    /// Once the provider has it.
    steers: Option<Steers>,
    /// Whether the reply is there and only background work keeps the turn open.
    idle: bool,
    /// Whether the provider was given it.
    provided: bool,
    /// Fires once the turn's end is stored.
    stored: CancellationToken,
}

/// The way for messages into the running turn.
#[derive(Clone)]
struct Steers {
    to_provider: mpsc::UnboundedSender<Steer>,
    end_tasks: mpsc::UnboundedSender<oneshot::Sender<bool>>,
    /// Read for as long as a message is on its way.
    taking: Arc<RwLock<()>>,
    provider: String,
    /// Whether the agent can ask the user (`ask_user`).
    asks: bool,
}

/// A message that a running turn took. The turn does not end before this is
/// dropped, so what is stored until then comes before its reply.
pub struct Taken {
    /// coc's `SteeringBoundary`, when the message had an id.
    pub boundary: Option<Value>,
    _on_its_way: OwnedRwLockReadGuard<()>,
}

/// What a message for a running turn depends on.
pub(crate) struct Joinable {
    pub provider: String,
    pub asks: bool,
    pub idle: bool,
}

/// Takes the chat out of `running` when its task is over.
struct Held<'a> {
    turns: &'a Inner,
    chat: String,
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        self.turns.running().remove(&self.chat);
    }
}

impl Inner {
    fn running(&self) -> MutexGuard<'_, HashMap<String, Running>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn hold(&self, chat: &str, cancel: CancellationToken) -> Held<'_> {
        self.running().insert(
            chat.to_owned(),
            Running {
                cancel,
                steers: None,
                idle: false,
                provided: false,
                stored: CancellationToken::new(),
            },
        );
        Held { turns: self, chat: chat.to_owned() }
    }

    /// What the agent of `chat` has running beside its reply.
    fn work_left(&self, chat: &str, tasks: &Value) {
        let idle =
            tasks["agentIdle"] == true && tasks["backgroundTotalActive"].as_f64() > Some(0.0);
        let mut chats = self.running();
        let Some(running) = chats.get_mut(chat) else { return };
        if idle && !running.idle {
            // An error means that nobody listens.
            let _ = self.idle.send(chat.to_owned());
        }
        running.idle = idle;
    }

    fn providers(&self) -> &[(&'static str, Arc<dyn Provider>)] {
        self.node.get().map_or(&[], |(_, providers)| providers)
    }

    fn provider(&self, name: &str) -> Option<&Arc<dyn Provider>> {
        self.providers().iter().find(|(id, _)| *id == name).map(|(_, provider)| provider)
    }

    /// Signs the turn in to the MCP servers whose account CoC keeps.
    fn mcp_tokens(&self, settings: &Settings) -> TeamsMcpTokens {
        let servers = settings.mcp_servers.clone().unwrap_or_else(|| {
            let home = coc_base::paths::home_dir().unwrap_or_default();
            configured_servers(&settings.working_directory, &home)
        });
        TeamsMcpTokens::new(&self.chats.data_dir().unwrap_or_default(), &servers)
    }

    async fn chat(&self, id: &str) -> Result<Value, String> {
        let (database, id) = (turn_writes::database(&self.chats)?, id.to_owned());
        let read = tokio::task::spawn_blocking(move || get_process_json(&database, &id)).await;
        let chat = read.map_err(|error| error.to_string())?.map_err(|error| error.to_string())?;
        let chat = chat.ok_or("The chat of this turn is gone.")?;
        serde_json::from_str(&chat).map_err(|error| error.to_string())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Begun {
    process_id: String,
    /// The chat's metadata from before this message, which may have changed the
    /// mode and the model. Not given for a new chat.
    metadata: Option<Value>,
    /// When the task was queued, in epoch milliseconds.
    enqueued_at: Option<f64>,
    /// Whether the pages can show a sign-in an MCP server wants.
    sign_ins: bool,
    /// The task's, as they are now.
    payload: String,
    config: String,
}

/// `work` on `database`, off the async threads.
async fn blocking<T: Send + 'static>(
    database: &Database,
    work: impl FnOnce(&Database) -> Result<T, Error> + Send + 'static,
) -> Result<T, String> {
    let database = database.clone();
    let done = tokio::task::spawn_blocking(move || work(&database)).await;
    done.map_err(|error| error.to_string())?.map_err(|error| error.to_string())
}

impl ChatTurns {
    pub fn new(
        chats: ChatDatabase,
        agent_tools: AgentTools,
        prompt: TurnPrompt,
        scripts: ShellScripts,
    ) -> Self {
        Self(Arc::new(Inner {
            chats,
            agent_tools,
            prompt,
            node: OnceLock::new(),
            approvals: Approvals::default(),
            scripts,
            models: OneShots::default(),
            running: Mutex::default(),
            stopping: AtomicBool::default(),
            after: OnceLock::new(),
            idle: broadcast::Sender::new(64),
        }))
    }

    /// End what `provider` keeps ready for the chat's next turn.
    pub(crate) async fn leave(&self, provider: &str, chat: &str) {
        if let Some(provider) = self.0.provider(provider) {
            provider.leave(chat).await;
        }
    }

    /// End what any provider keeps ready for the chat's next turn.
    pub(crate) async fn close(&self, chat: &str) {
        for (_, provider) in self.0.providers() {
            if let Err(error) = provider.leave_many(&[chat]).await {
                eprintln!("[coc-server] could not close a chat's client: {error}");
            }
        }
    }

    /// End only parked clients, refusing if a turn has started meanwhile.
    pub(crate) async fn close_idle(&self, chats: &[String]) -> Result<(), String> {
        if chats.iter().any(|chat| self.is_running(chat)) {
            return Err("A chat in this sandbox is still running".into());
        }
        let ids: Vec<&str> = chats.iter().map(String::as_str).collect();
        let mut errors = Vec::new();
        for (_, provider) in self.0.providers() {
            if let Err(error) = provider.leave_many(&ids).await {
                errors.push(error);
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }

    /// Do what follows each turn here, before the rest of the server hears that it
    /// ended.
    pub fn after_turns(&self, after: TurnAfter) {
        let _ = self.0.after.set(after);
    }

    /// What runs the turns of `providers` for the queue.
    pub fn runner(&self, node: Upstream, providers: Providers) -> Arc<dyn Runner> {
        self.0.node.get_or_init(|| (node.clone(), providers));
        Arc::new(ChatRunner { turns: Arc::clone(&self.0), node })
    }

    /// End what the providers keep running. A turn cut off by it stays a
    /// running one in the database, which the next start settles.
    pub async fn stop(&self) {
        self.0.stopping.store(true, Ordering::SeqCst);
        for (_, provider) in self.0.providers() {
            provider.stop().await;
        }
    }

    /// Whether a turn of `chat` runs here; a stopped one does until it is over.
    pub(crate) fn is_running(&self, chat: &str) -> bool {
        self.0.running().contains_key(chat)
    }

    /// Stop the turn of `chat`. Its end is stored by then, unless that takes
    /// long: what the user sends next comes after the stopped reply.
    pub async fn stop_turn(&self, chat: &str) {
        let stored = self.0.running().get(chat).and_then(|running| {
            running.cancel.cancel();
            running.provided.then(|| running.stored.clone())
        });
        if let Some(stored) = stored {
            let _ = tokio::time::timeout(STOP_WAIT, stored.cancelled()).await;
        }
    }

    /// Compact a chat that does nothing; see [`compaction::run`].
    pub(crate) async fn compact_chat(&self, request: compaction::Request) -> Result<Value, String> {
        let (node, _) = self.0.node.get().ok_or("the server is not ready")?;
        let database = turn_writes::database(&self.0.chats)?;
        compaction::run(&database, node, |name| self.provider(name), request).await
    }

    /// The own terminal of the agent of `chat`, a chat of `repo`, on the chat's
    /// session. Each message written there is told to `heard`.
    pub(crate) async fn terminal(
        &self,
        repo: &str,
        chat: &str,
        heard: Heard,
    ) -> Result<TerminalApp, String> {
        let (node, _) = self.0.node.get().ok_or("The CoC server is still starting.")?;
        let stored = self.0.chat(chat).await?;
        if stored["metadata"]["workspaceId"] != repo {
            return Err("The chat belongs to a different workspace.".into());
        }
        let no_session = "Send a message first: the agent has no session for this chat yet.";
        let (name, _) = turn_settings::chat_session(&stored)?.ok_or(no_session)?;
        let provider = self.0.provider(&name).ok_or("The chat's agent does not run here.")?;
        if let Some(app) = provider.terminal(chat, None, heard.clone()).await? {
            return Ok(app);
        }
        if self.is_running(chat) {
            return Err("The agent is working where a terminal can't join it. Open the terminal when the reply is done.".into());
        }
        let turn = Turn {
            queue: 0,
            task_id: format!("terminal-{chat}"),
            attempt: 1,
            process_id: chat.to_owned(),
            repo_id: repo.to_owned(),
            root_path: String::new(),
            task_type: "chat".into(),
            kind: "chat".into(),
            provider: name,
            timeout_ms: None,
            payload: json!({
                "kind": "chat", "prompt": "", "processId": chat, "mode": stored["metadata"]["mode"],
            })
            .to_string(),
            config: "{}".into(),
        };
        let mut ask = Ask::new(turn, stored)?;
        ask.from_terminal = true;
        let settings = turn_settings::resolve(node, &self.0.chats, &ask).await?;
        if !settings.terminal {
            return Err("Agent terminals are turned off in Admin settings.".into());
        }
        let runner = ChatRunner { turns: Arc::clone(&self.0), node: node.clone() };
        let stop = CancellationToken::new();
        // The tools stay offered to the agent, and answer once a turn runs.
        let Ready { turn, tools } = runner.prepare(&ask, settings, &stop).await?;
        let app = provider.terminal(chat, Some(&turn), heard).await;
        tools.end().await;
        app?.ok_or_else(|| "The agent's process has ended.".to_owned())
    }

    /// The chat of `session`, which the terminal of `chat` is on now: `chat` itself,
    /// the one that has the session, or a new one like `chat` that begins with
    /// `text`. Another one has the agent's process and the terminal from now on,
    /// and `chat` a process of its own from its next turn on. Whoever calls keeps
    /// other terminals of `chat` from opening meanwhile.
    pub(crate) async fn chat_of_session(
        &self,
        chat: &str,
        session: &str,
        text: &str,
    ) -> Result<String, String> {
        let (name, own) = turn_settings::chat_session(&self.0.chat(chat).await?)?
            .ok_or("The chat has no session any more.")?;
        if own == session {
            return Ok(chat.to_owned());
        }
        let provider = self.0.provider(&name).ok_or("The chat's agent does not run here.")?;
        let (node, _) = self.0.node.get().ok_or("The CoC server is still starting.")?;
        let database = turn_writes::database(&self.0.chats)?;
        let (of, from) = (session.to_owned(), chat.to_owned());
        let known = blocking(&database, move |database| chat_on_session(database, &from, &of));
        let known = known.await?;
        let change = if known.is_some() { "updated" } else { "added" };
        let to = known.clone().unwrap_or_else(|| new_chat_id(now_millis()));
        // Until the chat's last reply is stored.
        loop {
            while self.is_running(chat) || self.is_running(&to) {
                tokio::time::sleep(STORED_POLL).await;
            }
            provider.leave(&to).await;
            provider.let_go(chat).await?;
            let running = self.0.running();
            // A message of a chat's own may have begun a turn meanwhile.
            if !running.contains_key(chat) && !running.contains_key(&to) {
                provider.hand_over(chat, &to, session)?;
                self.0.agent_tools.hand_over(chat, &to);
                break;
            }
        }
        if known.is_none() {
            let (from, new) = (chat.to_owned(), to.clone());
            let (session, text) = (session.to_owned(), text.to_owned());
            let now = iso_from_millis(now_millis());
            let begin = move |database: &Database| {
                begin_session(database, &from, &new, &session, &text, &now)
            };
            blocking(&database, begin).await?;
        }
        rpc::send_event(node, "chat-changed", &json!({ "chatId": to, "change": change })).await;
        Ok(to)
    }

    /// What runs the turns of the provider `name`, when they run here.
    pub(crate) fn provider(&self, name: &str) -> Option<Arc<dyn Provider>> {
        self.0.provider(name).cloned()
    }

    /// Give the next message that waits in `chat` its turn in `queue`, when
    /// what follows a turn is this process's.
    pub(crate) async fn hand_on(&self, queue: u64, chat: &str) {
        if let (Some(after), Some((node, _))) = (self.0.after.get(), self.0.node.get()) {
            after.hand_on(node, queue, chat).await;
        }
    }

    /// Give messages that wait in `chat` their turn, now that its task in
    /// `queue` is over.
    pub(crate) async fn take_up(&self, queue: u64, chat: &str) {
        if let (Some(after), Some((node, _))) = (self.0.after.get(), self.0.node.get()) {
            after.take_up(node, queue, chat).await;
        }
    }

    /// Whether the task of `chat` runs here, with or without its provider yet.
    pub(crate) fn runs(&self, chat: &str) -> bool {
        self.0.running().contains_key(chat)
    }

    /// The chats whose tasks run here.
    pub(crate) fn chats(&self) -> Vec<String> {
        self.0.running().keys().cloned().collect()
    }

    /// What the running turn of `chat` is, once it can take messages.
    pub(crate) fn joinable(&self, chat: &str) -> Option<Joinable> {
        let running = self.0.running();
        let running = running.get(chat)?;
        let steers = running.steers.as_ref()?;
        Some(Joinable { provider: steers.provider.clone(), asks: steers.asks, idle: running.idle })
    }

    /// Hear of each chat whose turn has only background work left.
    pub(crate) fn idle(&self) -> broadcast::Receiver<String> {
        self.0.idle.subscribe()
    }

    /// End the background tasks of `chat` when only they keep its turn open;
    /// the turn then ends well. Whether it did.
    pub(crate) async fn end_tasks(&self, chat: &str) -> bool {
        let steers = match self.0.running().get(chat) {
            Some(running) if running.idle => running.steers.clone(),
            _ => None,
        };
        let Some(steers) = steers else { return false };
        let (ended, answer) = oneshot::channel();
        steers.end_tasks.send(ended).is_ok() && answer.await.unwrap_or(false)
    }

    /// Give the running turn of `chat` a message; `None` when it does not take
    /// it. With an `id` the reply shows where it came.
    pub async fn steer(
        &self,
        chat: &str,
        id: Option<&str>,
        text: String,
        attachments: Vec<Value>,
    ) -> Option<Taken> {
        let steers = self.0.running().get(chat).and_then(|running| running.steers.clone())?;
        let live = self.0.chats.live_turns().get(chat)?;
        // Where the message goes in the reply is noted before the provider has
        // it: text can follow at once.
        let _on_its_way = steers.taking.read_owned().await;
        let place = match id {
            Some(id) => Some(live.steer(id)?),
            None => None,
        };
        let (taken, answer) = oneshot::channel();
        let sent = steers.to_provider.send(Steer { text, attachments, taken });
        let taken = sent.is_ok() && answer.await.unwrap_or(false);
        let Some(place) = place else {
            return taken.then_some(Taken { boundary: None, _on_its_way });
        };
        let boundary = place.settle(taken)?;
        if let Ok(database) = turn_writes::database(&self.0.chats) {
            let _ = live.flush(database, true).await;
        }
        Some(Taken { boundary: Some(boundary), _on_its_way })
    }
}

/// Checks a goal with the chat's own provider and model.
struct ChatModel<'a> {
    turns: &'a Inner,
    settings: &'a Settings,
}

#[async_trait]
impl GoalChecker for ChatModel<'_> {
    async fn check(&self, prompt: &str) -> Result<String, String> {
        let provider = self.turns.provider(&self.settings.provider);
        let provider = provider.ok_or("the chat's provider does not run here")?;
        let question = Question {
            prompt: prompt.to_owned(),
            model: self.settings.model.clone(),
            limit: Duration::from_millis(turn_goal::CHECK_TIMEOUT_MS),
            ..Question::default()
        };
        let answer = provider.answer(question, &self.settings.codex_base_url).await?;
        Ok(answer.text)
    }
}

struct ChatRunner {
    turns: Arc<Inner>,
    node: Upstream,
}

/// A turn's steps up to its provider.
struct Ready {
    turn: Prepared,
    /// Ends the tools when dropped.
    tools: TurnTools,
}

#[async_trait]
impl Runner for ChatRunner {
    fn takes(&self, turn: &Turn) -> bool {
        matches!(turn.kind.as_str(), "chat" | "compact")
    }

    async fn run(&self, turn: Turn, cancel: CancellationToken) -> Outcome {
        // Before the rest of the server knows of the turn, so that a stop always
        // finds it.
        let stop = cancel.child_token();
        let _held = self.turns.hold(&turn.process_id, stop.clone());
        let nobody = Providers::new();
        let providers = self.turns.node.get().map_or(&nobody, |(_, providers)| providers);
        run_task(&self.node, &turn, providers, |begun: Begun| {
            let payload = begun.payload.clone();
            let (turn, stop) = (&turn, &stop);
            async move {
                let end = self.turn(turn, begun, stop).await;
                if let Some(running) = self.turns.running().get(&turn.process_id) {
                    running.stored.cancel();
                }
                for (_, provider) in providers {
                    provider.work_ended(&turn.process_id).await;
                }
                if let Some(after) = self.turns.after.get() {
                    let stopped = stop.is_cancelled();
                    let ended = Ended { payload: &payload, stopped, end: &end };
                    after.after_turn(&self.node, turn, ended).await;
                }
                end
            }
        })
        .await
    }
}

impl ChatRunner {
    /// Run a turn. The answer is what the queue takes as its end: `outcome`, and
    /// `message` or `response`.
    async fn turn(&self, task: &Turn, begun: Begun, stop: &CancellationToken) -> Value {
        let (sign_ins, enqueued_at) = (begun.sign_ins, begun.enqueued_at);
        let ask = match self.ask(task, begun).await {
            Ok(ask) => ask,
            // The chat says so.
            Err(message) => return json!({ "outcome": "failed", "message": message }),
        };
        let mut end = TurnEnd::begin(&self.turns.chats, &self.node, &ask, enqueued_at).await;
        if let Some(message) = end.failed() {
            let reply = failed(message.to_owned());
            return self.finish(task, end, None, None, reply, stop).await;
        }
        let live = Arc::clone(end.live());
        let scripts = ChatScripts {
            ask: &ask,
            live: &live,
            node: &self.node,
            scripts: &self.turns.scripts,
            models: &self.turns.models,
            stop,
        };
        if !chat_scripts::any(&ask) {
            let (settings, prompt, reply) = self.answer(task, &ask, &end, sign_ins, stop).await;
            return self.finish(task, end, settings.as_ref(), prompt.as_ref(), reply, stop).await;
        }
        if let Err(message) = scripts.before().await {
            scripts.after().await;
            end.skip();
            return self.finish(task, end, None, None, failed(message), stop).await;
        }
        live.set_waiting(false);
        let began = now_millis();
        let (settings, prompt, reply) = self.answer(task, &ask, &end, sign_ins, stop).await;
        end.ran_within(began, now_millis());
        scripts.after().await;
        scripts.actions_after(&reply, &end.response(&reply)).await;
        self.finish(task, end, settings.as_ref(), prompt.as_ref(), reply, stop).await
    }

    /// Prepare the turn and have its provider answer: the settings and prompt
    /// it came to, and the reply.
    async fn answer(
        &self,
        task: &Turn,
        ask: &Ask,
        end: &TurnEnd,
        sign_ins: bool,
        stop: &CancellationToken,
    ) -> (Option<Settings>, Option<Prompt>, Reply) {
        let settings = match turn_settings::resolve(&self.node, &self.turns.chats, ask).await {
            Ok(settings) => Settings { sign_ins, ..settings },
            Err(message) => return (None, None, failed(message)),
        };
        let Ready { turn, tools } = match self.prepare(ask, settings.clone(), stop).await {
            Ok(ready) => ready,
            Err(message) => return (Some(settings), None, failed(message)),
        };
        let mut prepared = json!({
            "kind": "prepared",
            "systemPrompt": turn.prompt.system_message.as_ref().map(|message| &message["content"]),
        });
        if let Some(effort) = &turn.settings.chat_effort {
            prepared["chatEffort"] = json!(effort);
        }
        self.tell(task, prepared).await;
        let (tools, over) = (&tools, CancellationToken::new());
        let answering = async {
            let reply = match turn_goal::parse_command(turn.ask.text()) {
                None => self.provide(end, &turn, tools, stop).await,
                Some(condition) => {
                    let checker = ChatModel { turns: &self.turns, settings: &turn.settings };
                    end.goal(&turn, &condition, &checker, stop, |round| async move {
                        self.provide(end, &round, tools, stop).await
                    })
                    .await
                }
            };
            if reply.error.is_none() && !stop.is_cancelled() {
                tools.answered();
            } else {
                tools.end().await;
            }
            over.cancel();
            reply
        };
        // A stop takes the turn's open cards off the chat at once, however long
        // the agent takes to end.
        let ending = async {
            tokio::select! {
                () = stop.cancelled() => tools.end().await,
                () = over.cancelled() => {}
            }
        };
        let (reply, ()) = tokio::join!(answering, ending);
        (Some(turn.settings), Some(turn.prompt), reply)
    }

    async fn ask(&self, task: &Turn, begun: Begun) -> Result<Ask, String> {
        let mut chat = self.turns.chat(&begun.process_id).await?;
        if let Some(metadata) = begun.metadata {
            chat["metadata"] = metadata;
        }
        let turn = Turn {
            process_id: begun.process_id,
            payload: begun.payload,
            config: begun.config,
            ..task.clone()
        };
        let mut ask = Ask::new(turn, chat)?;
        ask.turn.provider = ask.payload["provider"].as_str().unwrap_or_default().to_owned();
        ask.from_terminal =
            turn_settings::chat_session(&ask.chat)?.is_some_and(|(provider, session)| {
                let provider = self.turns.provider(&provider);
                provider.is_some_and(|provider| provider.has_message(&session, ask.text()))
            });
        Ok(ask)
    }

    async fn prepare(
        &self,
        ask: &Ask,
        settings: Settings,
        stop: &CancellationToken,
    ) -> Result<Ready, String> {
        let agent_tools = &self.turns.agent_tools;
        let tools = turn_tools::open(&self.node, agent_tools, ask, &settings, stop).await?;
        let mut prompt = match ask.from_terminal {
            true => self.turns.prompt.unsaid(ask, &settings).await?,
            false => self.turns.prompt.prompt(ask, &settings, &tools.told).await?,
        };
        prompt.coc_tools.clone_from(&tools.told.names);
        let turn = Prepared { ask: ask.clone(), settings, prompt, tools: tools.tools.clone() };
        Ok(Ready { turn, tools })
    }

    /// The provider's part, with its events told to who keeps them, in order.
    async fn provide(
        &self,
        end: &TurnEnd,
        turn: &Prepared,
        tools: &TurnTools,
        stop: &CancellationToken,
    ) -> Reply {
        let chat = &turn.ask.turn.process_id;
        let Some(provider) = self.turns.provider(&turn.settings.provider) else {
            return failed(format!("coc-server does not run {} turns.", turn.settings.provider));
        };
        let (events, mut reported) = mpsc::unbounded_channel();
        let (to_provider, steers) = mpsc::unbounded_channel();
        let (end_tasks, tasks_to_end) = mpsc::unbounded_channel();
        let taking = Arc::<RwLock<()>>::default();
        if let Some(running) = self.turns.running().get_mut(chat) {
            running.steers = Some(Steers {
                to_provider,
                end_tasks,
                taking: Arc::clone(&taking),
                provider: turn.settings.provider.clone(),
                asks: tools.told.has("ask_user"),
            });
            running.provided = true;
        }
        let links = Links {
            events: events.clone(),
            steers,
            end_tasks: tasks_to_end,
            cancel: stop.clone(),
            guard: Guard {
                enabled: turn.settings.guard_commands,
                chat: chat.clone(),
                approvals: self.turns.approvals.clone(),
                approver: tools.approver.clone(),
                events,
                stop: stop.clone(),
            },
            mcp_tokens: Arc::new(self.turns.mcp_tokens(&turn.settings)),
        };
        let mut run = std::pin::pin!(provider.run(turn, links));
        let reply = loop {
            tokio::select! {
                biased;
                Some(event) = reported.recv() => self.report(end, turn, event).await,
                reply = &mut run => break reply,
            }
        };
        if let Some(running) = self.turns.running().get_mut(chat) {
            running.steers = None;
        }
        while let Ok(event) = reported.try_recv() {
            self.report(end, turn, event).await;
        }
        // A message the turn took comes before the reply in the chat.
        drop(taking.write().await);
        reply
    }

    async fn report(&self, end: &TurnEnd, turn: &Prepared, event: Event) {
        let (kind, value) = match event {
            Event::BackgroundTasks(tasks) => {
                // Stored before anyone hears that the reply is there.
                end.event(turn, Event::BackgroundTasks(tasks.clone())).await;
                self.turns.work_left(&turn.ask.turn.process_id, &tasks);
                ("backgroundTasks", tasks)
            }
            Event::Tools(tools) => ("tools", tools),
            Event::SignIn(server) => ("signIn", server),
            event => return end.event(turn, event).await,
        };
        self.tell(&turn.ask.turn, json!({ "kind": kind, "value": value })).await;
    }

    /// Tell the rest of the server something it keeps. A turn does not fail over it.
    async fn tell(&self, task: &Turn, event: Value) {
        let body = json!({ "task": task.task_id, "event": event });
        if let Err(error) = rpc::query(&self.node, "turn-event", &body).await {
            eprintln!("[coc-server] an event of a turn was not taken: {error}");
        }
    }

    async fn finish(
        &self,
        task: &Turn,
        end: TurnEnd,
        settings: Option<&Settings>,
        prompt: Option<&Prompt>,
        reply: Reply,
        stop: &CancellationToken,
    ) -> Value {
        if self.turns.stopping.load(Ordering::SeqCst) && !stop.is_cancelled() {
            // The turn was cut off, also when its agent ended it in order.
            return std::future::pending().await;
        }
        let (response, session) = (reply.text.clone(), reply.session_id.clone());
        let ended = end.end(settings, prompt, reply, stop.is_cancelled()).await;
        // Once its turn is stored, also after a failed or stopped one.
        if let Some(after) = self.turns.after.get() {
            let naming = Naming {
                provider: settings.map(|s| s.provider.clone()).unwrap_or_default(),
                codex_base_url: settings.map(|s| s.codex_base_url.clone()).unwrap_or_default(),
                environment: settings.and_then(|s| s.environment_variables.clone()),
            };
            let providers = self.turns.providers().to_vec();
            after.name_chat(&self.node, &task.process_id, providers, naming);
        }
        match ended {
            Outcome::Done(_) => {
                json!({ "outcome": "done", "response": response, "sessionId": session })
            }
            Outcome::Cancelled => json!({ "outcome": "cancelled", "response": response }),
            Outcome::Failed(message) => json!({ "outcome": "failed", "message": message }),
        }
    }
}

fn failed(message: String) -> Reply {
    Reply { error: Some(message), ..Reply::default() }
}
