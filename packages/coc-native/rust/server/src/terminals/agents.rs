//! An agent's own terminal beside its chat ([`ChatTurns::terminal`]), one per
//! chat: every page that opens it sees the same one. It ends with its program,
//! when a page closes it, and [`UNWATCHED`] after the last page has left. One that
//! runs the chat's turns itself (Copilot's) ends no reply: it stays until that is done.
//! Nothing of it is saved. What a person writes there is sent to the chat. Once
//! they write in another session of the agent (`/new`), the terminal is the one of
//! that session's chat, and the pages are told (`terminal-chat`).

use std::collections::HashSet;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use bytes::Bytes;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::sign_ins::Ended;
use super::{attach, error, reply, size, Program, State, Terminals, INHERITED_VARS};
use crate::chat_delivery::ChatLocks;
use crate::chat_runner::ChatTurns;
use crate::chat_turns::{Heard, Keys, TerminalApp, Written};
use crate::services::chat_service::SEND_MESSAGE;
use crate::services::{Answer, Codec, Registry};
use coc_native_core::terminal_sessions::TerminalRegistry;

pub(super) const SOCKET_PATH: &str = "/ws/chat-terminal";
/// How long one runs that no page shows.
const UNWATCHED: Duration = Duration::from_secs(5 * 60);
/// How often a terminal that no page shows is asked whether its reply is done.
const WORKING_POLL: Duration = Duration::from_secs(1);

/// What the agents' terminals are opened with.
#[derive(Default)]
pub(super) struct Agents {
    turns: OnceLock<ChatTurns>,
    served: OnceLock<Arc<OnceLock<Registry>>>,
    /// Held while a chat's terminal is opened.
    opening: ChatLocks,
}

/// The program of a session.
pub(super) struct App {
    chat: String,
    /// Counts the times a page came or left.
    pub(super) visits: u64,
    /// It runs the chat's turns.
    runs_turns: bool,
    /// Why it had to end, for the page.
    pub(super) end_reason: Option<String>,
    /// A sign-in that waits for its end.
    over: Option<oneshot::Sender<Ended>>,
    _held: Box<dyn Send>,
}

impl App {
    pub(super) fn of_sign_in(over: oneshot::Sender<Ended>) -> Self {
        Self {
            chat: String::new(),
            visits: 0,
            runs_turns: false,
            end_reason: None,
            over: Some(over),
            _held: Box::new(()),
        }
    }

    /// The program ended, `done` or not; `said`: what it wrote, unless someone closed
    /// its terminal.
    pub(super) fn is_over(&mut self, done: bool, said: Option<(String, bool)>) {
        if let Some(over) = self.over.take() {
            let (done, (said, _)) = (done && said.is_some(), said.unwrap_or_default());
            let _ = over.send(Ended { done, said });
        }
    }
}

impl Agents {
    /// Send the chat what a person wrote in its terminal; whether it has it.
    async fn send(&self, repo: &str, chat: &str, Written { name, text, .. }: &Written) -> bool {
        let send = self.served.get().and_then(|served| served.get()?.handler(SEND_MESSAGE));
        let Some(send) = send else { return false };
        let body = json!({
            "chatId": chat,
            "workspaceId": repo,
            "text": text,
            "delivery": "DELIVERY_MODE_STEER",
            "idempotencyKey": format!("terminal-{name}"),
            "deliveryOnly": true,
        });
        match send(Codec::Json, Bytes::from(body.to_string())).await {
            Answer::Message(_) => true,
            Answer::Error(error) => {
                eprintln!(
                    "[coc-server] chat {chat} did not take a message of its terminal: {error:?}"
                );
                false
            }
        }
    }
}

/// A folder for what an agent's terminal app is given, tokens too: only this user can
/// open it. Deleted when dropped.
pub(crate) fn private_folder(prefix: &str) -> std::io::Result<tempfile::TempDir> {
    let mut folder = tempfile::Builder::new();
    folder.prefix(prefix);
    #[cfg(unix)]
    folder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
    folder.tempdir()
}

/// The program as a terminal of a page runs it.
fn program(app: TerminalApp) -> (Program, Box<dyn Send>, Option<oneshot::Receiver<String>>) {
    let TerminalApp { command, args, mut env, cwd, held, end, .. } = app;
    if !cfg!(windows) {
        let own = |name: &str| INHERITED_VARS.contains(&name) || ["PWD", "TERM"].contains(&name);
        env.retain(|(name, _)| !own(name));
        env.push(("PWD".into(), cwd.clone()));
        env.push(("TERM".into(), "xterm-256color".into()));
    }
    env.retain(|(name, _)| name != "COLORTERM");
    env.push(("COLORTERM".into(), "truecolor".into()));
    (Program { file: command, args, cwd, env }, held, end)
}

/// The session of the terminal that runs for `chat`.
fn running(state: &State, chat: &str) -> Option<String> {
    let registry = state.registry.as_ref()?;
    let mut apps = state.apps.iter().filter(|(_, app)| app.chat == chat);
    apps.find(|(id, _)| registry.get(id).is_some()).map(|(id, _)| id.clone())
}

/// Where the messages of one terminal go.
struct Writer {
    terminals: Terminals,
    agents: Arc<Agents>,
    repo: String,
    /// The chat the terminal is beside.
    chat: tokio::sync::Mutex<String>,
}

impl Writer {
    /// Send the message to the chat of its session.
    async fn send(&self, written: &Written) -> bool {
        let mut chat = self.chat.lock().await;
        let Some(turns) = self.agents.turns.get() else { return false };
        let to = {
            let (_opening, _) = self.agents.opening.hold(&chat).await;
            let to = turns.chat_of_session(&chat, &written.session, &written.text).await;
            if let Some(to) = to.as_ref().ok().filter(|to| **to != *chat) {
                self.terminals.now_of(&self.repo, &chat, to);
            }
            to
        };
        match to {
            Ok(to) => *chat = to,
            Err(error) => {
                eprintln!("[coc-server] chat {chat}: its terminal's session has no chat: {error}");
                return false;
            }
        }
        self.agents.send(&self.repo, &chat, written).await
    }
}

impl Terminals {
    /// Presses keys in the terminal `id`.
    fn keys(&self, id: &str) -> Keys {
        let (terminals, id) = (self.clone(), id.to_owned());
        Arc::new(move |keys| {
            terminals.live(&id).is_some_and(|pty| pty.write(keys.as_bytes()).is_ok())
        })
    }

    /// The terminal of the chat `from` is the one of `to` now.
    fn now_of(&self, repo: &str, from: &str, to: &str) {
        let mut state = self.state();
        let Some(id) = running(&state, from) else { return };
        if let Some(app) = state.apps.get_mut(&id) {
            to.clone_into(&mut app.chat);
        }
        let moved = json!({
            "type": "terminal-chat", "sessionId": id, "workspaceId": repo, "chatId": to,
        });
        state.tell(&id, &moved);
    }

    pub fn of_agents() -> Self {
        Self { agents: Some(Arc::default()), ..Self::default() }
    }

    /// The chats' turns, and what takes messages.
    pub fn run_agents(&self, turns: &ChatTurns, served: &Arc<OnceLock<Registry>>) {
        if let Some(agents) = &self.agents {
            let _ = agents.turns.set(turns.clone());
            let _ = agents.served.set(Arc::clone(served));
        }
    }

    /// Show `client` the terminal of `chat`, started if none runs.
    pub(super) async fn open_agent(self, client: u64, repo: String, chat: String, asked: Value) {
        let Some(agents) = self.agents.clone() else { return };
        let (_opening, _) = agents.opening.hold(&chat).await;
        let show = |state: &mut State, id: &str, replay| {
            if let Some(app) = state.apps.get_mut(id) {
                app.visits += 1;
            }
            attach(state, client, id, replay);
        };
        {
            let mut state = self.state();
            if let Some(id) = running(&state, &chat) {
                return show(&mut state, &id, true);
            }
        }
        let started = async {
            let size = size(&asked, true)?;
            let turns = agents.turns.get().ok_or("The CoC server is still starting.")?;
            let writer = Arc::new(Writer {
                terminals: self.clone(),
                agents: Arc::clone(&agents),
                repo: repo.clone(),
                chat: tokio::sync::Mutex::new(chat.clone()),
            });
            let heard: Heard = Arc::new(move |written| {
                let writer = Arc::clone(&writer);
                Box::pin(async move { writer.send(&written).await })
            });
            let mut app = turns.terminal(&repo, &chat, heard).await?;
            let keys = app.keys.take();
            let (program, held, end) = program(app);
            let mut state = self.state();
            state.registry.get_or_insert_with(|| TerminalRegistry::new(None, None, None));
            let id = self.start(&mut state, &repo, program, size)?;
            let runs_turns = end.is_some();
            let app = App {
                chat: chat.clone(),
                visits: 0,
                runs_turns,
                end_reason: None,
                over: None,
                _held: held,
            };
            state.apps.insert(id.clone(), app);
            if let Some(keys) = keys {
                let _ = keys.send(self.keys(&id));
            }
            show(&mut state, &id, false);
            if let Some(end) = end {
                tokio::spawn(self.clone().end_when_told(id, end));
            }
            Ok::<_, String>(())
        };
        if let Err(message) = started.await {
            reply(&self.state(), client, &error(None, &message));
        }
    }

    /// A page that showed these sessions is gone.
    pub(super) fn left_agents(&self, sessions: HashSet<String>) {
        for id in sessions {
            let visits = match self.state().apps.get_mut(&id) {
                Some(app) => {
                    app.visits += 1;
                    app.visits
                }
                None => continue,
            };
            tokio::spawn(self.clone().end_unwatched(id, visits, UNWATCHED));
        }
    }

    /// End the terminal once its agent says so.
    async fn end_when_told(self, id: String, end: oneshot::Receiver<String>) {
        let Ok(reason) = end.await else { return };
        if !reason.is_empty() {
            if let Some(app) = self.state().apps.get_mut(&id) {
                app.end_reason = Some(reason);
            }
        }
        let _ = tokio::task::spawn_blocking(move || self.destroy(&id)).await;
    }

    /// End a terminal `after` a while, unless a page came since its visit `visits`.
    async fn end_unwatched(self, id: String, visits: u64, after: Duration) {
        tokio::time::sleep(after).await;
        loop {
            let working = {
                let state = self.state();
                let shown = state.clients.values().any(|client| client.sessions.contains(&id));
                match state.apps.get(&id) {
                    Some(app) if !shown && app.visits == visits => self.works(app),
                    _ => return,
                }
            };
            if !working {
                break;
            }
            tokio::time::sleep(WORKING_POLL).await;
        }
        let _ = tokio::task::spawn_blocking(move || self.destroy(&id)).await;
    }

    /// Whether the terminal writes a reply of its chat.
    fn works(&self, app: &App) -> bool {
        let turns = self.agents.as_ref().and_then(|agents| agents.turns.get());
        app.runs_turns && turns.is_some_and(|turns| turns.runs(&app.chat))
    }

    /// A page closed the terminal, which is not ended yet if it writes a reply.
    /// Whether that is so.
    pub(super) fn closed_agent(&self, client: u64, id: &str) -> bool {
        let mut state = self.state();
        let Some(app) = state.apps.get_mut(id) else { return false };
        if !self.works(app) {
            return false;
        }
        app.visits += 1;
        let visits = app.visits;
        if let Some(client) = state.clients.get_mut(&client) {
            client.sessions.remove(id);
        }
        tokio::spawn(self.clone().end_unwatched(id.to_owned(), visits, Duration::ZERO));
        true
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    struct Tell(std::sync::mpsc::Sender<()>);

    impl Drop for Tell {
        fn drop(&mut self) {
            let _ = self.0.send(());
        }
    }

    /// A terminal of the chat `chat` that runs `script`, and what tells that it let
    /// go of the agent.
    fn open(terminals: &Terminals, script: &str) -> (String, std::sync::mpsc::Receiver<()>) {
        let (told, gone) = std::sync::mpsc::channel();
        let app = TerminalApp {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            env: vec![("PATH".into(), std::env::var("PATH").unwrap()), ("TERM".into(), "x".into())],
            cwd: "/".into(),
            held: Box::new(Tell(told)),
            end: None,
            keys: None,
        };
        let (program, held, _) = program(app);
        assert!(program.env.contains(&("TERM".into(), "xterm-256color".into())));
        let mut state = terminals.state();
        state.registry.get_or_insert_with(|| TerminalRegistry::new(None, None, None));
        let id = terminals.start(&mut state, "ws", program, (80, 24)).unwrap();
        state.apps.insert(
            id.clone(),
            App {
                chat: "chat".into(),
                visits: 0,
                runs_turns: false,
                end_reason: None,
                over: None,
                _held: held,
            },
        );
        (id, gone)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_terminal_that_ends_is_forgotten_and_lets_go_of_the_agent() {
        let terminals = Terminals::of_agents();
        let (_, gone) = open(&terminals, "read x");
        assert!(running(&terminals.state(), "other").is_none());
        let id = running(&terminals.state(), "chat").expect("it runs");
        gone.try_recv().unwrap_err();
        let ending = terminals.clone();
        tokio::task::spawn_blocking(move || ending.destroy(&id)).await.unwrap();
        gone.recv_timeout(Duration::from_secs(20)).unwrap();
        assert!(running(&terminals.state(), "chat").is_none());

        let (_, gone) = open(&terminals, "exit 3");
        gone.recv_timeout(Duration::from_secs(20)).unwrap();
        assert!(running(&terminals.state(), "chat").is_none());
    }

    #[tokio::test]
    async fn an_agent_that_ends_its_terminal_says_why() {
        let terminals = Terminals::of_agents();
        let (id, gone) = open(&terminals, "read x");
        let (send, mut told) = tokio::sync::mpsc::unbounded_channel();
        let page = super::super::Client { send, sessions: [id.clone()].into() };
        terminals.state().clients.insert(1, page);
        let (end, ended) = oneshot::channel();
        end.send("It was refused.".to_owned()).unwrap();
        terminals.clone().end_when_told(id.clone(), ended).await;
        gone.recv_timeout(Duration::from_secs(20)).unwrap();
        let message = told.recv().await.unwrap();
        let message: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
        assert_eq!(
            (&message["type"], &message["sessionId"]),
            (&json!("terminal-exit"), &json!(id))
        );
        assert_eq!(message["reason"], "It was refused.");
    }

    #[tokio::test]
    async fn a_terminal_that_went_on_is_the_other_chats() {
        let terminals = Terminals::of_agents();
        let (id, gone) = open(&terminals, "read x");
        let (send, mut told) = tokio::sync::mpsc::unbounded_channel();
        let page = super::super::Client { send, sessions: [id.clone()].into() };
        terminals.state().clients.insert(1, page);
        terminals.now_of("ws", "chat", "new");
        let message: Value =
            serde_json::from_str(told.recv().await.unwrap().to_text().unwrap()).unwrap();
        let expected = json!({
            "type": "terminal-chat", "sessionId": id, "workspaceId": "ws", "chatId": "new",
        });
        assert_eq!(message, expected);
        assert_eq!(running(&terminals.state(), "new"), Some(id.clone()));
        assert_eq!(running(&terminals.state(), "chat"), None);
        tokio::task::spawn_blocking(move || terminals.destroy(&id)).await.unwrap();
        gone.recv_timeout(Duration::from_secs(20)).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_terminal_no_page_shows_ends_after_a_while() {
        let terminals = Terminals::of_agents();
        let (id, gone) = open(&terminals, "read x");
        terminals.left_agents([id.clone()].into());
        tokio::time::sleep(UNWATCHED / 2).await;
        // Another page came and left.
        terminals.left_agents([id.clone()].into());
        tokio::time::sleep(UNWATCHED * 3 / 4).await;
        assert!(running(&terminals.state(), "chat").is_some());
        tokio::time::sleep(UNWATCHED).await;
        while running(&terminals.state(), "chat").is_some() {
            tokio::task::yield_now().await;
        }
        gone.recv_timeout(Duration::from_secs(20)).unwrap();
    }
}
