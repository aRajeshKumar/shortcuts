//! The binary end to end: its options, how it starts and stops, its exit codes
//! and the data folder it opens.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, TcpStream, UdpSocket};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use coc_native_core::plugins::tar::gunzip;
use coc_native_core::sqlite::{Database, Parameters, Row, Value};
use coc_native_core::store::process::insert_process;
use coc_native_core::store::schema;

const BIN: &str = env!("CARGO_BIN_EXE_coc-server");
const WAIT: Duration = Duration::from_secs(30);

struct Front {
    child: Child,
    lines: mpsc::Receiver<String>,
}

impl Front {
    /// `flags` are the program's own options, `extra` those of `coc serve`. The
    /// Node program it is given does not exist: a start never needs one.
    fn start(extra: &[&str], flags: &[&str], env: &[(&str, &str)]) -> Self {
        // The user's own files stay out of it.
        let home = concat!(env!("CARGO_TARGET_TMPDIR"), "/home");
        let entry = concat!(env!("CARGO_TARGET_TMPDIR"), "/no-coc/dist/index.js");
        let mut child = Command::new(BIN)
            .envs(["HOME", "USERPROFILE"].map(|name| (name, home)))
            .envs(env.iter().copied())
            .args(["--node", "no-such-node", "--entry", entry])
            .args(if flags.contains(&"--port") { &[][..] } else { &["--port", "0"][..] })
            .args(flags)
            .arg("--")
            .args(extra)
            .stdin(if flags.contains(&"--forward-stdin") { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let (tx, lines) = mpsc::channel();
        let stderr = child.stderr.take().unwrap();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
        Self { child, lines }
    }

    /// With the data folder `data`.
    fn with_data(data: &Path) -> Self {
        Self::start(&["--data-dir", data.to_str().unwrap()], &[], &[])
    }

    /// With a data folder that these tests share.
    fn shared(flags: &[&str], env: &[(&str, &str)]) -> Self {
        let data = concat!(env!("CARGO_TARGET_TMPDIR"), "/shared-data");
        Self::start(&["--data-dir", data], flags, env)
    }

    /// Waits for the stderr line starting with `prefix` and answers the rest.
    fn line(&self, prefix: &str) -> String {
        let deadline = Instant::now() + WAIT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let line =
                self.lines.recv_timeout(left).unwrap_or_else(|_| panic!("no {prefix:?} line"));
            if let Some(rest) = line.strip_prefix(prefix) {
                return rest.to_owned();
            }
        }
    }

    fn port(&self) -> u16 {
        let url = self.line("[coc-server] listening on http://");
        url.rsplit(':').next().unwrap().parse().unwrap()
    }

    #[cfg(unix)]
    fn signal(&self, signal: libc::c_int) {
        // SAFETY: kill(2) on our own unreaped child.
        assert_eq!(unsafe { libc::kill(self.child.id() as libc::pid_t, signal) }, 0);
    }

    /// Asks it to stop, through the parent's control channel.
    fn stop(&mut self) {
        drop(self.child.stdin.take());
        assert_eq!(self.wait().code(), Some(0));
    }

    fn wait(&mut self) -> ExitStatus {
        let deadline = Instant::now() + WAIT;
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < deadline, "coc-server did not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Front {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A plain HTTP/1.1 GET with `Connection: close`; answers (status, body).
fn get(port: u16, path: &str) -> (u16, String) {
    get_from(IpAddr::from([127, 0, 0, 1]), port, path)
}

fn get_from(ip: IpAddr, port: u16, path: &str) -> (u16, String) {
    let mut stream = TcpStream::connect((ip, port)).unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    write!(stream, "GET {path} HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let status = response[9..12].parse().unwrap();
    let body = response.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default();
    (status, body)
}

/// An open page: the `changes` of `EventService.Watch`.
struct Page {
    stream: TcpStream,
    heard: String,
}

impl Page {
    fn watch(port: u16, topics: &[&str]) -> Self {
        let changes = serde_json::json!({ "id": "c", "changes": { "topics": topics } });
        let message = serde_json::json!({ "subscriptions": [changes] }).to_string();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(WAIT)).unwrap();
        write!(
            stream,
            "POST /rpc/coc.v1.EventService/Watch HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Type: application/connect+json\r\nContent-Length: {}\r\n\r\n",
            message.len() + 5
        )
        .unwrap();
        stream.write_all(&[0]).unwrap();
        stream.write_all(&u32::try_from(message.len()).unwrap().to_be_bytes()).unwrap();
        stream.write_all(message.as_bytes()).unwrap();
        Self { stream, heard: String::new() }
    }

    /// Waits for `text`, and forgets what came up to it.
    fn hears(&mut self, text: &str) {
        let mut buffer = [0; 4096];
        let started = Instant::now();
        loop {
            if let Some(at) = self.heard.find(text) {
                self.heard.drain(..at + text.len());
                return;
            }
            // Heartbeats come for ever.
            assert!(started.elapsed() < WAIT, "no {text}: {}", self.heard);
            let read = self.stream.read(&mut buffer);
            let read = read.unwrap_or_else(|error| panic!("no {text}: {error}: {}", self.heard));
            assert!(read > 0, "no {text}: {}", self.heard);
            self.heard.push_str(&String::from_utf8_lossy(&buffer[..read]));
        }
    }
}

/// A JSON POST with `Connection: close`; answers (status, body).
fn post_json(ip: IpAddr, port: u16, path: &str, body: &str) -> (u16, String) {
    let mut stream = TcpStream::connect((ip, port)).unwrap();
    stream.set_read_timeout(Some(WAIT)).unwrap();
    write!(
        stream,
        "POST {path} HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Type: application/json\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let status = response[9..12].parse().unwrap();
    let body = response.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default();
    (status, body)
}

const CHECK_CLAUDE_PROXY: &str = "/rpc/coc.v1.SettingService/CheckClaudeProxy";

/// This machine's address on its default route, if it has one (no packet is
/// sent: connecting a UDP socket only picks the source address).
fn non_loopback_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// A wildcard bind serves clients on other addresses, too.
#[test]
fn answers_on_every_address_it_binds() {
    let front = Front::shared(&["--host", "0.0.0.0", "--port", "0"], &[]);
    let port = front.port();
    front.line("[coc-server] ready");
    for ip in [Some(IpAddr::from([127, 0, 0, 1])), non_loopback_ip()].into_iter().flatten() {
        let (status, body) = post_json(ip, port, CHECK_CLAUDE_PROXY, "{}");
        assert_eq!(status, 400, "{ip}: {body}");
        assert!(body.contains("Enter the proxy address first."), "{ip}: {body}");
    }
}

/// A setting of a Node server stops the start before anything listens.
#[test]
fn a_part_left_to_node_stops_the_start() {
    for switch in ["COC_STORE_OWNER_QUEUE", "COC_TURN_OWNER_CLAUDE"] {
        let mut front = Front::shared(&[], &[(switch, "node")]);
        let error = front.line("[coc-server] CoC can't start: ");
        assert!(error.contains(&format!("{switch}=node")), "{error}");
        assert_eq!(front.wait().code(), Some(78));
    }
}

/// Requests sent as soon as it listens wait for the start.
#[test]
fn a_request_during_the_start_is_answered_after_it() {
    let front = Front::shared(&[], &[]);
    let localhost = IpAddr::from([127, 0, 0, 1]);
    let (status, body) = post_json(localhost, front.port(), CHECK_CLAUDE_PROXY, "{}");
    assert!(status == 400 && body.contains("Enter the proxy address first."), "{status} {body}");
}

#[test]
fn runs_without_node() {
    let front = Front::shared(&[], &[]);
    let port = front.port();
    front.line("[coc-server] ready");

    let (status, body) = get(port, "/api/repos/no-such-address");
    assert_eq!(status, 404);
    assert!(body.contains("API route not found: /api/repos/no-such-address"), "{body}");
    let (status, body) = get(port, "/api/workspaces/%ZZ/info");
    assert_eq!((status, &*body), (400, r#"{"error":"Invalid request address"}"#));

    let localhost = IpAddr::from([127, 0, 0, 1]);
    let (status, body) = post_json(localhost, port, "/some/page/secret-name", "{}");
    assert_eq!((status, &*body), (404, r#"{"error":"Not Found"}"#));

    // Connect's answer to a method that no server has.
    let unknown = post_json(localhost, port, "/rpc/coc.v1.ServerService/NoSuchMethod", "{}");
    assert_eq!(unknown, (404, String::new()));
    // A batch of reads answers as a stream, so it is asked as one.
    let batch = post_json(localhost, port, "/rpc/coc.v1.ServerService/BatchReads", "{}");
    assert_eq!(batch, (415, String::new()));
}

/// Other CoC servers reach this one: the event channel opens at
/// the start, and what they send is handled here.
#[test]
fn takes_other_servers_events() {
    let dir = tempfile::tempdir().unwrap();
    let front = Front::with_data(dir.path());
    let port = front.port();
    front.line("[coc-server] ready");
    assert!(dir.path().join("peer-channel.db").is_file());

    let event = |id: &str, kind: &str, payload: &str, seq: u32| serde_json::json!({ "id": id, "type": kind, "payloadJson": payload, "seq": seq.to_string(), "epoch": "e" });
    let deliver = serde_json::json!({
        "from": "there",
        "events": [
            event("1", "project.message.check", r#"{"project":"no-such-project"}"#, 1),
            event("2", "project.message", r#"{"project":"p"}"#, 2),
            event("3", "something.newer", "{}", 3),
        ],
    });
    let localhost = IpAddr::from([127, 0, 0, 1]);
    let path = "/rpc/coc.v1.PeerService/Deliver";
    let (status, body) = post_json(localhost, port, path, &deliver.to_string());
    assert_eq!(status, 200, "{body}");
    // Refusals are answers, so the sender sends none of them again.
    assert_eq!(body.matches(r#""accepted":true"#).count(), 3, "{body}");
    assert!(body.contains("The project has no project chat that can take messages."), "{body}");
    assert!(body.contains("malformed project message"), "{body}");
}

/// The settings say whether `/mcp` is on, and `--mcp` has it on whatever they say.
#[test]
fn serves_mcp() {
    let data = tempfile::tempdir().unwrap();
    std::fs::write(data.path().join("config.yaml"), "features:\n  mcpServer: false\n").unwrap();
    let data = data.path().to_str().unwrap();
    for (option, status) in [(None, 404), (Some("--mcp"), 405)] {
        let options: Vec<&str> = ["--data-dir", data].into_iter().chain(option).collect();
        let front = Front::start(&options, &[], &[]);
        let port = front.port();
        front.line("[coc-server] ready");
        let (given, body) = get(port, "/mcp");
        assert_eq!(given, status, "{option:?}: {body}");
    }
}

/// The settings, the chats and the dashboard come from the data folder.
#[test]
fn opens_its_data_folder() {
    let dir = tempfile::tempdir().unwrap();
    let lib = dir.path().join("lib");
    let dist = lib.join("coc").join("dist");
    let dashboard = dist.join("server").join("spa").join("client").join("dist");
    std::fs::create_dir_all(&dashboard).unwrap();
    std::fs::write(dashboard.join("bundle.js"), "let page;").unwrap();
    std::fs::write(dashboard.join("bundle.css"), "body {}").unwrap();
    let modules = lib.join("node_modules").join("@plusplusoneplusplus");
    let shipped = modules.join("forge").join("resources").join("bundled-skills").join("grill-me");
    std::fs::create_dir_all(&shipped).unwrap();
    std::fs::write(shipped.join("SKILL.md"), "---\nname: grill-me\n---\n").unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir(&data).unwrap();
    std::fs::write(data.join("config.yaml"), "serve:\n  serverName: Lab\n").unwrap();
    // Old copies of a skill CoC removed, one of them Codex's.
    let golden = include_str!("../../core/tests/fixtures/skills/golden.json");
    let golden: serde_json::Value = serde_json::from_str(golden).unwrap();
    let samples = golden["parse"].as_array().unwrap();
    let is_removed = |label: &str| label.ends_with("bundled-skills/kb-refresh/SKILL.md");
    let sample = samples.iter().find(|it| is_removed(it["label"].as_str().unwrap())).unwrap();
    let home = Path::new(env!("CARGO_TARGET_TMPDIR")).join("home");
    let removed = [&data, &home.join(".codex")].map(|dir| dir.join("skills").join("kb-refresh"));
    for copy in &removed {
        std::fs::create_dir_all(copy).unwrap();
        std::fs::write(copy.join("SKILL.md"), sample["content"]["utf8"].as_str().unwrap()).unwrap();
        let marker = r#"{"source":"coc-bundled","name":"kb-refresh"}"#;
        std::fs::write(copy.join(".coc-skill.json"), marker).unwrap();
    }
    let account = r#"{"id":"github:github.com/me","provider":"github","host":"github.com","login":"me","source":"pat","addedAt":"2026-01-01T00:00:00.000Z"}"#;
    let accounts = format!(r#"{{"version":1,"accounts":[{account}]}}"#);
    std::fs::write(data.join("accounts.json"), accounts).unwrap();
    let old_paste = data.join("repos").join("gone").join("paste-context").join("a.txt");
    std::fs::create_dir_all(old_paste.parent().unwrap()).unwrap();
    let day = Duration::from_secs(24 * 60 * 60);
    let pasted = std::fs::File::create(&old_paste).unwrap();
    pasted.set_modified(std::time::SystemTime::now() - day).unwrap();
    drop(pasted);
    let outputs = data.join("repos").join("ws").join("outputs");
    std::fs::create_dir_all(&outputs).unwrap();
    for chat in ["kept", "gone"] {
        std::fs::write(outputs.join(format!("{chat}.md")), "output").unwrap();
    }
    let database = Database::open(data.join("processes.db").to_str().unwrap(), false).unwrap();
    schema::initialize(&database).unwrap();
    let chat: Row = [
        ("id", "kept"),
        ("workspace_id", "ws"),
        ("status", "completed"),
        ("type", "chat"),
        ("start_time", "2026-01-01T00:00:00.000Z"),
        ("last_event_at", "2026-01-01T00:00:00.000Z"),
    ]
    .map(|(column, value)| (column.to_owned(), Value::Text(value.to_owned())))
    .into_iter()
    .collect();
    insert_process(&database, &chat, &[]).unwrap();
    drop(database);
    let script = dist.join("index.js");
    std::fs::write(&script, "").unwrap();
    // An installed `coc` is a link to it.
    #[cfg(unix)]
    let entry = {
        let link = dir.path().join("bin").join("coc");
        std::fs::create_dir(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&script, &link).unwrap();
        link
    };
    #[cfg(not(unix))]
    let entry = script;
    let data_option = ["--data-dir", data.to_str().unwrap()];
    let front = Front::start(&data_option, &["--entry", entry.to_str().unwrap()], &[]);
    let port = front.port();
    assert_eq!(front.line("[coc-server] data folder: "), data.display().to_string());
    front.line("[coc-server] ready");
    let (status, page) = get(port, "/");
    assert_eq!(status, 200, "{page}");
    assert!(page.contains("Lab"), "{page}");
    assert!(data.join("processes.db").is_file());

    let localhost = IpAddr::from([127, 0, 0, 1]);
    let ask = |method: &str, request: &str| {
        let path = format!("/rpc/coc.v1.{method}");
        let (status, body) = post_json(localhost, port, &path, request);
        assert_eq!(status, 200, "{method}: {body}");
        serde_json::from_str::<serde_json::Value>(&body).unwrap()
    };
    let server = ask("ServerService/GetServer", "{}")["server"].take();
    assert_eq!((&server["name"], &server["version"]), (&"Lab".into(), &"dev".into()));
    assert_eq!(server["dataDir"], data.to_str().unwrap());
    let methods = server["methods"].as_array().unwrap();
    assert!(methods.contains(&"coc.v1.ServerService/GetServer".into()), "{methods:?}");
    let settings =
        ask("SettingService/GetSettings", r#"{"scope":{"kind":"SETTING_SCOPE_KIND_SERVER"}}"#);
    assert_eq!(settings["values"]["serve"]["serverName"], "Lab", "{settings}");

    let mut page = Page::watch(port, &["repos", "notes", "tasks"]);
    page.hears(r#""synced":true"#);

    let folder = dir.path().join("repo");
    let init = Command::new("git").args(["init", "-q"]).arg(&folder).status();
    assert!(init.unwrap().success());
    std::fs::write(folder.join("a.txt"), "hi").unwrap();
    let remote = "https://github.com/me/repo.git";
    let create = serde_json::json!({ "rootPath": folder, "remoteUrl": remote });
    let repo = ask("ProjectService/CreateRepo", &create.to_string())["repo"].take();
    let status = ask("GitService/GetStatus", &format!(r#"{{"repoId":{}}}"#, repo["id"]));
    assert_eq!(status["changes"][0]["path"], "a.txt", "{status}");
    assert_eq!(status["rootPath"], repo["rootPath"]);
    let root = serde_json::json!({ "kind": "ROOT_KIND_REPO", "id": repo["id"] });
    let file = serde_json::json!({ "root": root, "path": "a.txt" });
    assert_eq!(ask("FileService/GetFile", &file.to_string())["content"], "hi");
    let id = repo["id"].as_str().unwrap();
    let address = format!("/api/raw?root=repo&id={id}&download=1&path=a.txt");
    assert_eq!(get(port, &address), (200, "hi".into()));

    // Open pages hear of the repo, and of its notes and tasks when files change.
    let of_repo = format!(r#""workspaceIds":["{id}"]"#);
    page.hears(&format!(r#"{{"topic":"repos",{of_repo}}}"#));
    for (file, changed) in [
        ("notes/plan.md", format!(r#"{{"topic":"notes",{of_repo}"#)),
        ("tasks/one.md", format!(r#"{{"topic":"tasks",{of_repo}"#)),
    ] {
        let file = data.join("repos").join(id).join(file);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, "text").unwrap();
        page.hears(&changed);
    }

    // Git's credential helper learns of the repo before the call is answered.
    let roots = std::fs::read_to_string(data.join("accounts-git-roots.json")).unwrap();
    assert!(roots.contains(&format!(r#""repoId":{}"#, repo["id"])), "{roots}");
    assert!(!old_paste.exists());
    assert!(outputs.join("kept.md").exists());
    assert!(!outputs.join("gone.md").exists(), "its chat is gone");

    // The log is where Node's is.
    let log = std::fs::read_to_string(data.join("logs").join("coc-service.ndjson")).unwrap();
    assert!(log.contains(r#""component":"coc-server","msg":"data folder: "#), "{log}");

    let (status, health) = get(port, "/api/health");
    assert_eq!(status, 200, "{health}");
    let health: serde_json::Value = serde_json::from_str(&health).unwrap();
    // The workspaces that are there without a repo, and the skills CoC ships.
    let all = ask("ProjectService/ListRepos", r#"{"all":true}"#);
    let ids: Vec<_> = all["repos"].as_array().unwrap().iter().map(|repo| &repo["id"]).collect();
    for id in ["global-workspace-00", "my_work"] {
        assert!(ids.contains(&&serde_json::Value::from(id)), "{ids:?}");
    }
    assert!(data.join("global-workspace").is_dir());
    assert!(!data.join("repos").join("my_work").join("notes").exists(), "My Work is off");
    let appears = |file: &Path| {
        let started = Instant::now();
        while !file.is_file() {
            assert!(started.elapsed() < Duration::from_secs(20), "no {}", file.display());
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    appears(&data.join("skills").join("grill-me").join("SKILL.md"));
    // Codex is off here; its own app would still load the copy.
    for copy in &removed {
        let started = Instant::now();
        while copy.exists() {
            assert!(started.elapsed() < Duration::from_secs(20), "kept {}", copy.display());
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    let turn_on =
        r#"{"scope":{"kind":"SETTING_SCOPE_KIND_SERVER"},"values":{"myWork.enabled":true}}"#;
    ask("SettingService/UpdateSettings", turn_on);
    appears(&data.join("repos").join("my_work").join("notes").join("Action Items.md"));

    assert_eq!((&health["status"], &health["processCount"]), (&"ok".into(), &1.into()));
    assert_eq!(health["serverIdentity"], server["identity"]);

    // What this server asks itself is not for its clients.
    for path in ["query/data-dir", "stream/changes"] {
        let path = format!("/{path}");
        let (status, body) = post_json(localhost, port, &path, "{}");
        assert_eq!(status, 404, "{body}");
    }

    // A wipe deletes the chats and repos, and open pages hear of it.
    let mut page = Page::watch(port, &["schedules", "queue", "chats"]);
    page.hears(r#""synced":true"#);
    let deleted = ask("ServerService/WipeData", "{}")["deleted"].take();
    assert_eq!(deleted["processes"], "1", "{deleted}");
    assert!(deleted.get("errors").is_none(), "{deleted}");
    page.hears(r#""topic":"schedules""#);
    let all = ask("ProjectService/ListRepos", r#"{"all":true}"#);
    assert!(!all.to_string().contains(folder.to_str().unwrap()), "{all}");
}

#[test]
fn a_data_folder_has_one_server_at_a_time() {
    let dir = tempfile::tempdir().unwrap();
    let start = || Front::with_data(dir.path());
    let mut first = start();
    first.line("[coc-server] ready");
    let mut second = start();
    let reason = second.line("[coc-server] CoC can't start: ");
    assert!(reason.contains("another CoC server uses the data folder"), "{reason}");
    assert_eq!(second.wait().code(), Some(69));

    // A killed one leaves the folder free.
    first.child.kill().unwrap();
    first.child.wait().unwrap();
    start().line("[coc-server] ready");
}

#[test]
fn a_config_file_it_cannot_read_stops_the_start() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("config.yaml"), "serve: [").unwrap();
    let mut front = Front::with_data(dir.path());
    front.line("[coc-server] CoC can't start: ");
    assert_eq!(front.wait().code(), Some(78));
}

#[test]
fn a_control_channel_that_ends_stops_the_server() {
    let mut front = Front::shared(&["--forward-stdin"], &[]);
    front.line("[coc-server] ready");
    drop(front.child.stdin.take());
    assert_eq!(front.wait().code(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_signal_stops_the_server() {
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        let mut front = Front::shared(&[], &[]);
        front.line("[coc-server] ready");
        front.signal(signal);
        assert_eq!(front.wait().code(), Some(0), "signal {signal}");
    }
}

/// `RestartServer` under the serve loop: the loop is asked to build, and the
/// server keeps running until it stops it.
#[cfg(unix)]
#[test]
fn a_restart_asks_the_serve_loop_to_build_first() {
    let script = "trap 'exit 7' USR1; echo ready; while :; do sleep 0.05; done";
    let mut serve_loop =
        Command::new("sh").args(["-c", script]).stdout(Stdio::piped()).spawn().unwrap();
    let mut ready = String::new();
    BufReader::new(serve_loop.stdout.as_mut().unwrap()).read_line(&mut ready).unwrap();
    let pid = serve_loop.id().to_string();
    let front = Front::shared(&[], &[("COC_SERVE_LOOP_PID_VIA_FRONT", pid.as_str())]);
    let port = front.port();
    front.line("[coc-server] ready");

    let restart = "/rpc/coc.v1.ServerService/RestartServer";
    let localhost = IpAddr::from([127, 0, 0, 1]);
    assert_eq!(post_json(localhost, port, restart, "{}"), (200, "{}".to_owned()));
    assert_eq!(serve_loop.wait().unwrap().code(), Some(7), "the loop got the signal");
    assert_eq!(
        post_json(localhost, port, CHECK_CLAUDE_PROXY, "{}").0,
        400,
        "the server still runs"
    );
}

#[test]
fn a_chat_database_it_cannot_move_stops_the_start_with_the_reason_last() {
    let folder = tempfile::tempdir().unwrap();
    let chats = folder.path().join("processes.db");
    let damaged = "not a database. ".repeat(1024);
    std::fs::write(&chats, &damaged).unwrap();
    let mut front = Front::with_data(folder.path());
    let reason = front.line("[coc-server] CoC can't start: ");
    assert!(reason.contains("Your chats are unchanged"), "{reason}");
    assert_eq!(front.wait().code(), Some(78));
    assert_eq!(front.lines.recv_timeout(WAIT).ok(), None);
    assert_eq!(std::fs::read_to_string(&chats).unwrap(), damaged);
    assert!(!folder.path().join("processes.db.before-rust").exists());
}

/// The chat database that the desktop app 3.5.91, the last release that kept it
/// in Node, wrote: chats and queued tasks made through its API, and 40 older
/// chats with tool calls put into its tables.
fn release_database() -> tempfile::TempDir {
    let folder = tempfile::tempdir().unwrap();
    let chats = gunzip(include_bytes!("fixtures/release-3.5.91.db.gz")).unwrap();
    std::fs::write(folder.path().join("processes.db"), chats).unwrap();
    folder
}

/// What a start leaves as it was: all but the finished tasks, which it drops
/// from the queue, and the folders of CoC's own two repos.
fn chats_of(database: &Path) -> Vec<String> {
    let mut rows = rows(database);
    rows.retain(|row| !row.starts_with("queue_tasks: ") && !row.starts_with("workspaces: "));
    rows
}

/// Every row of every table, the search index's own ones too.
fn rows(database: &Path) -> Vec<String> {
    let database = Database::open(database, false).unwrap();
    let all = |sql: &str| database.prepare(sql).all(&Parameters::None).unwrap();
    let tables = all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    let mut rows = Vec::new();
    for table in tables {
        let Value::Text(name) = &table["name"] else { panic!("a table without a name") };
        let found = all(&format!("SELECT * FROM \"{name}\""));
        rows.extend(found.iter().map(|row| format!("{name}: {row:?}")));
    }
    database.close().unwrap();
    rows
}

fn open_chats(folder: &Path) -> Front {
    Front::start(&["--data-dir", folder.to_str().unwrap()], &["--forward-stdin"], &[])
}

const MOVING: &str = "[coc-server] moving the chat database: ";

#[test]
fn the_last_release_s_chats_move() {
    let folder = release_database();
    let chats = folder.path().join("processes.db");
    let (before, all) = (chats_of(&chats), rows(&chats));
    assert!(before.len() > 700, "{}", before.len());
    let start = || {
        let mut front = open_chats(folder.path());
        let mut said = Vec::new();
        loop {
            let line = front.lines.recv_timeout(WAIT).unwrap();
            if line.starts_with("[coc-server] ready") {
                break;
            }
            said.push(line);
        }
        assert!(folder.path().join("chat-database-move.json").exists());
        front.stop();
        said.iter().any(|line| line.starts_with(MOVING))
    };
    assert!(start(), "the first start moves them");
    assert_eq!(chats_of(&chats), before);
    let backup = folder.path().join("processes.db.before-rust");
    assert_eq!(rows(&backup), all);
    assert!(!start(), "a later start does not");
    assert_eq!(chats_of(&chats), before);
}

/// A power cut at any moment of the move: the next start does it again.
#[test]
fn a_killed_move_loses_nothing() {
    let release = release_database();
    let chats = release.path().join("processes.db");
    let (before, all) = (chats_of(&chats), rows(&chats));
    for wait in [0, 1, 2, 4, 8, 16, 32] {
        let folder = release_database();
        let mut front = open_chats(folder.path());
        front.line(MOVING);
        std::thread::sleep(Duration::from_millis(wait));
        front.child.kill().unwrap();
        front.child.wait().unwrap();
        let mut front = open_chats(folder.path());
        front.line("[coc-server] ready");
        assert!(folder.path().join("chat-database-move.json").exists(), "{wait} ms");
        front.stop();
        assert_eq!(chats_of(&folder.path().join("processes.db")), before, "{wait} ms");
        assert_eq!(rows(&folder.path().join("processes.db.before-rust")), all, "{wait} ms");
        assert!(!folder.path().join("processes.db.before-rust.part").exists(), "{wait} ms");
    }
}
