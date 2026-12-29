//! The web terminal: the shells and their PTYs, the scrollback and the files
//! under `repos/<repo>/terminals`. The session rules are
//! `coc_native_core::terminal_sessions`; the PTYs are `coc_native_core::pty`.
//!
//! A terminal lives until its shell exits or someone deletes it, not as long
//! as a connection. When this process stops, the running ones are saved as
//! exited with [`Terminals::stop`], so they can be restarted.
//!
//! A second set ([`Terminals::of_agents`]) runs the agents' own terminals beside
//! their chats ([`agents`]), and a third one what signs in to a provider ([`sign_ins`]).
//!
//! Whether terminals are on and where a repo is are asked for each time
//! (`terminal-context`).

pub(crate) mod agents;
pub(crate) mod sign_ins;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use coc_api::v1::{
    DeleteTerminalRequest, DeleteTerminalResponse, ListTerminalsRequest, ListTerminalsResponse,
    RestartTerminalRequest, RestartTerminalResponse, Terminal,
};
use coc_base::rust_switches::is_rust_switch;
use coc_base::workspace::{build_wsl_command_args, wsl_executable_path, ExecutionContext, Host};
use coc_native_core::pty::{PtyEvent, PtyProcess, PtySpawnOptions};
use coc_native_core::terminal_sessions::{
    InputCheck, RestartRefusal, TerminalRegistry, TerminalSession, DEFAULT_COLS, DEFAULT_ROWS,
};
use futures_util::{SinkExt, StreamExt};
use prost_types::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::agent_git;
use crate::rpc::{self, RpcError, Upstream};
use crate::services::{failed, query_failed, Answer, Code, ConnectError, Registry};
use crate::websocket::{self, Socket, SocketHandler, HEARTBEAT};

/// The path of a terminal's live connection.
const SOCKET_PATH: &str = "/ws/terminal";
/// The `terminal-context` query.
const CONTEXT_QUERY: &str = "terminal-context";
/// How long output has to settle before the scrollback is saved.
const SAVE_AFTER: Duration = Duration::from_secs(5);
/// The parent's own terminal state, meaningless inside a new PTY.
const INHERITED_VARS: [&str; 8] =
    ["TMUX", "TMUX_PANE", "STY", "WINDOW", "WINDOWID", "TERMCAP", "COLUMNS", "LINES"];

/// The answer to `terminal-context`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    enabled: bool,
    /// Whether agents' terminals are on, too.
    #[serde(default)]
    agents: bool,
    data_dir: String,
    /// The repo's folder; none for an unknown repo.
    root_path: Option<String>,
}

/// A session as the page knows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    id: String,
    workspace_id: String,
    cols: u32,
    rows: u32,
    created_at: f64,
    last_activity: f64,
    pid: Option<u32>,
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    exited_at: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<f64>,
    cwd: String,
    title: String,
}

impl From<Info> for Terminal {
    fn from(info: Info) -> Self {
        let at = |ms: f64| {
            let ms = ms as i64;
            (ms != 0).then(|| Timestamp {
                seconds: ms.div_euclid(1000),
                nanos: ms.rem_euclid(1000) as i32 * 1_000_000,
            })
        };
        Terminal {
            id: info.id,
            repo_id: info.workspace_id,
            status: info.status.into(),
            cols: info.cols as i32,
            rows: info.rows as i32,
            created_at: at(info.created_at),
            last_activity_at: at(info.last_activity),
            pid: info.pid.unwrap_or_default() as i32,
            exited_at: info.exited_at.and_then(at),
            exit_code: info.exit_code.map(|code| code as i32),
            cwd: info.cwd,
            title: info.title,
        }
    }
}

/// Why an operation was refused or failed.
enum Refusal {
    NotFound(String),
    Running(String),
    Failed(String),
    Node(RpcError),
}

fn no_session() -> Refusal {
    Refusal::NotFound("Terminal session not found".into())
}

impl From<Refusal> for Answer {
    fn from(refusal: Refusal) -> Self {
        match refusal {
            Refusal::NotFound(message) => ConnectError::new(Code::NotFound, message).into(),
            Refusal::Running(message) => {
                ConnectError::new(Code::FailedPrecondition, message).into()
            }
            Refusal::Failed(error) => failed("the terminal", error),
            Refusal::Node(error) => query_failed("looking up the repo", error),
        }
    }
}

/// One live connection and the sessions it shows.
struct Client {
    send: UnboundedSender<Message>,
    sessions: HashSet<String>,
}

/// What a session runs.
struct Program {
    file: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
}

#[derive(Default)]
struct State {
    /// Opened with the first data folder named.
    registry: Option<TerminalRegistry>,
    /// The running shells. Used only without the state's lock: closing or
    /// resizing one can wait for its reader, which takes that lock.
    ptys: HashMap<String, Arc<PtyProcess>>,
    clients: HashMap<u64, Client>,
    next_client: u64,
    /// The sessions with output that is about to be saved.
    saving: HashSet<String>,
    /// What agents' terminals run on, by session.
    apps: HashMap<String, agents::App>,
    stopped: bool,
}

impl State {
    fn registry(&mut self, context: &Context) -> &mut TerminalRegistry {
        let open = || TerminalRegistry::new(Some(context.data_dir.clone()), None, None);
        self.registry.get_or_insert_with(open)
    }

    fn info(&self, session: &TerminalSession) -> Info {
        Info {
            id: session.id.clone(),
            workspace_id: session.workspace_id.clone(),
            cols: session.cols,
            rows: session.rows,
            created_at: session.created_at,
            last_activity: session.last_activity,
            pid: self.ptys.get(&session.id).map(|pty| pty.pid()),
            status: session.status.as_str(),
            exited_at: session.exited_at,
            exit_code: session.exit_code,
            cwd: session.cwd.clone(),
            title: session.title.clone(),
        }
    }

    fn info_of(&self, id: &str) -> Option<Info> {
        self.registry.as_ref()?.get(id).map(|session| self.info(session))
    }

    /// Sends `message` to the connections that show the session.
    fn tell(&self, id: &str, message: &Value) {
        let text = Message::text(message.to_string());
        for client in self.clients.values().filter(|client| client.sessions.contains(id)) {
            let _ = client.send.send(text.clone());
        }
    }
}

/// The terminals of this process.
#[derive(Clone, Default)]
pub struct Terminals {
    state: Arc<Mutex<State>>,
    node: Arc<OnceLock<Upstream>>,
    /// Only of the agents' terminals.
    agents: Option<Arc<agents::Agents>>,
    /// Only of the sign-ins' terminals.
    sign_ins: bool,
}

impl Terminals {
    /// The rest of the server, to ask about repos.
    pub fn connect(&self, node: &Upstream) {
        let _ = self.node.set(node.clone());
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Saves the running terminals as exited, then ends their shells.
    pub fn stop(&self) {
        let ptys: Vec<_> = {
            let mut state = self.state();
            state.stopped = true;
            if let Some(registry) = &mut state.registry {
                registry.destroy_all(now());
            }
            state.ptys.drain().map(|(_, pty)| pty).collect()
        };
        for pty in ptys {
            let _ = pty.kill(None);
        }
    }

    async fn context(&self, repo: &str) -> Result<Context, RpcError> {
        let starting = || RpcError::Transport("the CoC server is still starting".into());
        let node = self.node.get().ok_or_else(starting)?;
        let context: Context =
            rpc::query_as(node, CONTEXT_QUERY, &json!({ "repoId": repo })).await?;
        let enabled = context.enabled && (context.agents || self.agents.is_none());
        Ok(Context { enabled, ..context })
    }

    /// Runs `work` for a registered repo, off the async threads; `None` while
    /// terminals are off.
    async fn run<T: Send + 'static>(
        &self,
        repo: &str,
        work: impl FnOnce(&Terminals, &Context, &str) -> Result<T, Refusal> + Send + 'static,
    ) -> Result<Option<T>, Refusal> {
        let context = self.context(repo).await.map_err(Refusal::Node)?;
        if !context.enabled {
            return Ok(None);
        }
        let Some(root) = context.root_path.clone() else {
            return Err(Refusal::NotFound(format!("Repo {repo} not found")));
        };
        let terminals = self.clone();
        let done = tokio::task::spawn_blocking(move || work(&terminals, &context, &root)).await;
        done.map_err(|error| Refusal::Failed(error.to_string()))?.map(Some)
    }

    async fn list(&self, repo: String) -> Result<Vec<Info>, Refusal> {
        let of = repo.clone();
        let list = move |terminals: &Terminals, context: &Context, _: &str| {
            let mut state = terminals.state();
            state.registry(context).hydrate(&of);
            let registry = state.registry.as_ref().expect("opened above");
            let ids = registry.ids();
            let sessions = ids.iter().filter_map(|id| registry.get(id));
            Ok(sessions.filter(|s| s.workspace_id == of).map(|s| state.info(s)).collect())
        };
        Ok(self.run(&repo, list).await?.unwrap_or_default())
    }

    async fn delete(&self, repo: &str, id: String) -> Result<(), Refusal> {
        let delete = move |terminals: &Terminals, _: &Context, _: &str| match terminals.destroy(&id)
        {
            true => Ok(()),
            false => Err(no_session()),
        };
        self.run(repo, delete).await?.ok_or_else(no_session)
    }

    /// Respawns an exited session's shell in its own folder, or in the repo's
    /// when that one is gone. The new session and what to say about it.
    async fn restart(&self, repo: String, id: String) -> Result<(Info, String), Refusal> {
        let of = repo.clone();
        let restart = move |terminals: &Terminals, context: &Context, root: &str| {
            let mut state = terminals.state();
            let registry = state.registry(context);
            registry.hydrate(&of);
            if registry.get(&id).is_none_or(|session| session.workspace_id != of) {
                return Err(no_session());
            }
            let plan = registry.plan_restart(&id, root).map_err(|refusal| match refusal {
                RestartRefusal::NotFound => no_session(),
                RestartRefusal::Running => {
                    Refusal::Running(format!("Terminal session is still running: {id}"))
                }
            })?;
            let size = (DEFAULT_COLS as u16, DEFAULT_ROWS as u16);
            let new = terminals.spawn(&mut state, &of, &plan.cwd, &context.data_dir, size);
            let new = new.map_err(Refusal::Failed)?;
            state.registry(context).finish_restart(&id, &new, now());
            let info = state.info_of(&new).ok_or_else(no_session)?;
            let notice = if plan.cwd_fallback {
                format!("Previous directory is gone; started in {root} instead.")
            } else {
                String::new()
            };
            Ok((info, notice))
        };
        self.run(&repo, restart).await?.ok_or_else(no_session)
    }

    /// Whether the repo has any session, for a caller that knows that
    /// terminals are on.
    pub fn any_of(&self, data_dir: &str, repo: &str) -> bool {
        let context = Context {
            enabled: true,
            agents: false,
            data_dir: data_dir.to_owned(),
            root_path: None,
        };
        !self.state().registry(&context).by_workspace(repo).is_empty()
    }

    /// Starts a shell in `cwd`; answers the new session's id.
    fn spawn(
        &self,
        state: &mut State,
        repo: &str,
        cwd: &str,
        data_dir: &str,
        size: (u16, u16),
    ) -> Result<String, String> {
        let (file, args) = shell_for(cwd)?;
        let env = shell_env(cwd, Path::new(data_dir));
        self.start(state, repo, Program { file, args, cwd: cwd.to_owned(), env }, size)
    }

    /// Starts a program; answers the new session's id.
    fn start(
        &self,
        state: &mut State,
        repo: &str,
        program: Program,
        (cols, rows): (u16, u16),
    ) -> Result<String, String> {
        if state.stopped {
            return Err("the CoC server is stopping".into());
        }
        let registry = state.registry.as_ref().expect("opened by the caller");
        if let Some(error) = registry.capacity_error() {
            return Err(error);
        }
        let Program { file, args, cwd, env } = program;
        let options = PtySpawnOptions {
            file: file.clone(),
            args,
            cwd: Some(PathBuf::from(&cwd)),
            env: Some(env),
            cols,
            rows,
        };
        // The shell's first output waits for the state's lock, so for the id.
        let id = Arc::new(OnceLock::<String>::new());
        let (terminals, of) = (self.clone(), Arc::clone(&id));
        let runtime = tokio::runtime::Handle::current();
        let pty = PtyProcess::spawn(options, move |event| terminals.on_pty(&of, &runtime, event));
        let pty = Arc::new(pty.map_err(|error| error.to_string())?);
        let registry = state.registry.as_mut().expect("checked above");
        let session = registry.create(repo, &file, &cwd, cols.into(), rows.into(), now());
        let new = session.id.clone();
        id.get_or_init(|| new.clone());
        state.ptys.insert(new.clone(), pty);
        Ok(new)
    }

    /// Output or the exit of a shell, on its reader's thread.
    fn on_pty(&self, id: &OnceLock<String>, runtime: &tokio::runtime::Handle, event: PtyEvent) {
        let mut state = self.state();
        // Unset only when the lock's holder panicked.
        let Some(id) = id.get() else { return };
        match event {
            PtyEvent::Data(data) => {
                let registry = state.registry.as_mut().expect("a shell has a registry");
                // Output after a delete is still shown, never kept.
                if registry.record_output(id, &data, now()) && state.saving.insert(id.clone()) {
                    let (terminals, id) = (self.clone(), id.clone());
                    runtime.spawn(async move {
                        tokio::time::sleep(SAVE_AFTER).await;
                        let _ = tokio::task::spawn_blocking(move || terminals.save(&id)).await;
                    });
                }
                let output = json!({ "type": "terminal-output", "sessionId": id, "data": data });
                state.tell(id, &output);
            }
            PtyEvent::Exit(exit) => {
                let pty = state.ptys.remove(id);
                let registry = state.registry.as_mut().expect("a shell has a registry");
                registry.record_exit(id, exit.exit_code as f64, now());
                let mut message =
                    json!({ "type": "terminal-exit", "sessionId": id, "exitCode": exit.exit_code });
                if let Some(signal) = exit.signal {
                    message["signal"] = signal.into();
                }
                if let Some(reason) = state.apps.get(id).and_then(|app| app.end_reason.as_ref()) {
                    message["reason"] = reason.as_str().into();
                }
                state.tell(id, &message);
                for client in state.clients.values_mut() {
                    client.sessions.remove(id);
                }
                let mut app = state.apps.remove(id);
                if let (Some(app), Some(registry)) = (&mut app, &mut state.registry) {
                    let done = exit.exit_code == 0 && exit.signal.is_none_or(|signal| signal == 0);
                    app.is_over(done, registry.scrollback(id));
                    // It is opened again from its chat.
                    registry.destroy(id);
                }
                drop(state);
                drop((pty, app));
            }
        }
    }

    fn save(&self, id: &str) {
        let mut state = self.state();
        state.saving.remove(id);
        if let Some(registry) = &state.registry {
            registry.flush(id);
        }
    }

    /// Ends the shell and deletes the session with its files.
    fn destroy(&self, id: &str) -> bool {
        let pty = {
            let mut state = self.state();
            if !state.registry.as_mut().is_some_and(|registry| registry.destroy(id)) {
                return false;
            }
            state.ptys.remove(id)
        };
        if let Some(pty) = pty {
            let _ = pty.kill(None);
        }
        true
    }

    /// The running shell of a session that gets input or a new size.
    fn live(&self, id: &str) -> Option<Arc<PtyProcess>> {
        let mut state = self.state();
        match state.registry.as_mut()?.touch_live(id, now()) {
            InputCheck::Live => state.ptys.get(id).cloned(),
            InputCheck::NotFound | InputCheck::Exited => None,
        }
    }

    /// Answers WebSocket handshakes. The caller has checked who asks.
    fn sockets(&self) -> SocketHandler {
        let terminals = self.clone();
        Arc::new(move |req| {
            let [repo, chat] = ["workspaceId", "chatId"]
                .map(|key| websocket::query(req.uri(), key).unwrap_or_default());
            let terminals = terminals.clone();
            websocket::open(req, move |socket| terminals.serve(socket, repo, chat))
        })
    }

    async fn serve(self, mut socket: Socket, repo: String, chat: String) {
        let checked = if self.sign_ins {
            let (data_dir, root_path) = (String::new(), None);
            Ok(Context { enabled: true, agents: false, data_dir, root_path })
        } else if repo.is_empty() {
            Err((4001, "Missing workspaceId parameter", "Missing workspaceId"))
        } else {
            match self.context(&repo).await {
                Ok(Context { enabled: false, .. }) => return,
                Ok(Context { root_path: None, .. }) => {
                    Err((4001, "Unknown workspace", "Unknown workspace"))
                }
                Ok(context) => Ok(context),
                Err(_) => {
                    let message = "Failed to validate workspace";
                    Err((4002, message, message))
                }
            }
        };
        let context = match checked {
            Ok(context) => Arc::new(context),
            Err((code, message, reason)) => {
                let _ = socket.send(Message::text(error(None, message).to_string())).await;
                let frame = CloseFrame { code: code.into(), reason: reason.into() };
                let _ = socket.close(Some(frame)).await;
                return;
            }
        };
        let (mut write, mut read) = socket.split();
        let (send, mut queued) = mpsc::unbounded_channel();
        // Its own task: a page that reads slowly must not hold up its input.
        let writer = tokio::spawn(async move {
            while let Some(message) = queued.recv().await {
                if write.send(message).await.is_err() {
                    break;
                }
            }
        });
        let client = {
            let mut state = self.state();
            if self.agents.is_none() && !self.sign_ins {
                state.registry(&context);
            }
            state.next_client += 1;
            let client = state.next_client;
            state.clients.insert(client, Client { send: send.clone(), sessions: HashSet::new() });
            client
        };
        let mut heartbeat = tokio::time::interval(HEARTBEAT);
        heartbeat.tick().await;
        let mut alive = true;
        loop {
            tokio::select! {
                message = read.next() => match message {
                    Some(Ok(Message::Pong(_))) => alive = true,
                    Some(Ok(message @ (Message::Text(_) | Message::Binary(_)))) => {
                        let message: Value =
                            serde_json::from_slice(&message.into_data()).unwrap_or_default();
                        if !is_page_message(&message) {
                            let refused = error(None, "Invalid terminal message");
                            let _ = send.send(Message::text(refused.to_string()));
                            continue;
                        }
                        if self.agents.is_some() && message["type"] == "terminal-create" {
                            tokio::spawn(self.clone().open_agent(
                                client, repo.clone(), chat.clone(), message,
                            ));
                            continue;
                        }
                        let (terminals, context) = (self.clone(), Arc::clone(&context));
                        let repo = repo.clone();
                        let handled = tokio::task::spawn_blocking(move || {
                            terminals.on_message(client, &repo, &context, &message);
                        });
                        let _ = handled.await;
                    }
                    Some(Ok(Message::Ping(_) | Message::Frame(_))) => {}
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                },
                _ = heartbeat.tick() => {
                    if !std::mem::take(&mut alive) || send.send(Message::Ping(Bytes::new())).is_err() {
                        break;
                    }
                }
            }
        }
        // The shells keep running: only the connection is gone.
        let left = self.state().clients.remove(&client);
        self.left_agents(left.map(|client| client.sessions).unwrap_or_default());
        writer.abort();
    }

    fn on_message(&self, client: u64, repo: &str, context: &Context, message: &Value) {
        let id = message["sessionId"].as_str().unwrap_or_default();
        match message["type"].as_str().unwrap_or_default() {
            "terminal-create" if self.sign_ins => self.open_sign_in(client, repo, message),
            "terminal-create" => {
                let root = context.root_path.as_deref().expect("checked by `serve`");
                let mut state = self.state();
                let created = size(message, true)
                    .and_then(|size| self.spawn(&mut state, repo, root, &context.data_dir, size));
                match created {
                    Ok(id) => attach(&mut state, client, &id, false),
                    Err(message) => reply(&state, client, &error(None, &message)),
                }
            }
            "terminal-attach" => {
                let mut state = self.state();
                let of = state.registry.as_ref().and_then(|registry| registry.get(id));
                let refused = match of {
                    None => "Terminal session not found",
                    Some(session) if session.workspace_id != repo => {
                        "Terminal session belongs to a different workspace"
                    }
                    // Under one lock, so no output gets in before the replay.
                    Some(_) => return attach(&mut state, client, id, true),
                };
                reply(&state, client, &error(Some(id), refused));
            }
            // The session may be gone by now.
            "terminal-input" => {
                if let (Some(pty), Some(data)) = (self.live(id), message["data"].as_str()) {
                    let _ = pty.write(data.as_bytes());
                }
            }
            "terminal-resize" => {
                if let (Some(pty), Ok((cols, rows))) = (self.live(id), size(message, false)) {
                    if pty.resize(cols, rows).is_ok() {
                        if let Some(registry) = &mut self.state().registry {
                            registry.set_size(id, cols.into(), rows.into());
                        }
                    }
                }
            }
            "terminal-close" => {
                if self.closed_agent(client, id) {
                    return;
                }
                self.destroy(id);
                if let Some(client) = self.state().clients.get_mut(&client) {
                    client.sessions.remove(id);
                }
            }
            _ => {}
        }
    }
}

/// Shows the session on the client's connection, with what it printed so far
/// when `replay`.
fn attach(state: &mut State, client: u64, id: &str, replay: bool) {
    let Some(info) = state.info_of(id) else { return };
    if let Some(client) = state.clients.get_mut(&client) {
        client.sessions.insert(id.to_owned());
    }
    reply(state, client, &json!({ "type": "terminal-created", "session": info }));
    let scrollback = state.registry.as_ref().filter(|_| replay).and_then(|r| r.scrollback(id));
    if let Some((data, truncated)) = scrollback {
        let message = json!({
            "type": "terminal-replay", "sessionId": id, "data": data, "truncated": truncated,
        });
        reply(state, client, &message);
    }
}

fn reply(state: &State, client: u64, message: &Value) {
    if let Some(client) = state.clients.get(&client) {
        let _ = client.send.send(Message::text(message.to_string()));
    }
}

fn error(id: Option<&str>, message: &str) -> Value {
    json!({ "type": "terminal-error", "sessionId": id, "message": message })
}

/// Whether this is a known message with its fields. A new shell's size has an
/// error of its own.
fn is_page_message(message: &Value) -> bool {
    let of_session = message["sessionId"].is_string();
    match message["type"].as_str().unwrap_or_default() {
        "terminal-create" | "ping" => true,
        "terminal-attach" | "terminal-close" => of_session,
        "terminal-input" => of_session && message["data"].is_string(),
        "terminal-resize" => of_session && size(message, false).is_ok(),
        _ => false,
    }
}

/// The size a page asks for; one it leaves out has a default for a new shell.
fn size(message: &Value, new: bool) -> Result<(u16, u16), String> {
    let side = |key: &str, default: u32| match &message[key] {
        Value::Null if new => Some(default as u16),
        side => side.as_u64().and_then(|side| u16::try_from(side).ok()).filter(|side| *side > 0),
    };
    side("cols", DEFAULT_COLS)
        .zip(side("rows", DEFAULT_ROWS))
        .ok_or_else(|| "resizing must be done using positive cols and rows".into())
}

fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as f64
}

/// The user's login shell; on Windows PowerShell, or Bash in the WSL
/// distribution that has the folder.
fn shell_for(cwd: &str) -> Result<(String, Vec<String>), String> {
    if !cfg!(windows) {
        let shell = std::env::var("SHELL").ok().filter(|shell| !shell.is_empty());
        return Ok((shell.unwrap_or_else(|| "/bin/bash".into()), vec!["--login".into()]));
    }
    match Host::current().resolve_context(Some(cwd)) {
        ExecutionContext::Wsl { linux_working_directory, distro, .. } => {
            let system_root = std::env::var("SystemRoot").ok();
            let wsl = wsl_executable_path(system_root.as_deref());
            let bash = ["bash", "--login"];
            let args = build_wsl_command_args(&linux_working_directory, distro.as_deref(), &bash);
            Ok((wsl.map_err(|error| error.to_string())?, args))
        }
        ExecutionContext::Windows { .. } => Ok(("powershell.exe".into(), Vec::new())),
    }
}

/// This process's environment without the Rust switches, which a CoC started
/// in the terminal must not inherit (coc's `server/owner-switches.ts`).
fn shell_env(cwd: &str, data_dir: &Path) -> Vec<(String, String)> {
    let own = |name: &str| {
        cfg!(windows) || !(INHERITED_VARS.contains(&name) || name == "PWD" || name == "TERM")
    };
    let text = |text: std::ffi::OsString| text.to_string_lossy().into_owned();
    let mut env: Vec<_> = std::env::vars_os()
        .map(|(name, value)| (text(name), text(value)))
        .filter(|(name, _)| !is_rust_switch(name) && own(name))
        .collect();
    if !cfg!(windows) {
        env.push(("PWD".into(), cwd.into()));
        env.push(("TERM".into(), "xterm-256color".into()));
    }
    let accounts = agent_git::env(data_dir);
    env.retain(|(name, _)| accounts.iter().all(|(own, _)| own != name));
    env.extend(accounts);
    env
}

/// Serve the terminal methods of `coc.v1.ServerService` and the live
/// connections.
pub fn register(registry: &mut Registry, terminals: &Terminals) {
    let list = terminals.clone();
    registry.register_unary(
        "coc.v1.ServerService/ListTerminals",
        move |req: ListTerminalsRequest| {
            let terminals = list.clone();
            async move {
                let sessions = terminals.list(req.repo_id).await?;
                let terminals = sessions.into_iter().map(Into::into).collect();
                Ok(ListTerminalsResponse { terminals })
            }
        },
    );
    let delete = terminals.clone();
    registry.register_unary(
        "coc.v1.ServerService/DeleteTerminal",
        move |req: DeleteTerminalRequest| {
            let terminals = delete.clone();
            async move {
                terminals.delete(&req.repo_id, req.id).await?;
                Ok(DeleteTerminalResponse {})
            }
        },
    );
    let restart = terminals.clone();
    registry.register_unary(
        "coc.v1.ServerService/RestartTerminal",
        move |req: RestartTerminalRequest| {
            let terminals = restart.clone();
            async move {
                let (session, notice) = terminals.restart(req.repo_id, req.id).await?;
                Ok(RestartTerminalResponse { terminal: Some(session.into()), notice })
            }
        },
    );
    registry.accept_sockets(SOCKET_PATH, terminals.sockets());
}

/// Serve the live connections of the agents' terminals.
pub fn register_agents(registry: &mut Registry, terminals: &Terminals) {
    registry.accept_sockets(agents::SOCKET_PATH, terminals.sockets());
}

/// Serve the live connections of the sign-ins' terminals.
pub fn register_sign_ins(registry: &mut Registry, terminals: &Terminals) {
    registry.accept_sockets(sign_ins::SOCKET_PATH, terminals.sockets());
}
