//! Claude Code's own terminal app on a chat's session.
//!
//! - The app is the CLI that CoC runs, without its stream-json mode. It runs the
//!   session itself, so it takes the place of the chat's headless CLI while it is
//!   open, and the chat's turns run on it ([`turn`]).
//! - Claude tells what happens there: its hooks call a socket here with a token
//!   ([`Open::hook`]), and its history file has every finished message.
//! - The chat writes there as a person does ([`Open::write`]). Claude sets text that
//!   the person has not sent yet aside, and brings it back after.
//! - `/clear` and `/resume` go on to another session: Claude names it with its
//!   next message.

mod turn;

pub(super) use turn::run;

use std::collections::HashMap;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use coc_native_core::claude::connection::STREAM_JSON_ARGS;
use coc_native_core::claude::options::stops_after_tool;
use coc_native_core::claude::ClaudeSpawnOptions;
use coc_native_core::codex::client::Said;
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::AUTHORIZATION;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{sleep, timeout};

use super::prepare::Ready;
use crate::chat_turns::{Heard, Keys, TerminalApp, Written};
use crate::claude_turns::lock;
use crate::terminal_messages::Messages;
use crate::terminals::agents::private_folder;
use crate::turn_guard::Guard;

/// How long the app may take to be ready for a message.
const READY_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the app may take to say that it has a message.
const TAKEN_TIMEOUT: Duration = Duration::from_secs(15);
/// How long the app may take to end.
const END_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the app may show what it was given before the next key.
const KEY_PAUSE: Duration = Duration::from_millis(150);
/// And how long it may take to open an image.
const IMAGE_PAUSE: Duration = Duration::from_secs(1);
/// How long Claude waits for the chat's turn.
const TURN_TIMEOUT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(100);
/// Seconds that Claude waits for a hook's answer: a permission question may wait for
/// the user.
const HOOK_TIMEOUT: u32 = 24 * 60 * 60;

/// Sets the text in the message box aside.
const STASH: &str = "\x13";
pub(super) const ESCAPE: &str = "\x1b";

const HOOKS: [&str; 7] = [
    "UserPromptSubmit",
    "MessageDisplay",
    "PermissionRequest",
    "PostToolUse",
    "Stop",
    "StopFailure",
    "SessionEnd",
];

const NOT_READY: &str = "Claude's terminal is not ready for messages. Answer what it asks, then send the message again.";
const NOT_TAKEN: &str = "Claude's terminal did not take the message. Close the menu or question that is open there, then send it again.";
const MIXED: &str = "Claude's terminal has other text in its message box. Send or clear that, then send the message again.";
const NO_IMAGE: &str = "Claude's terminal did not open the message's image. Clear its message box, then send the message again.";
const OTHER_MODE: &str = "Claude's terminal was switched to another mode than the chat's. Switch it back there with Shift+Tab, then send the message again.";
const OTHER_SESSION: &str =
    "Claude's terminal has gone on to another session. Send the message again.";
const ENDED: &str = "Claude's terminal has ended.";

/// What happens in the terminal, in order.
#[derive(Debug)]
pub(super) enum Happened {
    /// Claude took a message. What came of it is in `history`, from there on.
    Message {
        session: String,
        text: String,
        history: History,
    },
    /// More of the reply; `first` of a new message.
    Text {
        first: bool,
        text: String,
    },
    /// The reply is done, but for as many tasks in the background.
    Done {
        tasks: usize,
    },
    Failed(String),
}

/// A place in a session's history file.
#[derive(Clone, Debug)]
pub(super) struct History {
    pub path: PathBuf,
    pub at: u64,
}

/// A message on its way into the terminal.
struct Writing {
    session: String,
    text: String,
    images: usize,
    taken: oneshot::Sender<Result<(), &'static str>>,
}

/// The terminal of one chat.
pub(super) struct Open {
    /// The session it is on; `None` after it left one, until it says where it is.
    session: Mutex<Option<String>>,
    /// What the app was started with that a turn may want otherwise.
    setup: Vec<String>,
    /// There once the app takes messages.
    ready: PathBuf,
    keys: watch::Sender<Option<Keys>>,
    writing: Mutex<Option<Writing>>,
    /// Decides the running turn's permission questions.
    pub guard: watch::Sender<Option<Guard>>,
    tell: mpsc::UnboundedSender<Happened>,
    /// Read by the running turn.
    pub happened: tokio::sync::Mutex<mpsc::UnboundedReceiver<Happened>>,
    ended: watch::Sender<bool>,
    end: Mutex<Option<oneshot::Sender<String>>>,
    messages: Messages,
    told: mpsc::UnboundedSender<Said>,
}

/// The keys that a terminal sends for pasted text.
fn paste(text: &str) -> String {
    format!("\x1b[200~{text}\x1b[201~")
}

/// `text` as the message box takes it: as text, never as keys or a shell command.
fn typed(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let text: String = text.chars().filter(|c| !c.is_control() || "\n\t".contains(*c)).collect();
    // The space at the end closes a list of files or commands.
    format!("{}{} ", if text.starts_with(['!', '#', '&']) { " " } else { "" }, text.trim_end())
}

/// `prompt` without the marks at its end for the images it came with, and their count.
fn without_images(prompt: &str) -> (&str, usize) {
    let (mut text, mut images) = (prompt.trim_end(), 0);
    while let Some((before, number)) =
        text.strip_suffix(']').and_then(|text| text.rsplit_once("[Image #"))
    {
        if number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
            break;
        }
        (text, images) = (before.trim_end(), images + 1);
    }
    (text, images)
}

/// The arguments that say how the agent works.
pub(super) fn setup(args: &[String]) -> Vec<String> {
    let names =
        ["--model=", "--effort=", "--permission-mode=", "--allowedTools=", "--disallowedTools="];
    args.iter().filter(|arg| names.iter().any(|name| arg.starts_with(name))).cloned().collect()
}

impl Open {
    pub fn is_on(&self, session: &str) -> bool {
        lock(&self.session).as_deref() == Some(session)
    }

    pub fn runs_as(&self, args: &[String]) -> bool {
        self.setup == setup(args)
    }

    pub fn press(&self, keys: &str) -> bool {
        self.keys.borrow().as_ref().is_some_and(|press| press(keys))
    }

    /// Waits until the terminal has ended.
    pub async fn ended(&self) {
        let _ = self.ended.subscribe().wait_for(|ended| *ended).await;
    }

    async fn ready(&self) -> bool {
        let ready = async {
            while self.keys.borrow().is_none() || !self.ready.exists() {
                sleep(POLL).await;
            }
        };
        timeout(READY_TIMEOUT, ready).await.is_ok()
    }

    /// Send `text` with the files `images` as a message of the terminal in `session`.
    pub async fn write(&self, session: &str, text: &str, images: &[String]) -> Result<(), String> {
        if !self.ready().await {
            return Err(NOT_READY.into());
        }
        let text = typed(text);
        let (taken, answer) = oneshot::channel();
        let writing = Writing {
            session: session.into(),
            text: text.trim().into(),
            images: images.len(),
            taken,
        };
        *lock(&self.writing) = Some(writing);
        let write = async {
            let press = async |keys: &str, pause| {
                if !self.press(keys) {
                    return Err(ENDED);
                }
                sleep(pause).await;
                Ok(())
            };
            press(STASH, KEY_PAUSE).await?;
            press(&paste(&text), KEY_PAUSE).await?;
            for path in images {
                // Claude opens an image whose path is pasted alone.
                press(&paste(path), IMAGE_PAUSE).await?;
            }
            press("\r", KEY_PAUSE).await?;
            timeout(TAKEN_TIMEOUT, answer).await.ok().and_then(Result::ok).unwrap_or(Err(NOT_TAKEN))
        };
        let written = tokio::select! {
            written = write => written,
            () = self.ended() => Err(ENDED),
        };
        lock(&self.writing).take();
        written.map_err(str::to_owned)
    }

    /// Answer the hook `event`.
    async fn hook(&self, event: Value) -> Value {
        let text = |key: &str| event[key].as_str().unwrap_or_default();
        let session = text("session_id");
        // What a subagent does is in the reply as its tool call.
        let own = event["agent_id"].as_str().is_none_or(str::is_empty);
        match text("hook_event_name") {
            "UserPromptSubmit" => {
                let answer = self.message(session, &event);
                if answer["decision"].is_null() {
                    // CoC's tools come with the chat's turn, so Claude begins with it.
                    self.turn().await;
                }
                return answer;
            }
            "MessageDisplay" if own => {
                let text = text("delta").to_owned();
                self.tell(Happened::Text { first: event["index"] == 0, text });
            }
            "Stop" => {
                let tasks = event["background_tasks"].as_array().map_or(0, Vec::len);
                self.tell(Happened::Done { tasks });
            }
            "StopFailure" => {
                let error = [text("error_details"), text("last_assistant_message"), text("error")];
                let error = error.into_iter().find(|error| !error.is_empty());
                self.tell(Happened::Failed(error.unwrap_or("Claude could not reply").to_owned()));
            }
            "PermissionRequest" => return self.permission(&event).await,
            // The model would write its answer again.
            "PostToolUse" if stops_after_tool(event["tool_name"].as_str(), !own) => {
                self.tell(Happened::Done { tasks: 0 });
                return json!({ "continue": false, "stopReason": "Follow-up suggestions sent." });
            }
            "SessionEnd" if self.is_on(session) => *lock(&self.session) = None,
            _ => {}
        }
        json!({})
    }

    /// What the running turn's questions go through, once it runs.
    async fn turn(&self) -> Option<Guard> {
        let mut guards = self.guard.subscribe();
        timeout(TURN_TIMEOUT, guards.wait_for(Option::is_some)).await.ok()?.ok()?;
        self.guard.borrow().clone()
    }

    fn tell(&self, happened: Happened) {
        let _ = self.tell.send(happened);
    }

    /// Claude is about to take a message: the chat's, or one that a person wrote.
    fn message(&self, session: &str, event: &Value) -> Value {
        let mut text = event["prompt"].as_str().unwrap_or_default().trim().to_owned();
        let refuse = |reason: &'static str| json!({ "decision": "block", "reason": reason });
        let path = PathBuf::from(event["transcript_path"].as_str().unwrap_or_default());
        let at = std::fs::metadata(&path).map_or(0, |file| file.len());
        let writing = {
            let mut writing = lock(&self.writing);
            let current = writing.as_ref().is_some_and(|writing| text.contains(&writing.text));
            if current {
                writing.take()
            } else {
                None
            }
        };
        let own = writing.is_some();
        if let Some(Writing { session: wanted, text: whole, images, taken }) = writing {
            let (written, opened) = match images {
                0 => (&*text, 0),
                _ => without_images(&text),
            };
            let mode = format!(
                "--permission-mode={}",
                event["permission_mode"].as_str().unwrap_or_default()
            );
            let wrong = match () {
                () if whole != written => Some(MIXED),
                () if images != opened => Some(NO_IMAGE),
                () if wanted != session => Some(OTHER_SESSION),
                () if !self.setup.contains(&mode) => Some(OTHER_MODE),
                () => None,
            };
            if let Some(wrong) = wrong {
                let _ = taken.send(Err(wrong));
                return refuse(wrong);
            }
            let _ = taken.send(Ok(()));
            text = whole;
        }
        *lock(&self.session) = Some(session.to_owned());
        self.tell(Happened::Message {
            session: session.to_owned(),
            text: text.clone(),
            history: History { path, at },
        });
        if !own {
            // A message into a running reply has the `prompt_id` of the one before.
            let id = uuid::Uuid::new_v4().to_string();
            let said = Said { id: id.clone(), thread: session.to_owned(), text, starts: Some(id) };
            self.messages.put(said.clone());
            let _ = self.told.send(said);
        }
        json!({})
    }

    /// What the chat would answer. Without one the terminal's own question stays.
    async fn permission(&self, event: &Value) -> Value {
        let Some(guard) = self.turn().await else { return json!({}) };
        let asked = json!({ "toolName": event["tool_name"], "input": event["tool_input"] });
        let decision = super::provider::permission(&guard, &asked).await;
        json!({ "hookSpecificOutput": {
            "hookEventName": "PermissionRequest",
            "decision": decision,
        } })
    }
}

/// The open terminals, by chat.
#[derive(Clone, Default)]
pub(super) struct Terminals {
    open: Arc<Mutex<HashMap<String, Arc<Open>>>>,
    pub messages: Messages,
}

/// Keeps the terminal in its place until the app has ended.
struct Held {
    terminals: Terminals,
    open: Arc<Open>,
    _files: tempfile::TempDir,
    tasks: [tokio::task::JoinHandle<()>; 2],
}

impl Drop for Held {
    fn drop(&mut self) {
        self.tasks.iter().for_each(tokio::task::JoinHandle::abort);
        lock(&self.terminals.open).retain(|_, open| !Arc::ptr_eq(open, &self.open));
        self.open.keys.send_replace(None);
        self.open.ended.send_replace(true);
    }
}

/// Take the value of the argument `name` out of `args`.
fn take(args: &mut Vec<String>, name: &str) -> Option<String> {
    let at = args.iter().position(|arg| arg == name)?;
    args.remove(at);
    (at < args.len()).then(|| args.remove(at))
}

/// The CLI's arguments as the app takes them, with everything that is secret or long
/// in the private `folder`, and Claude's hooks going to `hook`.
fn app_args(
    folder: &Path,
    mut args: Vec<String>,
    initialize: &Value,
    hook: &Value,
) -> std::io::Result<Vec<String>> {
    args.retain(|arg| {
        let headless = ["--permission-prompt-tool=stdio", "--include-partial-messages"];
        !headless.contains(&arg.as_str()) && !STREAM_JSON_ARGS.contains(&arg.as_str())
    });
    let settings = take(&mut args, "--settings").unwrap_or_default();
    let mut settings: Value = serde_json::from_str(&settings).unwrap_or_else(|_| json!({}));
    let mut hooks: serde_json::Map<String, Value> =
        HOOKS.iter().map(|name| ((*name).to_owned(), json!([{ "hooks": [hook] }]))).collect();
    // Not run before the person trusts the folder.
    let ready = format!("echo ready > \"{}\"", folder.join(READY).display());
    let ready = json!([{ "hooks": [{ "type": "command", "command": ready }] }]);
    hooks.insert("SessionStart".into(), ready);
    settings["hooks"] = Value::Object(hooks);
    // The folders that the chat may use, as settings: the app asks about each
    // `--add-dir` whenever it starts, as it would also run what is set up in there.
    let folders: Vec<String> =
        args.iter().filter_map(|arg| arg.strip_prefix("--add-dir=")).map(str::to_owned).collect();
    args.retain(|arg| !arg.starts_with("--add-dir="));
    settings["permissions"]["additionalDirectories"] = json!(folders);
    // Autopilot was chosen in CoC.
    settings["skipDangerousModePermissionPrompt"] = true.into();

    let whole = initialize["systemPrompt"]
        .as_array()
        .map(|parts| parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n"));
    let files = [
        ("--settings", "settings.json", Some(settings.to_string())),
        ("--mcp-config", "mcp.json", take(&mut args, "--mcp-config")),
        ("--system-prompt-file", "system.md", whole),
        (
            "--append-system-prompt-file",
            "append.md",
            initialize["appendSystemPrompt"].as_str().map(str::to_owned),
        ),
    ];
    for (flag, name, text) in files {
        if let Some(text) = text.filter(|text| !text.is_empty()) {
            let path = folder.join(name);
            std::fs::write(&path, text)?;
            args.extend([flag.to_owned(), path.to_string_lossy().into_owned()]);
        }
    }
    Ok(args)
}

const READY: &str = "ready";

/// Answers Claude's hooks for as long as the terminal is open.
async fn serve(listener: TcpListener, open: Arc<Open>, token: String) {
    let token: Arc<str> = format!("Bearer {token}").into();
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            sleep(POLL).await;
            continue;
        };
        let (open, token) = (Arc::clone(&open), Arc::clone(&token));
        let service = hyper::service::service_fn(move |request: Request<Incoming>| {
            let (open, token) = (Arc::clone(&open), Arc::clone(&token));
            async move { Ok::<_, Infallible>(answer(&open, &token, request).await) }
        });
        tokio::spawn(async move {
            let connection = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service);
            // Dropped, with its question, when Claude hangs up.
            let _ = connection.await;
        });
    }
}

async fn answer(open: &Open, token: &str, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let refused = |status: StatusCode| {
        let mut response = Response::new(Full::default());
        *response.status_mut() = status;
        response
    };
    if request.headers().get(AUTHORIZATION).and_then(|value| value.to_str().ok()) != Some(token) {
        return refused(StatusCode::UNAUTHORIZED);
    }
    let Ok(body) = request.into_body().collect().await else {
        return refused(StatusCode::BAD_REQUEST);
    };
    let Ok(event) = serde_json::from_slice::<Value>(&body.to_bytes()) else {
        return refused(StatusCode::BAD_REQUEST);
    };
    let mut response = Response::new(Full::from(open.hook(event).await.to_string()));
    let json = hyper::header::HeaderValue::from_static("application/json");
    response.headers_mut().insert(hyper::header::CONTENT_TYPE, json);
    response
}

impl Terminals {
    pub fn of(&self, chat: &str) -> Option<Arc<Open>> {
        lock(&self.open).get(chat).cloned()
    }

    /// Whether a terminal is on `session`.
    pub fn is_on(&self, session: &str) -> bool {
        lock(&self.open).values().any(|open| open.is_on(session))
    }

    /// End the chat's terminal, if it has one, and wait until the app has ended.
    pub async fn leave(&self, chat: &str) {
        let Some(open) = self.of(chat) else { return };
        if let Some(end) = lock(&open.end).take() {
            let _ = end.send(String::new());
        }
        if timeout(END_TIMEOUT, open.ended()).await.is_err() {
            eprintln!("[coc-server] chat {chat}: Claude's terminal did not end");
        }
    }

    pub async fn leave_all(&self) {
        let chats: Vec<String> = lock(&self.open).keys().cloned().collect();
        for chat in chats {
            self.leave(&chat).await;
        }
    }

    /// The terminal of `from`, which is on `session` now, is the one of `to`.
    pub fn hand_over(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        let mut open = lock(&self.open);
        if !open.get(from).is_some_and(|open| open.is_on(session)) {
            return Err("Claude's terminal has left the session.".into());
        }
        let moved = open.remove(from).expect("just found");
        open.insert(to.to_owned(), moved);
        Ok(())
    }

    /// The app on the session of `chat`; its turns run there from now on.
    pub async fn app(
        &self,
        chat: &str,
        ready: Ready,
        cwd: String,
        heard: Heard,
    ) -> Result<TerminalApp, String> {
        let failed =
            |error: std::io::Error| format!("Claude's terminal could not be set up: {error}");
        let request = ready.request;
        let ClaudeSpawnOptions { command, args, env, .. } = request.launch;
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        let token = uuid::Uuid::new_v4().to_string();
        let hook = json!({
            "type": "http",
            "url": format!("http://127.0.0.1:{port}/"),
            "headers": { "Authorization": format!("Bearer {token}") },
            "timeout": HOOK_TIMEOUT,
        });
        let files = private_folder("coc-claude-").map_err(failed)?;
        let initialize = request.initialize.as_deref().unwrap_or("{}");
        let initialize = serde_json::from_str(initialize).unwrap_or_default();
        let setup = setup(&args);
        let args = app_args(files.path(), args, &initialize, &hook).map_err(failed)?;
        let mut env = env.unwrap_or_default();
        env.retain(|(name, _)| !name.starts_with("CLAUDE_CODE_SDK_") && !SDK.contains(&&**name));

        let (told, mut written) = mpsc::unbounded_channel::<Said>();
        let messages = self.messages.clone();
        let telling = tokio::spawn(async move {
            while let Some(Said { id, thread, text, .. }) = written.recv().await {
                let message = Written { name: id, session: thread.clone(), text: text.clone() };
                if !heard(message).await {
                    messages.take(&thread, &text, None);
                }
            }
        });
        let (tell, happened) = mpsc::unbounded_channel();
        let (end, ended) = oneshot::channel();
        let open = Arc::new(Open {
            session: Mutex::new(Some(request.session_id)),
            setup,
            ready: files.path().join(READY),
            keys: watch::Sender::new(None),
            writing: Mutex::default(),
            guard: watch::Sender::new(None),
            tell,
            happened: tokio::sync::Mutex::new(happened),
            ended: watch::Sender::new(false),
            end: Mutex::new(Some(end)),
            messages: self.messages.clone(),
            told,
        });
        lock(&self.open).insert(chat.to_owned(), Arc::clone(&open));
        let (keys, pressed) = oneshot::channel();
        let shown = Arc::clone(&open);
        tokio::spawn(async move {
            if let Ok(keys) = pressed.await {
                shown.keys.send_replace(Some(keys));
            }
        });
        let serving = tokio::spawn(serve(listener, Arc::clone(&open), token));
        let held = Held { terminals: self.clone(), open, _files: files, tasks: [telling, serving] };
        Ok(TerminalApp {
            command,
            args,
            env,
            cwd,
            held: Box::new(held),
            end: Some(ended),
            keys: Some(keys),
        })
    }
}

/// Say that an SDK runs the CLI.
const SDK: [&str; 2] = ["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_AGENT_SDK_VERSION"];
