//! The language server host: which servers a document gets, how sessions are
//! shared and bounded, and how their processes start, restart and end. The
//! servers are small Node programs in `test/fixtures/lsp`.

use std::cell::Cell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};

use coc_native_core::language_servers::built_in_definitions_json;
use coc_native_core::language_servers::config_store::{config_path, write_config, ConfigParts};
use coc_native_core::language_servers::host::{
    HostCall, HostEvent, HostFacts, HostOptions, LanguageServerHost, SessionLimits,
};
use coc_native_core::process_tree::is_running;
use serde_json::value::to_raw_value;
use serde_json::{json, Value};

const WS: &str = "ws-a";
const WAIT: Duration = Duration::from_secs(20);

fn fixture(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/lsp");
    plain(fs::canonicalize(folder).unwrap()).join(name)
}

/// The path without the `\\?\` that Windows puts before a real one.
fn plain(path: PathBuf) -> PathBuf {
    path.to_str().unwrap().strip_prefix(r"\\?\").map(PathBuf::from).unwrap_or(path)
}

/// The echo server for `.txt` files, with these fields replaced.
fn echo(changes: Value) -> Value {
    let mut definition = json!({
        "id": "echo", "displayName": "Echo Test Server", "languageIds": ["plaintext"],
        "filePatterns": ["**/*.txt"], "command": "node",
        "args": [fixture("echo-language-server.mjs")], "rootMarkers": ["package.json"],
    });
    let changes = changes.as_object().unwrap().clone();
    definition.as_object_mut().unwrap().extend(changes);
    definition
}

/// Arguments of an echo server that writes its process id to `file`.
fn reporting(file: &Path) -> Value {
    json!([fixture("echo-language-server.mjs"), "--pid-file", file])
}

/// The process id in `file`, once its server is up.
fn pid(file: &Path) -> u32 {
    let read = || fs::read_to_string(file).ok()?.trim().parse().ok();
    until("the server's process id", read)
}

/// What `check` finds, asked until it finds something.
fn until<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + WAIT;
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < end, "timed out waiting for {what}");
        sleep(Duration::from_millis(10));
    }
}

/// What the host said so far.
#[derive(Default)]
struct Said {
    messages: HashMap<String, Vec<Value>>,
    replies: HashMap<u32, Result<String, String>>,
}

type Heard = Arc<(Mutex<Said>, Condvar)>;

struct Harness {
    host: LanguageServerHost,
    heard: Heard,
    data: tempfile::TempDir,
    root: tempfile::TempDir,
    limits: Cell<SessionLimits>,
    next: Cell<u32>,
}

impl Harness {
    /// A host with one repo, `ws-a`, that has these definitions.
    fn new(definitions: &[Value]) -> Self {
        Self::with(definitions, HostOptions::default())
    }

    fn with(definitions: &[Value], options: HostOptions) -> Self {
        let (data, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        fs::write(root.path().join("notes.txt"), "").unwrap();
        let folder = data.path().to_str().unwrap().to_owned();
        let options = HostOptions {
            data_dir: folder.clone(),
            facts: HostFacts { node_path: "node".into(), home_dir: folder, ..HostFacts::default() },
            start_timeout_ms: options.start_timeout_ms.or(Some(15_000.0)),
            ..options
        };
        let heard = Heard::default();
        let telling = heard.clone();
        let host = LanguageServerHost::start(options, move |event| {
            let mut said = telling.0.lock().unwrap();
            match event {
                HostEvent::Send { client, text } => {
                    let message = serde_json::from_str(&text).unwrap();
                    said.messages.entry(client).or_default().push(message);
                }
                HostEvent::Reply { call, result } => {
                    said.replies.insert(call, result);
                }
                HostEvent::Warn { .. } => {}
            }
            telling.1.notify_all();
        });
        let limits = Cell::new(SessionLimits { total: 24.0, per_workspace: 8.0 });
        let harness = Self { host, heard, data, root, limits, next: Cell::new(1) };
        harness.configure(WS, definitions);
        harness
    }

    fn configure(&self, repo: &str, definitions: &[Value]) {
        self.configure_with(repo, definitions, &[]);
    }

    fn configure_with(&self, repo: &str, definitions: &[Value], search_paths: &[&Path]) {
        let definitions = to_raw_value(definitions).unwrap();
        let search_paths = to_raw_value(search_paths).unwrap();
        let parts = ConfigParts {
            definitions: Some(&definitions),
            search_paths: Some(&search_paths),
            disabled: None,
        };
        let written = write_config(self.data.path().to_str().unwrap(), repo, parts, false).unwrap();
        let written = serde_json::to_value(&written).unwrap();
        assert!(written.get("errors").is_none(), "{written}");
    }

    /// The repo's folder, spelled as servers report it.
    fn root(&self) -> PathBuf {
        plain(fs::canonicalize(self.root.path()).unwrap())
    }

    fn write(&self, file: &str, text: &str) {
        let path = self.root.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn number(&self) -> u32 {
        self.next.replace(self.next.get() + 1)
    }

    fn connect(&self, editor: &str) -> Client<'_> {
        self.connect_to(WS, editor)
    }

    fn connect_to(&self, repo: &str, editor: &str) -> Client<'_> {
        let id = format!("client-{}", self.number());
        let root = self.root().to_str().unwrap().to_owned();
        self.host.client_open(id.clone(), repo.to_owned(), root, editor.to_owned());
        Client { harness: self, id }
    }

    /// Waits for what `find` picks from all the host said.
    fn wait<T>(&self, what: &str, mut find: impl FnMut(&Said) -> Option<T>) -> T {
        let end = Instant::now() + WAIT;
        let mut said = self.heard.0.lock().unwrap();
        loop {
            if let Some(found) = find(&said) {
                return found;
            }
            let left = end.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "timed out waiting for {what}: {:#?}", said.messages);
            said = self.heard.1.wait_timeout(said, left).unwrap().0;
        }
    }

    fn ask(&self, op: HostCall) -> u32 {
        let call = self.number();
        self.host.call(call, op);
        call
    }

    fn answer(&self, call: u32) -> Value {
        let text = self.wait("the host's answer", |said| said.replies.get(&call).cloned());
        serde_json::from_str(&text.unwrap()).unwrap_or(Value::Null)
    }

    fn states(&self, repo: Option<&str>) -> Vec<Value> {
        match self.answer(self.ask(HostCall::States(repo.map(str::to_owned)))) {
            Value::Array(states) => states,
            other => panic!("{other}"),
        }
    }

    /// The first session's state.
    fn session(&self) -> Value {
        self.states(None).swap_remove(0)
    }

    fn roots(&self) -> Vec<String> {
        let mut roots: Vec<String> =
            self.states(Some(WS)).iter().map(|s| text(s, "projectRoot")).collect();
        roots.sort();
        roots
    }

    fn retry(&self, repo: &str, session: &str) -> u32 {
        self.ask(HostCall::Retry { workspace_id: repo.into(), session_id: session.into() })
    }

    fn config_changed(&self) {
        self.answer(self.ask(HostCall::ConfigChanged(WS.into())));
    }

    fn dispose(&self) {
        self.answer(self.ask(HostCall::Dispose));
    }
}

impl Drop for Harness {
    /// A test ends its servers, also when it fails.
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.ask(HostCall::Dispose);
            sleep(Duration::from_secs(3));
        } else {
            self.dispose();
        }
    }
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_else(|| panic!("no {key} in {value}")).to_owned()
}

/// A browser's connection.
struct Client<'a> {
    harness: &'a Harness,
    id: String,
}

impl Client<'_> {
    fn send(&self, message: Value) {
        let limits = self.harness.limits.get();
        self.harness.host.client_text(self.id.clone(), message.to_string(), limits);
    }

    fn received(&self) -> Vec<Value> {
        self.harness
            .wait("messages", |said| Some(said.messages.get(&self.id).cloned().unwrap_or_default()))
    }

    fn next(&self, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
        self.harness
            .wait(what, |said| said.messages.get(&self.id)?.iter().find(|m| wanted(m)).cloned())
    }

    /// Every attachment for a document (`None`: the repo), or the refusal.
    fn try_attach(&self, path: Option<&str>) -> Vec<Value> {
        let id = format!("attach-{}", self.harness.number());
        self.send(match path {
            Some(path) => json!({ "type": "lsp-attach", "requestId": id, "path": path }),
            None => json!({ "type": "lsp-attach-workspace", "requestId": id }),
        });
        self.next("the attach answer", |m| {
            m["requestId"] == *id && (m["type"] == "lsp-unavailable" || m["complete"] == true)
        });
        self.received().into_iter().filter(|m| m["requestId"] == *id).collect()
    }

    fn attach(&self, path: &str) -> Value {
        let first = self.try_attach(Some(path)).swap_remove(0);
        assert_eq!(first["type"], "lsp-attached", "{first}");
        first
    }

    fn refused(&self, path: Option<&str>, reason: &str) -> Value {
        let first = self.try_attach(path).swap_remove(0);
        assert_eq!((&first["type"], &first["reason"]), (&json!("lsp-unavailable"), &json!(reason)));
        first
    }

    /// Attaches `notes.txt` and waits for its server.
    fn ready(&self) -> Value {
        let attached = self.attach("notes.txt");
        self.status(&attached, "ready");
        attached
    }

    fn detach(&self, attached: &Value) {
        self.send(json!({ "type": "lsp-detach", "attachmentId": attached["attachmentId"] }));
    }

    fn start_request(&self, attached: &Value, method: &str, params: Value) -> String {
        let id = format!("request-{}", self.harness.number());
        self.send(json!({
            "type": "lsp-request", "attachmentId": attached["attachmentId"],
            "id": id, "method": method, "params": params,
        }));
        id
    }

    /// The whole answer, error included.
    fn response(&self, id: &str) -> Value {
        self.next("a response", |m| m["type"] == "lsp-response" && m["id"] == *id)
    }

    fn exchange(&self, attached: &Value, method: &str, params: Value) -> Value {
        self.response(&self.start_request(attached, method, params))
    }

    fn request(&self, attached: &Value, method: &str, params: Value) -> Value {
        let response = self.exchange(attached, method, params);
        assert!(response["error"].is_null(), "{response}");
        response["result"].clone()
    }

    fn notify(&self, attached: &Value, method: &str, params: Value) {
        self.send(json!({
            "type": "lsp-notify", "attachmentId": attached["attachmentId"],
            "method": method, "params": params,
        }));
    }

    /// The states of the attachment's session, oldest first.
    fn states(&self, attached: &Value) -> Vec<Value> {
        let ours = |m: &Value| m["sessionKey"] == attached["sessionKey"] && m["state"].is_object();
        self.received().iter().filter(|m| ours(m)).map(|m| m["state"].clone()).collect()
    }

    fn state(&self, attached: &Value) -> Value {
        self.states(attached).pop().unwrap()
    }

    /// The session's state once it has this status.
    fn status(&self, attached: &Value, status: &str) -> Value {
        until(&format!("status {status}"), || {
            Some(self.state(attached)).filter(|state| state["status"] == status)
        })
    }
}

fn ids(attached: &[Value]) -> Vec<String> {
    attached.iter().map(|m| text(m, "definitionId")).collect()
}

fn uri(file: &str) -> String {
    format!("coc-file://{WS}/{file}")
}

/// A server that starts and dies, where it does not matter which.
fn dying() -> Value {
    echo(json!({ "args": ["-e", "process.exit(3)"] }))
}

// ---------------------------------------------------------------- selection

#[test]
fn built_ins_are_offered_to_new_repos_and_ones_that_turned_all_off() {
    let harness = Harness::new(&[]);
    let data = harness.data.path().to_str().unwrap();
    let presets: Vec<Value> = serde_json::from_str(built_in_definitions_json()).unwrap();
    let mut rust = presets.into_iter().find(|preset| preset["id"] == "rust").unwrap();
    for (key, value) in dying().as_object().unwrap() {
        if key == "command" || key == "args" {
            rust[key] = value.clone();
        }
    }
    rust["enabled"] = json!(false);
    let saved = json!({ "enabled": false, "definitions": [rust] }).to_string();
    let stale = config_path(data, "stale");
    fs::create_dir_all(Path::new(&stale).parent().unwrap()).unwrap();
    fs::write(&stale, &saved).unwrap();

    for repo in ["new", "stale"] {
        let client = harness.connect_to(repo, "browser-1");
        assert_eq!(ids(&client.try_attach(Some("src/main.cpp"))), ["clangd", "coc-symbols"]);
        assert_eq!(ids(&client.try_attach(Some("src/main.rs"))), ["rust"]);
    }
    assert!(!Path::new(&config_path(data, "new")).exists());
    assert_eq!(fs::read_to_string(&stale).unwrap(), saved);
}

#[test]
fn a_definition_names_the_language_of_each_extension() {
    let harness = Harness::new(&[echo(json!({
        "filePatterns": ["**/*.{txt,note}"], "languageIds": ["plaintext", "markdown"],
        "extensionLanguageIds": { ".note": "markdown" },
    }))]);
    let client = harness.connect("browser-1");
    assert_eq!(client.attach("docs/a.note")["languageId"], "markdown");
    assert_eq!(client.attach("docs/a.txt")["languageId"], "plaintext");
}

#[test]
fn a_repo_gets_the_servers_of_the_files_it_has_in_priority_order() {
    let harness = Harness::new(&[
        echo(json!({ "id": "fallback", "priority": 10, "filePatterns": ["**/*.fallback"] })),
        echo(json!({ "id": "semantic", "priority": 100, "filePatterns": ["**/*.semantic"] })),
    ]);
    let client = harness.connect("browser-1");
    client.refused(None, "no-definition");
    harness.write("a.fallback", "");
    harness.write("a.semantic", "");
    assert_eq!(ids(&client.try_attach(None)), ["semantic", "fallback"]);
}

#[test]
fn a_server_without_repo_symbols_serves_documents_only() {
    let harness = Harness::new(&[echo(json!({ "workspaceSymbols": false }))]);
    let client = harness.connect("browser-1");
    client.refused(None, "no-definition");
    assert_eq!(client.attach("notes.txt")["definitionId"], "echo");
}

// ---------------------------------------------------------- session identity

#[test]
fn one_editing_session_shares_one_server() {
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let first = client.attach("a.txt");
    assert_eq!(client.attach("b.txt")["sessionKey"], first["sessionKey"]);
    assert_eq!(client.try_attach(None)[0]["sessionKey"], first["sessionKey"]);
    let other = harness.connect("browser-2").attach("a.txt");
    assert_ne!(other["sessionKey"], first["sessionKey"]);
    assert_eq!(harness.states(None).len(), 2);
}

#[test]
fn a_repo_wide_server_is_shared_until_two_editors_open_one_document() {
    let harness = Harness::new(&[echo(json!({ "sessionScope": "workspace" }))]);
    let (one, two) = (harness.connect("browser-1"), harness.connect("browser-2"));
    let shared = one.attach("src/shared.txt");
    assert_eq!(two.attach("src/other.txt")["sessionKey"], shared["sessionKey"]);
    let conflicting = two.attach("src/shared.txt");
    assert_ne!(conflicting["sessionKey"], shared["sessionKey"]);

    two.detach(&conflicting);
    one.detach(&shared);
    assert_eq!(two.attach("src/shared.txt")["sessionKey"], shared["sessionKey"]);
}

#[test]
fn each_project_root_has_its_own_session() {
    let harness = Harness::new(&[echo(json!({}))]);
    harness.write("packages/app/package.json", "{}");
    let client = harness.connect("browser-1");
    client.attach("notes.txt");
    client.attach("packages/app/notes.txt");
    assert_eq!(harness.roots(), [".", "packages/app"]);
}

#[test]
fn rust_starts_at_the_cargo_workspace_and_python_at_the_project() {
    let harness = Harness::new(&[]);
    for (file, text) in [
        ("cargo/Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
        ("cargo/crates/one/Cargo.toml", "[package]\nname = \"one\"\n"),
        ("cargo/crates/two/Cargo.toml", "[package]\nname = \"two\"\n"),
        ("alone/Cargo.toml", "[package]\nname = \"alone\"\n"),
        ("py/one/pyproject.toml", ""),
        ("py/two/requirements.txt", ""),
    ] {
        harness.write(file, text);
    }
    let client = harness.connect("browser-1");
    for file in [
        "cargo/crates/one/src/lib.rs",
        "cargo/crates/two/src/lib.rs",
        "alone/src/lib.rs",
        "py/one/src/main.py",
        "py/one/src/helpers.py",
        "py/two/main.py",
    ] {
        client.attach(file);
    }
    assert_eq!(harness.roots(), ["alone", "cargo", "py/one", "py/two"]);
}

// ----------------------------------------------------------------- capacity

#[test]
fn a_repo_and_the_whole_host_have_a_limit() {
    let harness = Harness::new(&[]);
    for repo in ["one", "two", "three", "four"] {
        harness.configure(repo, &[dying()]);
    }
    for repo in ["one", "two", "three"] {
        for index in 0..8 {
            harness.connect_to(repo, &format!("browser-{index}")).attach("a.txt");
        }
        let refused = harness.connect_to(repo, "ninth").refused(Some("a.txt"), "capacity");
        assert_eq!(refused["detail"], "This repo is already running 8 language servers.");
    }
    harness.connect_to("four", "browser").refused(Some("a.txt"), "capacity");
    assert_eq!(harness.states(None).len(), 24);
}

#[test]
fn a_session_no_document_holds_makes_room() {
    let harness = Harness::new(&[echo(json!({}))]);
    harness.limits.set(SessionLimits { total: 2.0, per_workspace: 8.0 });
    let one = harness.connect("browser-1");
    let (held, also_held) = (one.attach("a.txt"), one.attach("b.txt"));
    harness.connect("browser-2").attach("a.txt");
    let three = harness.connect("browser-3");
    three.refused(Some("a.txt"), "capacity");

    // Letting go of one document twice doesn't let go of the other.
    one.detach(&held);
    one.detach(&held);
    three.refused(Some("a.txt"), "capacity");
    one.detach(&also_held);
    three.attach("a.txt");
    assert_eq!(harness.states(None).len(), 2);
}

#[test]
fn new_limits_apply_at_once_and_end_nothing_that_runs() {
    let harness = Harness::new(&[echo(json!({}))]);
    harness.limits.set(SessionLimits { total: 1.0, per_workspace: 8.0 });
    harness.connect("browser-1").attach("a.txt");
    harness.connect("browser-2").refused(Some("a.txt"), "capacity");
    harness.limits.set(SessionLimits { total: 5.0, per_workspace: 8.0 });
    harness.connect("browser-2").attach("a.txt");
    harness.limits.set(SessionLimits { total: 5.0, per_workspace: 1.0 });
    harness.connect("browser-3").refused(Some("a.txt"), "capacity");
    assert_eq!(harness.states(None).len(), 2);
}

#[test]
fn a_definition_has_its_own_limit_in_each_repo() {
    let harness = Harness::new(&[echo(json!({ "maxSessions": 1 }))]);
    harness.configure("ws-b", &[echo(json!({ "maxSessions": 1 }))]);
    harness.connect("browser-1").attach("a.txt");
    harness.connect("browser-2").refused(Some("a.txt"), "capacity");
    harness.connect_to("ws-b", "browser-1").attach("a.txt");
}

#[test]
fn nothing_is_held_when_one_of_several_servers_does_not_fit() {
    let harness = Harness::new(&[
        echo(json!({ "id": "one", "priority": 100 })),
        echo(json!({ "id": "two", "priority": 50 })),
    ]);
    harness.limits.set(SessionLimits { total: 24.0, per_workspace: 1.0 });
    harness.connect("browser-1").refused(Some("a.txt"), "capacity");
    assert!(harness.states(None).len() <= 1);
}

// ---------------------------------------------------- configuration changes

#[test]
fn only_sessions_whose_definition_changed_are_replaced() {
    let log = || echo(json!({ "id": "log", "filePatterns": ["**/*.log"] }));
    let harness = Harness::new(&[echo(json!({})), log()]);
    harness.configure("ws-b", &[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let changed = client.attach("a.txt");
    assert_eq!(client.attach("a.log")["definitionId"], "log");
    harness.connect_to("ws-b", "browser-1").attach("a.txt");

    let verbose = json!({ "args": [fixture("echo-language-server.mjs"), "--verbose"] });
    let other = echo(json!({ "id": "other", "filePatterns": ["**/*.other"] }));
    harness.configure(WS, &[echo(verbose), log(), other]);
    harness.config_changed();

    let detached: Vec<Value> =
        client.received().into_iter().filter(|m| m["type"] == "lsp-detached").collect();
    let id = &changed["attachmentId"];
    assert_eq!(
        detached,
        [json!({ "type": "lsp-detached", "attachmentId": id, "reason": "config-changed" })]
    );
    assert_eq!(ids(&harness.states(Some(WS))), ["log"]);
    assert_eq!(harness.states(Some("ws-b")).len(), 1);
}

#[test]
fn removing_a_definition_ends_its_session() {
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    client.attach("a.txt");
    harness.configure(WS, &[]);
    harness.config_changed();
    assert_eq!(harness.states(None).len(), 0);
    client.refused(Some("a.txt"), "no-definition");
}

// -------------------------------------------------------- starting a server

#[test]
fn a_server_starts_in_the_project_root_and_shakes_hands() {
    let harness =
        Harness::new(&[echo(json!({ "initializationOptions": { "flavor": "generic" } }))]);
    let client = harness.connect("browser-1");
    let attached = client.attach("notes.txt");
    let state = client.status(&attached, "ready");
    assert_eq!(state["serverName"], "echo-language-server");
    assert_eq!(state["serverVersion"], "1.0.0");
    assert_eq!(state["capabilities"]["hoverProvider"], true);
    assert_eq!((&state["generation"], &state["restarts"]), (&json!(1), &json!(0)));
    let mut statuses: Vec<String> =
        client.states(&attached).iter().map(|state| text(state, "status")).collect();
    statuses.retain(|status| status != "disabled");
    assert_eq!(statuses, ["starting", "ready"]);

    let init = client.request(&attached, "getInit", Value::Null);
    let params = &init["params"];
    let name = harness.root().file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(params["initializationOptions"], json!({ "flavor": "generic" }));
    assert_eq!(params["workspaceFolders"].as_array().unwrap().len(), 1);
    assert_eq!(params["workspaceFolders"][0]["name"], name);
    let tokens = &params["capabilities"]["workspace"]["semanticTokens"];
    assert_eq!(tokens, &json!({ "refreshSupport": true }));
    let cwd = plain(fs::canonicalize(init["cwd"].as_str().unwrap()).unwrap());
    assert_eq!(cwd, harness.root());
}

#[test]
fn a_missing_program_is_named_without_paths() {
    let missing = json!({ "command": "coc-missing-language-server", "args": [] });
    let harness = Harness::new(&[echo(missing)]);
    let client = harness.connect("browser-1");
    let state = client.status(&client.attach("notes.txt"), "unavailable");
    let said = "Executable not found: coc-missing-language-server";
    assert!(text(&state, "detail").contains(said), "{state}");
    assert!(!state.to_string().contains(harness.root().file_name().unwrap().to_str().unwrap()));
}

#[test]
fn a_server_that_never_answers_times_out() {
    let silent = echo(json!({ "args": ["-e", "process.stdin.resume()"] }));
    let options = HostOptions { start_timeout_ms: Some(250.0), ..HostOptions::default() };
    let harness = Harness::with(&[silent], options);
    let client = harness.connect("browser-1");
    let state = client.status(&client.attach("notes.txt"), "timeout");
    assert_eq!(state["generation"], 0);
    assert!(text(&state, "detail").contains("initialization timed out"), "{state}");
}

#[test]
fn a_failed_start_says_why_without_secrets_and_a_retry_recovers() {
    let harness = Harness::new(&[]);
    let installed = harness.root().join("installed");
    let secret =
        format!("failed at {} TOKEN=private", harness.data.path().join("secret").display());
    let script = format!(
        "if (!require('fs').existsSync({})) {{ console.error({}); process.exit(1); }} \
         else {{ import(require('url').pathToFileURL({}).href); }}",
        json!(installed),
        json!(secret),
        json!(fixture("echo-language-server.mjs")),
    );
    harness.configure(WS, &[echo(json!({ "args": ["-e", script] }))]);
    let client = harness.connect("browser-1");
    let attached = client.attach("notes.txt");
    let detail = until("the startup error", || {
        let states = client.states(&attached);
        let details = states.iter().filter_map(|state| state["detail"].as_str());
        details.filter(|detail| detail.contains("failed at")).map(str::to_owned).next()
    });
    assert!(detail.contains("failed at [path]"), "{detail}");
    assert!(detail.contains("[environment value]") && !detail.contains("private"), "{detail}");

    fs::write(installed, "").unwrap();
    let session = text(&harness.session(), "sessionId");
    assert_eq!(harness.answer(harness.retry(WS, &session)), true);
    let state = client.state(&attached);
    assert_eq!(state["status"], "ready");
    assert!(state["detail"].is_null(), "{state}");
    assert_eq!(harness.answer(harness.retry("ws-other", &session)), false);
}

#[cfg(unix)]
fn script(folder: &Path, name: &str, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::create_dir_all(folder).unwrap();
    let file = folder.join(name);
    fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[test]
fn a_repos_search_paths_reach_its_servers_and_their_tools() {
    let definition = echo(json!({ "command": "fake-ls", "args": [] }));
    let harness = Harness::new(std::slice::from_ref(&definition));
    let tools = tempfile::tempdir().unwrap();
    script(tools.path(), "fake-tool", "exit 0");
    let server = fixture("echo-language-server.mjs");
    // The server starts only when it finds its own tool.
    let body =
        format!("command -v fake-tool >/dev/null || exit 7\nexec node '{}'", server.display());
    script(tools.path(), "fake-ls", &body);

    let client = harness.connect("browser-1");
    let state = client.status(&client.attach("a.txt"), "unavailable");
    assert!(text(&state, "detail").contains("Executable not found: fake-ls"), "{state}");

    harness.configure_with(WS, &[definition], &[tools.path()]);
    harness.config_changed();
    let detached = client.next("the detach", |m| m["type"] == "lsp-detached");
    assert_eq!(detached["reason"], "config-changed");
    let state = client.status(&client.attach("a.txt"), "ready");
    assert!(!state.to_string().contains(tools.path().to_str().unwrap()), "{state}");
}

#[cfg(unix)]
#[test]
fn rustup_from_a_repos_search_path_names_the_analyzer() {
    let harness = Harness::new(&[]);
    let tools = tempfile::tempdir().unwrap();
    let server = fixture("echo-language-server.mjs");
    script(tools.path(), "toolchain-analyzer", &format!("exec node '{}'", server.display()));
    let analyzer = tools.path().join("toolchain-analyzer");
    let body = format!("[ \"$1 $2\" = \"which rust-analyzer\" ] && echo '{}'", analyzer.display());
    script(tools.path(), "rustup", &body);
    harness.configure_with(WS, &[], &[tools.path()]);
    harness.write("Cargo.toml", "[package]\nname = \"one\"\n");

    let client = harness.connect("browser-1");
    let state = client.status(&client.attach("src/lib.rs"), "ready");
    assert!(text(&state, "runtime").contains("rustup"), "{state}");
    assert_eq!(state["serverName"], "echo-language-server");
}

// -------------------------------------------------------- a running server

#[test]
fn a_crashed_server_comes_back() {
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    client.notify(&attached, "crash", Value::Null);
    client.status(&attached, "reconnecting");
    let state = client.status(&attached, "ready");
    assert_eq!((&state["generation"], &state["restarts"]), (&json!(2), &json!(0)));
    let after = json!({ "after": "restart" });
    assert_eq!(client.request(&attached, "echo", after.clone()), after);
}

#[test]
fn a_request_during_a_restart_is_answered_after_it() {
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let restarted = harness.retry(WS, &text(&harness.session(), "sessionId"));
    let during = json!({ "during": "restart" });
    let request = client.start_request(&attached, "echo", during.clone());
    assert_eq!(harness.answer(restarted), true);
    assert_eq!(client.response(&request)["result"], during);
    let state = client.state(&attached);
    assert_eq!((&state["status"], &state["generation"]), (&json!("ready"), &json!(2)));
}

#[test]
fn an_idle_server_stops_unless_a_document_comes_back_in_time() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("pid");
    let options = HostOptions { idle_timeout_ms: Some(200.0), ..HostOptions::default() };
    let harness = Harness::with(&[echo(json!({ "args": reporting(&file) }))], options);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    client.detach(&attached);
    let again = client.attach("notes.txt");
    sleep(Duration::from_millis(400));
    assert_eq!(harness.session()["status"], "ready");

    client.detach(&again);
    let stopped = until("the idle stop", || {
        Some(harness.session()).filter(|state| state["status"] == "disabled")
    });
    assert!(text(&stopped, "detail").to_lowercase().contains("idle"), "{stopped}");
    assert!(!is_running(pid(&file)));
}

#[test]
fn a_closed_connection_lets_go_of_its_servers() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("pid");
    let options = HostOptions { idle_timeout_ms: Some(30.0), ..HostOptions::default() };
    let harness = Harness::with(&[echo(json!({ "args": reporting(&file) }))], options);
    let client = harness.connect("browser-1");
    client.ready();
    let server = pid(&file);
    harness.host.client_closed(client.id.clone());
    until("the server to stop", || (!is_running(server)).then_some(()));
}

#[test]
fn a_request_does_not_time_out_while_the_server_indexes() {
    let options = HostOptions { request_timeout_ms: Some(150.0), ..HostOptions::default() };
    let harness = Harness::with(&[echo(json!({}))], options);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let indexed = client.request(&attached, "indexing", json!({ "delayMs": 500 }));
    assert_eq!(indexed, json!({ "indexed": true }));
    assert!(client.exchange(&attached, "slow", Value::Null)["error"].is_object());
}

#[test]
fn a_document_request_the_server_gave_up_on_is_asked_again() {
    const HOVER: &str = "textDocument/hover";
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let modified = json!({ "key": "modified", "times": 2 });
    assert_eq!(client.request(&attached, HOVER, modified), json!({ "asked": 3 }));
    // ServerCancelled too.
    let cancelled = json!({ "key": "cancelled", "times": 1, "code": -32802 });
    assert_eq!(client.request(&attached, HOVER, cancelled), json!({ "asked": 2 }));
    // Five times again at most, then the browser hears why.
    let stuck = client.exchange(&attached, HOVER, json!({ "key": "stuck", "times": 6 }));
    assert_eq!(stuck["error"]["message"], "content modified");
    // A request that may change something is never sent twice.
    let custom = client.exchange(&attached, "busy", json!({ "key": "custom", "times": 1 }));
    assert_eq!(custom["error"]["message"], "content modified");
}

#[test]
fn a_request_cancelled_while_it_waits_is_not_asked_again() {
    const HOVER: &str = "textDocument/hover";
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let params = json!({ "key": "waiting", "times": 1 });
    let id = client.start_request(&attached, HOVER, params.clone());
    sleep(Duration::from_millis(100));
    client
        .send(json!({ "type": "lsp-cancel", "attachmentId": attached["attachmentId"], "id": id }));
    assert_eq!(client.response(&id)["error"]["code"], "cancelled");
    sleep(Duration::from_millis(800));
    assert_eq!(client.request(&attached, HOVER, params), json!({ "asked": 2 }));
}

#[test]
fn a_server_gets_answers_to_its_questions() {
    let harness = Harness::new(&[echo(json!({ "settings": { "echo": { "level": "verbose" } } }))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let ask = |method: &str, params: Value| {
        client.request(&attached, "ask", json!({ "method": method, "params": params }))
    };
    let sections = json!({ "items": [{ "section": "echo.level" }, { "section": "nope" }] });
    let settings = ask("workspace/configuration", sections);
    assert_eq!(settings, json!({ "value": ["verbose", null], "error": null }));
    let folders = ask("workspace/workspaceFolders", Value::Null);
    let name = harness.root().file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(folders["value"].as_array().unwrap().len(), 1);
    assert_eq!(folders["value"][0]["name"], name);
    let show = ask("window/showDocument", json!({ "takeFocus": true }));
    assert_eq!(show["error"]["code"], -32601);

    let watch = json!([{ "id": "watch", "method": "workspace/didChangeWatchedFiles" }]);
    ask("client/registerCapability", json!({ "registrations": watch }));
    let state = harness.session();
    assert_eq!(state["dynamicRegistrations"][0]["id"], "watch");
    harness.answer(harness.retry(WS, &text(&state, "sessionId")));
    assert_eq!(harness.session()["dynamicRegistrations"], json!([]));
}

#[test]
fn a_server_hears_of_the_files_it_watches() {
    let harness = Harness::new(&[echo(json!({}))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let changes = || match client.request(&attached, "getFileChanges", Value::Null) {
        Value::Array(changes) => changes,
        other => panic!("{other}"),
    };
    let heard = |file: &str, kind: u32| {
        until(&format!("{file} {kind}"), || {
            changes().iter().any(|c| c["uri"] == *uri(file) && c["type"] == kind).then_some(())
        });
    };
    let watch = json!({
        "id": "watch", "method": "workspace/didChangeWatchedFiles",
        "registerOptions": { "watchers": [{ "globPattern": "**/*.txt" }] },
    });
    let params = json!({ "registrations": [watch] });
    client.request(
        &attached,
        "ask",
        json!({ "method": "client/registerCapability", "params": params }),
    );
    // Watching starts in the background: write until the server hears of it.
    let mut writes = 0;
    until("the first change", || {
        harness.write("notes.txt", &format!("write {writes}"));
        writes += 1;
        sleep(Duration::from_millis(500));
        (!changes().is_empty()).then_some(())
    });
    heard("notes.txt", 2);

    harness.write("sub/new.txt", "");
    harness.write("sub/new.log", "");
    heard("sub/new.txt", 1);
    fs::remove_dir_all(harness.root.path().join("sub")).unwrap();
    heard("sub/new.txt", 3);
    assert!(!changes().iter().any(|c| text(c, "uri").ends_with(".log")));
}

/// The fake server is a shell script, which only Unix runs without a shell.
#[cfg(unix)]
#[test]
fn an_installed_csharp_server_is_asked_for_the_diagnostics_it_never_sends() {
    let harness = Harness::new(&[]);
    harness.write("App.csproj", "");
    harness.write("Program.cs", "");
    let folder = harness.data.path().join("language-servers/csharp/bin");
    let server = fixture("pull-diagnostics-server.cjs");
    script(&folder, "roslyn-language-server", &format!("exec node '{}'", server.display()));

    let client = harness.connect("browser-1");
    let attached = client.try_attach(Some("Program.cs"));
    let attached = attached.iter().find(|m| m["definitionId"] == "csharp").unwrap();
    client.status(attached, "ready");
    let uri = uri("Program.cs");
    let document = json!({ "uri": uri, "languageId": "csharp", "version": 1, "text": "broken" });
    client.notify(attached, "textDocument/didOpen", json!({ "textDocument": document }));
    let published =
        client.next("diagnostics", |m| m["method"] == "textDocument/publishDiagnostics");
    assert_eq!(published["params"]["uri"], uri);
    assert_eq!(published["params"]["diagnostics"][0]["message"], "broken");
}

#[test]
fn a_repo_query_opens_a_typescript_file_only_while_no_editor_has_one() {
    let harness = Harness::new(&[]);
    // The preset is primed only while it runs its own command, which the
    // project can supply: the echo server stands in for its server.
    let server = fs::read_to_string(fixture("echo-language-server.mjs")).unwrap();
    harness.write("node_modules/typescript-language-server/lib/cli.mjs", &server);
    harness.write("tsconfig.json", "{}");
    harness.write("main.ts", "export {};\n");
    let client = harness.connect("browser-1");
    let attached = client.try_attach(None);
    let attached = attached.iter().find(|m| m["definitionId"] == "typescript").unwrap();
    client.status(attached, "ready");
    let opened = || -> Vec<String> {
        let open = client.request(attached, "getOpenDocuments", Value::Null);
        let uris = open.as_array().unwrap().iter();
        uris.map(|uri| uri.as_str().unwrap().rsplit('/').next().unwrap().to_owned()).collect()
    };
    let query = || client.request(attached, "workspace/symbol", json!({ "query": "x" }));

    client.request(attached, "echo", json!({}));
    assert!(opened().is_empty());
    query();
    query();
    assert_eq!(opened(), ["main.ts"]);

    let mut document =
        json!({ "uri": uri("editing.ts"), "languageId": "typescript", "version": 1, "text": "" });
    client.notify(attached, "textDocument/didOpen", json!({ "textDocument": document.take() }));
    query();
    assert_eq!(opened(), ["editing.ts"]);
    let closed = json!({ "textDocument": { "uri": uri("editing.ts") } });
    client.notify(attached, "textDocument/didClose", closed);
    query();
    assert_eq!(opened(), ["main.ts"]);
}

// ---------------------------------------------------------- ending servers

/// It ignores `exit`, a closed stdin and SIGTERM.
#[test]
fn a_server_that_will_not_leave_is_killed() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("pid");
    let mut args = reporting(&file);
    args.as_array_mut().unwrap().push(json!("--stubborn"));
    // The host also gives up on a killed process after this long, and a busy
    // machine can take over 100 ms to report that it is gone.
    let options = HostOptions { kill_grace_ms: Some(1_000.0), ..HostOptions::default() };
    let harness = Harness::with(&[echo(json!({ "args": args }))], options);
    harness.connect("browser-1").ready();
    let server = pid(&file);
    harness.dispose();
    assert!(!is_running(server));
}

/// A restart after the end would start a process nothing stops.
#[test]
fn a_restart_that_was_due_does_not_follow_the_end() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("pid");
    let harness = Harness::new(&[echo(json!({ "args": reporting(&file) }))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let server = pid(&file);
    client.notify(&attached, "crash", Value::Null);
    client.status(&attached, "reconnecting");
    harness.dispose();
    // The first restart is due a second after the crash.
    sleep(Duration::from_millis(1_500));
    assert_eq!(pid(&file), server);
}

#[test]
fn a_removed_repos_servers_end_and_others_stay() {
    let folder = tempfile::tempdir().unwrap();
    let (removed, kept) = (folder.path().join("a"), folder.path().join("b"));
    let harness = Harness::new(&[echo(json!({ "args": reporting(&removed) }))]);
    harness.configure("ws-b", &[echo(json!({ "args": reporting(&kept) }))]);
    harness.connect("browser-1").ready();
    harness.connect_to("ws-b", "browser-1").ready();
    let (removed, kept) = (pid(&removed), pid(&kept));

    harness.answer(harness.ask(HostCall::DisposeWorkspace(WS.into())));

    // At once: the answer comes only when the process is gone.
    assert!(!is_running(removed));
    assert!(is_running(kept));
    assert_eq!(harness.states(None).len(), 1);
}

#[test]
fn the_end_fails_the_requests_still_waiting() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("pid");
    let harness = Harness::new(&[echo(json!({ "args": reporting(&file) }))]);
    let client = harness.connect("browser-1");
    let attached = client.ready();
    let server = pid(&file);
    let waiting = client.start_request(&attached, "slow", Value::Null);
    harness.dispose();
    assert!(client.response(&waiting)["error"].is_object());
    assert!(!is_running(server));
    assert!(harness.states(None).is_empty());
}
