//! An agent's own terminal beside its chat ([`ChatTurns::terminal`]), one per
//! chat: every page that opens it sees the same one. It ends with its program,
//! when a page closes it, and [`UNWATCHED`] after the last page has left.
//! Nothing of it is saved. What a person writes there is sent to the chat. Once
//! they write in another session of the agent (`/new`), the terminal is the one of
//! that session's chat, and the pages are told (`terminal-chat`).

use std::collections::HashSet;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use bytes::Bytes;
use serde_json::{json, Value};

use super::{attach, error, reply, size, Program, State, Terminals, INHERITED_VARS};
use crate::chat_delivery::ChatLocks;
use crate::chat_runner::ChatTurns;
use crate::chat_turns::{Heard, TerminalApp, Written};
use crate::services::chat_service::SEND_MESSAGE;
use crate::services::{Answer, Codec, Registry};
use coc_native_core::terminal_sessions::TerminalRegistry;

pub(super) const SOCKET_PATH: &str = "/ws/chat-terminal";
/// How long one runs that no page shows.
const UNWATCHED: Duration = Duration::from_secs(5 * 60);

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
    visits: u64,
    _held: Box<dyn Send>,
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

/// The program as a terminal of a page runs it.
fn program(app: TerminalApp) -> (Program, Box<dyn Send>) {
    let TerminalApp { command, args, mut env, cwd, held } = app;
    if !cfg!(windows) {
        let own = |name: &str| INHERITED_VARS.contains(&name) || ["PWD", "TERM"].contains(&name);
        env.retain(|(name, _)| !own(name));
        env.push(("PWD".into(), cwd.clone()));
        env.push(("TERM".into(), "xterm-256color".into()));
    }
    env.retain(|(name, _)| name != "COLORTERM");
    env.push(("COLORTERM".into(), "truecolor".into()));
    (Program { file: command, args, cwd, env }, held)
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
            let (program, held) = program(turns.terminal(&repo, &chat, heard).await?);
            let mut state = self.state();
            state.registry.get_or_insert_with(|| TerminalRegistry::new(None, None, None));
            let id = self.start(&mut state, &repo, program, size)?;
            let app = App { chat: chat.clone(), visits: 0, _held: held };
            state.apps.insert(id.clone(), app);
            show(&mut state, &id, false);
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
            let terminals = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(UNWATCHED).await;
                let unwatched = {
                    let state = terminals.state();
                    let shown = state.clients.values().any(|client| client.sessions.contains(&id));
                    !shown && state.apps.get(&id).is_some_and(|app| app.visits == visits)
                };
                if unwatched {
                    let _ = tokio::task::spawn_blocking(move || terminals.destroy(&id)).await;
                }
            });
        }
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
        };
        let (program, held) = program(app);
        assert!(program.env.contains(&("TERM".into(), "xterm-256color".into())));
        let mut state = terminals.state();
        state.registry.get_or_insert_with(|| TerminalRegistry::new(None, None, None));
        let id = terminals.start(&mut state, "ws", program, (80, 24)).unwrap();
        state.apps.insert(id.clone(), App { chat: "chat".into(), visits: 0, _held: held });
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
