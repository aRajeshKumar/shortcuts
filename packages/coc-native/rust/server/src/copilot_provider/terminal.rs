//! Copilot's own terminal app on a chat's session.
//!
//! - The app runs the session itself, so it takes the place of the chat's headless
//!   CLI while it is open: [`Terminals::begin`] comes first, and the chat's turns
//!   run on it from then on ([`Terminals::of`]).
//! - It is the version of the CLI that CoC runs, from the npm registry
//!   ([`program`]).
//! - It opens no port. It is started with a plugin of CoC's, whose extension joins
//!   it to a socket here ([`EXTENSION`]). The address and a token are in the
//!   plugin's private folder. Copilot asks the person once per folder whether the
//!   extension may answer permission requests; without that the terminal ends.
//! - `/new` and `/resume` there start the extension again, in the other session.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use coc_native_core::codex::client::Said;
use coc_native_core::copilot::CopilotSpawnOptions;
use coc_native_core::ralph::json::Js;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::timeout;

use crate::chat_turns::{Heard, TerminalApp, Written};
use crate::copilot_run::{Run, Shared};
use crate::copilot_turns::Conn;
use crate::npm_registry::{install, registry, Platform, Registry};
use crate::terminal_messages::Messages;
use crate::terminals::agents::private_folder;

/// How long the app may take to start the extension.
const START_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the extension may take to say who it is.
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HELLO: u64 = 1024;
/// How long the app may take to end.
const END_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a version of the app that is not used any more is kept.
const KEEP_VERSIONS: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// What the person reads who answered no to Copilot's question.
const DENIED: &str = "The terminal can't be shown in the chat without the permission that Copilot asked for. Open it again to answer yes.";

/// Joins the session it runs in to CoC. The app starts it with its own runtime.
const EXTENSION: &str = r#"import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
const { port, token } = JSON.parse(readFileSync(new URL('./coc.json', import.meta.url), 'utf8'));
const socket = connect(port, '127.0.0.1');
const leave = () => process.exit(0);
socket.on('error', leave).on('close', leave);
socket.on('connect', () => {
    socket.write(`${token} ${process.env.SESSION_ID} ${process.ppid}\n`);
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
});
"#;

/// The app as CoC may talk to it.
#[derive(Clone)]
enum Stage {
    /// Not joined yet, or going on to another session.
    Starting,
    Joined(Joined),
    /// The app has ended, or never came to be.
    Ended,
}

#[derive(Clone)]
pub(super) struct Joined {
    pub conn: Arc<Conn>,
    pub session: String,
}

/// The terminal of one chat.
pub(super) struct Open {
    stage: watch::Sender<Stage>,
    /// Ends the app, for this reason if one is given.
    end: Mutex<Option<oneshot::Sender<String>>>,
}

impl Open {
    /// `session`, once CoC has the app; `None` when that has ended, or is on
    /// another session.
    pub async fn joined(&self, session: &str) -> Option<Joined> {
        let mut stage = self.stage.subscribe();
        let there = stage.wait_for(|stage| !matches!(stage, Stage::Starting)).await.ok()?.clone();
        match there {
            Stage::Joined(joined) if joined.session == session => Some(joined),
            _ => None,
        }
    }

    fn end(&self, reason: &str) {
        if let Some(end) = lock(&self.end).take() {
            let _ = end.send(reason.to_owned());
        }
    }

    /// `conn` is over: the app ends, or the extension comes back in another session.
    fn left(&self, conn: &Arc<Conn>) {
        self.stage.send_if_modified(|stage| {
            let current = matches!(stage, Stage::Joined(on) if Arc::ptr_eq(&on.conn, conn));
            if current {
                *stage = Stage::Starting;
            }
            current
        });
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The open terminals, by chat.
#[derive(Clone, Default)]
pub(super) struct Terminals {
    open: Arc<Mutex<HashMap<String, Arc<Open>>>>,
    pub messages: Messages,
}

/// Keeps the terminal in its place until the app has ended.
pub(super) struct Held {
    terminals: Terminals,
    open: Arc<Open>,
    /// The plugin, and what waits for its extension.
    parts: Option<(tempfile::TempDir, tokio::task::JoinHandle<()>)>,
}

impl Drop for Held {
    fn drop(&mut self) {
        if let Some((_, joining)) = &self.parts {
            joining.abort();
        }
        lock(&self.terminals.open).retain(|_, open| !Arc::ptr_eq(open, &self.open));
        self.open.stage.send_replace(Stage::Ended);
    }
}

/// How the chat's session is set up in the app.
pub(super) struct Join {
    pub request: Js,
    pub shared: Shared,
}

impl Terminals {
    pub fn of(&self, chat: &str) -> Option<Arc<Open>> {
        lock(&self.open).get(chat).cloned()
    }

    /// The chat's turns wait for the terminal from now on.
    pub fn begin(&self, chat: &str) -> Held {
        let open =
            Arc::new(Open { stage: watch::Sender::new(Stage::Starting), end: Mutex::default() });
        lock(&self.open).insert(chat.to_owned(), Arc::clone(&open));
        Held { terminals: self.clone(), open, parts: None }
    }

    /// End the chat's terminal, if it has one, and wait until the app has ended.
    pub async fn leave(&self, chat: &str) {
        let Some(open) = self.of(chat) else { return };
        open.end("");
        let mut stage = open.stage.subscribe();
        let ended = stage.wait_for(|stage| matches!(stage, Stage::Ended));
        if timeout(END_TIMEOUT, ended).await.is_err() {
            eprintln!("[coc-server] chat {chat}: Copilot's terminal did not end");
        }
    }

    /// The terminal of `from`, which is on `session` now, is the one of `to`.
    pub fn hand_over(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        let mut open = lock(&self.open);
        let on = open.get(from).is_some_and(
            |open| matches!(&*open.stage.borrow(), Stage::Joined(on) if on.session == session),
        );
        if !on {
            return Err("Copilot's terminal has left the session.".into());
        }
        let moved = open.remove(from).expect("just found");
        open.insert(to.to_owned(), moved);
        Ok(())
    }

    /// The app that `launch` starts, with CoC's plugin.
    pub async fn app(
        &self,
        mut held: Held,
        mut join: Join,
        heard: Heard,
        launch: CopilotSpawnOptions,
    ) -> Result<TerminalApp, String> {
        let failed =
            |error: std::io::Error| format!("Copilot's terminal could not be set up: {error}");
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(failed)?;
        let token = uuid::Uuid::new_v4().to_string();
        let port = listener.local_addr().map_err(failed)?.port();
        let plugin = plugin(port, &token).map_err(failed)?;
        // The app signs in to MCP servers itself, and takes them from a file only.
        join.request.remove("wantsMcpAuth");
        let servers = Js::Obj(join.request.prop("mcpServers").spread_entries());
        let servers = Js::obj(vec![("mcpServers", servers)]).stringify().unwrap_or_default();
        let servers_file = plugin.path().join("servers.json");
        std::fs::write(&servers_file, servers).map_err(failed)?;
        let CopilotSpawnOptions { command, mut args, cwd, env } = launch;
        join.request.remove("mcpServers");
        args.extend(["--plugin-dir".to_owned(), plugin.path().to_string_lossy().into_owned()]);
        args.extend(["--additional-mcp-config".to_owned(), format!("@{}", servers_file.display())]);

        let (told, mut written) = mpsc::unbounded_channel::<Said>();
        let messages = self.messages.clone();
        tokio::spawn(async move {
            while let Some(Said { id, thread, text, .. }) = written.recv().await {
                let message = Written { name: id, session: thread.clone(), text: text.clone() };
                if !heard(message).await {
                    messages.take(&thread, &text, None);
                }
            }
        });
        let (end, ended) = oneshot::channel();
        *lock(&held.open.end) = Some(end);
        let joining = Joining {
            open: Arc::clone(&held.open),
            messages: self.messages.clone(),
            told,
            token,
            join,
        };
        held.parts = Some((plugin, tokio::spawn(joining.run(listener))));
        Ok(TerminalApp {
            command,
            args,
            env: env.unwrap_or_default(),
            cwd: cwd.unwrap_or_default(),
            held: Box::new(held),
            end: Some(ended),
            keys: None,
        })
    }
}

/// The folder of CoC's plugin, for this one start of the app.
fn plugin(port: u16, token: &str) -> std::io::Result<tempfile::TempDir> {
    // Only this user can open it.
    let folder = private_folder("coc-copilot-")?;
    let about = json!({
        "name": "coc", "version": "1.0.0", "description": "Shows this session in its CoC chat",
        "extensions": "extensions",
    });
    std::fs::write(folder.path().join("plugin.json"), about.to_string())?;
    let chat = folder.path().join("extensions/chat");
    std::fs::create_dir_all(&chat)?;
    std::fs::write(chat.join("extension.mjs"), EXTENSION)?;
    std::fs::write(chat.join("coc.json"), json!({ "port": port, "token": token }).to_string())?;
    Ok(folder)
}

/// Takes the sessions that the app goes through, one after another.
struct Joining {
    open: Arc<Open>,
    messages: Messages,
    told: mpsc::UnboundedSender<Said>,
    token: String,
    join: Join,
}

impl Joining {
    async fn run(self, listener: TcpListener) {
        // The session before.
        let mut left: Option<String> = None;
        loop {
            let hello = async {
                loop {
                    let Ok((socket, _)) = listener.accept().await else { continue };
                    if let Some(hello) = self.hello(socket).await {
                        return hello;
                    }
                }
            };
            let (socket, session, pid) = if left.is_none() {
                let Ok(hello) = timeout(START_TIMEOUT, hello).await else {
                    return self.open.end(
                        "Copilot did not load CoC's part of the terminal. Its extensions may be turned off.",
                    );
                };
                hello
            } else {
                hello.await
            };
            let conn = match self.connect(socket, &session, pid) {
                Ok(conn) => conn,
                Err(error) => return self.open.end(&error),
            };
            match self.take(&conn, &session, left.replace(session.clone())).await {
                Ok(()) => {
                    let joined = Joined { conn: Arc::clone(&conn), session };
                    self.open.stage.send_replace(Stage::Joined(joined));
                    if conn.is_closed() {
                        self.open.left(&conn);
                    }
                }
                // The app went on to another session meanwhile, or ends.
                Err(_) if conn.is_closed() => {}
                Err(error) if error.contains("was denied permission") => {
                    return self.open.end(DENIED)
                }
                Err(error) => {
                    return self.open.end(&format!("CoC can't join this terminal: {error}"))
                }
            }
        }
    }

    /// Who opened the socket: the extension says its token, session and the app's
    /// process id.
    async fn hello(&self, socket: TcpStream) -> Option<(std::net::TcpStream, String, u32)> {
        // One byte at a time: what follows the line is the CLI's.
        let mut socket = BufReader::with_capacity(1, socket).take(MAX_HELLO);
        let mut line = String::new();
        timeout(HELLO_TIMEOUT, socket.read_line(&mut line)).await.ok()?.ok()?;
        let mut parts = line.trim_end().split(' ');
        if parts.next() != Some(&*self.token) {
            return None;
        }
        let (session, pid) = (parts.next()?.to_owned(), parts.next()?.parse().ok()?);
        let socket = socket.into_inner().into_inner().into_std().ok()?;
        socket.set_nonblocking(false).ok()?;
        Some((socket, session, pid))
    }

    fn connect(
        &self,
        socket: std::net::TcpStream,
        session: &str,
        pid: u32,
    ) -> Result<Arc<Conn>, String> {
        let (messages, told) = (self.messages.clone(), self.told.clone());
        let hear = move |said: Said| {
            messages.put(said.clone());
            let _ = told.send(said);
        };
        let open = Arc::clone(&self.open);
        let own: Arc<Mutex<Option<std::sync::Weak<Conn>>>> = Arc::default();
        let this = Arc::clone(&own);
        let conn = Conn::joined(socket, pid, session, hear, move |lines: Vec<Value>| {
            if lines.iter().any(|line| line["kind"] == "closed") {
                if let Some(conn) = lock(&this).as_ref().and_then(std::sync::Weak::upgrade) {
                    open.left(&conn);
                }
            }
        })?;
        *lock(&own) = Some(Arc::downgrade(&conn));
        Ok(conn)
    }

    /// Set the session up for the chat. The first time in a folder this waits for
    /// the person's yes in the terminal.
    async fn take(
        &self,
        conn: &Arc<Conn>,
        session: &str,
        left: Option<String>,
    ) -> Result<(), String> {
        crate::copilot_clis::agree(conn, json!({})).await?;
        if let Some(left) = left.filter(|left| left != session) {
            // Its chat goes on in a CLI of its own.
            conn.call("sessions.close", &json!({ "sessionId": left }).to_string()).await?;
        }
        let (lines, _) = mpsc::unbounded_channel();
        let Join { request, shared } = &self.join;
        Run::new(conn, shared.clone(), request.clone(), lines, None, None)
            .join_terminal(session)
            .await
    }
}

/// The package of Copilot's terminal app, and where `version` of it is under `home`:
/// its `node_modules` and its program.
fn installed(home: &Path, version: &str) -> (String, PathBuf, PathBuf) {
    let platform = Platform::this();
    let os = match platform.libc.as_deref() {
        Some("musl") => "linuxmusl",
        _ => &platform.os,
    };
    let package = format!("@github/copilot-{os}-{}", platform.cpu);
    let modules = home.join(format!(".coc/agents/copilot-{version}/node_modules"));
    let program = modules.join(&package).join(format!("copilot{}", std::env::consts::EXE_SUFFIX));
    (package, modules, program)
}

/// Copilot's terminal app at `version`, installed under `home` the first time.
pub(super) async fn program(home: &Path, version: &str) -> Result<PathBuf, String> {
    static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let (package, modules, program) = installed(home, version);
    let _one = INSTALLING.lock().await;
    if program.is_file() {
        return Ok(program);
    }
    let named = std::env::var("npm_config_registry").ok();
    let registry = Registry::new(registry(named.as_deref()))?;
    install(&registry, &modules, &format!("{package}@{version}"), &Platform::this())
        .await
        .map_err(|error| format!("Copilot's terminal could not be downloaded: {error}"))?;
    forget_old(&home.join(".coc/agents"), version);
    match program.is_file() {
        true => Ok(program),
        false => Err(format!("{package}@{version} has no program for the terminal")),
    }
}

/// Delete versions of the app that were installed long ago.
fn forget_old(agents: &Path, version: &str) {
    for entry in std::fs::read_dir(agents).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let other = name.strip_prefix("copilot-").is_some_and(|other| other != version);
        let age = entry.metadata().and_then(|about| about.modified()).ok();
        let age = age.and_then(|at| at.elapsed().ok());
        if other && age.is_some_and(|age| age > KEEP_VERSIONS) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests;
