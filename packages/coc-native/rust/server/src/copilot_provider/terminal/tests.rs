//! Copilot's terminal app, played by the core's fake CLI behind a socket, as the
//! app's extension joins it to CoC (skipped when `node` is missing).

use std::process::Stdio;

use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};

use super::super::tests::{host, Host, WAIT};
use super::*;
use crate::chat_turns::{Prepared, Provider, Steer};
use crate::copilot_clis::tests::node;
use crate::turn_guard::Decision;

type Shared<T> = Arc<tokio::sync::Mutex<T>>;

/// The app with its extension.
struct App {
    app: TerminalApp,
    /// The messages that were given to the chat.
    heard: mpsc::UnboundedReceiver<Written>,
    /// The fake CLI's input, and its process.
    cli: Shared<ChildStdin>,
    _process: Child,
    session: String,
}

/// Passes one side's bytes on to the other.
async fn pass(mut from: impl AsyncRead + Unpin, to: Shared<impl AsyncWrite + Unpin>) {
    let mut bytes = [0; 4096];
    while let Ok(count @ 1..) = from.read(&mut bytes).await {
        if to.lock().await.write_all(&bytes[..count]).await.is_err() {
            break;
        }
    }
    let _ = to.lock().await.shutdown().await;
}

fn shared<T>(value: T) -> Shared<T> {
    Arc::new(tokio::sync::Mutex::new(value))
}

impl Host {
    fn on(&self, prompt: &str, session: &str) -> Prepared {
        let mut turn = self.turn(prompt);
        turn.settings.session_id = Some(session.to_owned());
        turn
    }

    /// Open the terminal for `turn`, up to where the app starts.
    async fn open(&self, turn: &Prepared) -> (TerminalApp, mpsc::UnboundedReceiver<Written>) {
        let (_, _, program) = installed(self.clis.home.path(), "1.0.0");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, "").unwrap();
        let (told, heard) = mpsc::unbounded_channel();
        let hear: Heard = Arc::new(move |written| {
            let _ = told.send(written);
            Box::pin(async { true })
        });
        let app = self.provider.terminal("chat", Some(turn), hear).await.unwrap().unwrap();
        assert_eq!(app.command, program.to_string_lossy());
        (app, heard)
    }

    async fn terminal(&self, session: &str) -> App {
        let (app, heard) = self.open(&self.on("", session)).await;
        let (cli, process) = self.join(&app, session).await;
        App { app, heard, cli, _process: process, session: session.to_owned() }
    }

    /// What the extension does in `session`, for as long as the process lives.
    async fn join(&self, app: &TerminalApp, session: &str) -> (Shared<ChildStdin>, Child) {
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../core/tests/fixtures/copilot/fake-cli.cjs");
        let mut process = Command::new(node().unwrap())
            .arg(script)
            .env("FAKE_COPILOT_LOG", self.data.path().join("cli.log"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (port, token) = address(app);
        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let hello = format!("{token} {session} {}\n", process.id().unwrap());
        socket.write_all(hello.as_bytes()).await.unwrap();
        let (read, write) = socket.into_split();
        let cli = shared(process.stdin.take().unwrap());
        tokio::spawn(pass(read, Arc::clone(&cli)));
        tokio::spawn(pass(process.stdout.take().unwrap(), shared(write)));
        (cli, process)
    }

    async fn says(&self, prompt: &str, session: &str) -> String {
        self.run(self.on(prompt, session)).await.0.text
    }
}

/// The argument after `name`.
fn after(app: &TerminalApp, name: &str) -> String {
    let at = app.args.iter().position(|arg| arg == name).unwrap();
    app.args[at + 1].clone()
}

/// Where the extension joins CoC, and its token.
fn address(app: &TerminalApp) -> (u16, String) {
    let file = Path::new(&after(app, "--plugin-dir")).join("extensions/chat/coc.json");
    let coc: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    (coc["port"].as_u64().unwrap() as u16, coc["token"].as_str().unwrap().to_owned())
}

impl App {
    /// Write `text` in the terminal, into the running reply if it `joins` that.
    async fn write(&self, text: &str, joins: bool) {
        let mode = if joins { json!("immediate") } else { Value::Null };
        let params = json!({ "sessionId": self.session, "prompt": text, "mode": mode });
        let message = json!({
            "jsonrpc": "2.0", "id": "typed", "method": "session.send", "params": params,
        });
        let message = message.to_string();
        let frame = format!("Content-Length: {}\r\n\r\n{message}", message.len());
        self.cli.lock().await.write_all(frame.as_bytes()).await.unwrap();
    }

    /// The session and text of the next message that is given to the chat.
    async fn hears(&mut self) -> (String, String) {
        let written = timeout(WAIT, self.heard.recv()).await.expect("a message").unwrap();
        (written.session, written.text)
    }

    /// `/new` in the terminal: the extension comes back in another session.
    async fn go_on(&mut self, host: &Host, session: &str) {
        (self.cli, self._process) = host.join(&self.app, session).await;
        self.session = session.to_owned();
        let joined = async {
            while !host.sent("session.resume").iter().any(|sent| sent["sessionId"] == session) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(WAIT, joined).await.expect("CoC joins it");
    }

    /// Why the app has to end.
    async fn ends(&mut self) -> String {
        timeout(WAIT, self.app.end.as_mut().unwrap()).await.expect("an end").unwrap()
    }
}

#[tokio::test]
async fn the_chat_and_the_terminal_share_one_session() {
    let host = host!();
    let mut app = host.terminal("s1").await;
    for arg in ["--mode=interactive", "--resume=s1", "--no-auto-update"] {
        assert!(app.app.args.iter().any(|given| given == arg), "{:?}", app.app.args);
    }
    assert_eq!(host.says("hello", "s1").await, "echo: hello");
    let sent = &host.sent("session.send")[0];
    assert!(sent["clientTurnId"].as_str().unwrap().starts_with("coc-"));
    // It leaves the terminal in the mode it was in.
    let modes = host.sent("session.mode.set");
    assert_eq!(modes.iter().map(|m| &m["mode"]).collect::<Vec<_>>(), ["interactive", "plan"]);

    app.write("typed", false).await;
    assert_eq!(app.hears().await, ("s1".into(), "typed".into()));
    assert!(host.provider.has_message("s1", "typed"));
    assert_eq!(host.says("typed", "s1").await, "echo: typed");
    // The chat only follows that one, and does not hear its own.
    assert_eq!(host.sent("session.send").len(), 2);
    assert_eq!(host.sent("session.mode.set").len(), 2);
    assert!(app.heard.try_recv().is_err());
}

#[tokio::test]
async fn a_message_of_the_terminal_joins_the_running_turn_once() {
    let host = host!();
    let mut app = host.terminal("s1").await;
    let mut running = host.start(host.on("please wait", "s1"), Decision::Deny);
    running.session().await;
    while host.sent("session.send").is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    app.write("also this", true).await;
    assert_eq!(app.hears().await.1, "also this");
    let (taken, answer) = oneshot::channel();
    let steer = Steer { text: "also this".into(), attachments: Vec::new(), taken };
    let _ = running.steers.send(steer);
    assert!(timeout(WAIT, answer).await.unwrap().unwrap());
    assert_eq!(running.end().await.0.text, "steered: also this");
    assert_eq!(host.sent("session.send").len(), 2);
}

#[tokio::test]
async fn a_new_session_in_the_terminal_leaves_the_chat_its_own() {
    let host = host!();
    let mut app = host.terminal("s1").await;
    assert_eq!(host.says("one", "s1").await, "echo: one");
    app.go_on(&host, "s2").await;
    app.write("typed", false).await;
    assert_eq!(app.hears().await, ("s2".into(), "typed".into()));
    assert_eq!(host.sent("sessions.close"), [json!({ "sessionId": "s1" })]);
    // The chat goes on in a CLI of its own.
    assert_eq!(host.says("two", "s1").await, "echo: two");
    let resumed = host.sent("session.resume");
    let resumed: Vec<_> = resumed.iter().map(|sent| sent["sessionId"].as_str().unwrap()).collect();
    assert_eq!(resumed, ["s1", "s2", "s1"]);

    host.provider.let_go("chat").await.unwrap();
    assert!(host.provider.hand_over("chat", "other", "s1").is_err(), "it has left that one");
    host.provider.hand_over("chat", "other", "s2").unwrap();
    assert!(host.provider.let_go("chat").await.is_err());
    assert!(host.provider.let_go("other").await.is_ok());
}

#[tokio::test]
async fn only_who_has_the_token_joins() {
    let host = host!();
    let (app, _heard) = host.open(&host.on("", "s1")).await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = Path::new(&after(&app, "--plugin-dir")).metadata().unwrap().permissions();
        assert_eq!(mode.mode() & 0o077, 0, "only this user can read the token");
    }
    let mut socket = TcpStream::connect(("127.0.0.1", address(&app).0)).await.unwrap();
    socket.write_all(b"guess s1 1\n").await.unwrap();
    let mut answer = Vec::new();
    // Closed, whether with an end or an error.
    let _ = timeout(WAIT, socket.read_to_end(&mut answer)).await.expect("closed");
    assert!(answer.is_empty());
    let _joined = host.join(&app, "s1").await;
    assert_eq!(host.says("hello", "s1").await, "echo: hello");
}

#[tokio::test]
async fn the_app_ends_with_a_reason_when_coc_can_not_join_it() {
    let host = host!();
    let mut app = host.terminal("denied").await;
    assert_eq!(app.ends().await, DENIED);
    drop(app);
    let mut app = host.terminal("missing").await;
    let reason = app.ends().await;
    assert!(reason.starts_with("CoC can't join this terminal: "), "{reason}");
    drop(app);
    // The chat goes on without a terminal.
    assert_eq!(host.says("hello", "s1").await, "echo: hello");
}

#[tokio::test]
async fn leaving_the_chat_ends_its_terminal() {
    let host = host!();
    let mut app = host.terminal("s1").await;
    let provider = host.provider.clone();
    let left = tokio::spawn(async move { provider.leave("chat").await });
    assert_eq!(app.ends().await, "");
    assert!(!left.is_finished(), "until the app has ended");
    drop(app);
    timeout(WAIT, left).await.unwrap().unwrap();
    assert!(host.provider.let_go("chat").await.is_err());
}

#[tokio::test]
async fn the_app_gets_the_chats_mcp_servers_when_it_starts() {
    let host = host!();
    let mut turn = host.on("", "s1");
    let servers = json!({ "a": { "type": "http", "url": "http://a.example" } });
    turn.settings.mcp_servers = servers.as_object().cloned();
    let (app, _heard) = host.open(&turn).await;
    let file = after(&app, "--additional-mcp-config");
    let given = std::fs::read_to_string(file.trim_start_matches('@')).unwrap();
    let given: Value = serde_json::from_str(&given).unwrap();
    assert_eq!(given["mcpServers"]["a"]["url"], "http://a.example");
}

#[test]
fn old_versions_of_the_app_are_deleted() {
    let home = tempfile::tempdir().unwrap();
    let paths = [("copilot-1", 40), ("copilot-2", 1), ("copilot-3", 40), ("other", 40)];
    let paths = paths.map(|(name, days)| {
        let path = home.path().join(name);
        std::fs::create_dir(&path).unwrap();
        let time = std::time::SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60);
        let _ = std::fs::File::open(&path).and_then(|folder| folder.set_modified(time));
        path
    });
    forget_old(home.path(), "3");
    // Windows opens no folder to change its time.
    assert_eq!(paths.map(|path| path.exists()), [cfg!(windows), true, true, true]);
}
