//! Whole turns on the core's mock ACP agent (skipped when `node` is missing).

use std::process::Command;
use std::sync::{Arc, Mutex};

use coc_native_core::store::process_ops::insert_process_json;

use super::*;
use crate::chat_turns::{Ask, McpTokens, Prompt, Settings, Steer};
use crate::turn_guard::tests::Answers as Approves;
use crate::turn_guard::{Approvals, Decision};
use crate::turns::Turn as Task;

const WAIT: Duration = Duration::from_secs(20);

fn node() -> Option<String> {
    let node = std::env::var("NODE").unwrap_or_else(|_| "node".into());
    Command::new(&node).arg("--version").output().ok().filter(|o| o.status.success()).map(|_| node)
}

macro_rules! host {
    () => {
        match node() {
            Some(node) => Host::new(node),
            None => return eprintln!("skipped: node not found"),
        }
    };
}

struct NoTokens;

#[async_trait]
impl McpTokens for NoTokens {
    async fn answer(&self, _request: &Value) -> Result<Value, String> {
        Err("none".into())
    }
}

struct Host {
    chats: ChatDatabase,
    provider: FreehandProvider,
    data: tempfile::TempDir,
}

/// A turn in progress.
struct Running {
    reply: tokio::task::JoinHandle<Reply>,
    events: mpsc::UnboundedReceiver<Event>,
    steers: mpsc::UnboundedSender<Steer>,
    cancel: CancellationToken,
}

impl Host {
    fn new(node: String) -> Self {
        let data = tempfile::tempdir().unwrap();
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../core/tests/fixtures/acp_turn/mock-agent.mjs");
        let chats = ChatDatabase::default();
        chats.open(&data.path().to_string_lossy()).unwrap();
        let chat = json!({
            "id": "chat", "type": "chat", "promptPreview": "Hi", "fullPrompt": "Hi",
            "status": "running", "startTime": "2026-01-01T00:00:00.000Z",
            "metadata": { "workspaceId": "w" },
        });
        let turns = json!([{
            "role": "user", "content": "Hi", "timestamp": "2026-01-01T00:00:01.000Z",
            "turnIndex": 0, "timeline": [],
        }]);
        insert_process_json(&chats.get().unwrap(), &chat.to_string(), &turns.to_string()).unwrap();
        let mut provider = FreehandProvider::new(chats.clone());
        provider.program = Some((node, vec![script.to_string_lossy().into_owned()]));
        Self { chats, provider, data }
    }

    /// A turn whose agent has its data folder in the test's.
    fn turn(&self, prompt: &str) -> Prepared {
        let task = Task {
            queue: 1,
            task_id: "task".into(),
            attempt: 1,
            process_id: "chat".into(),
            repo_id: "w".into(),
            root_path: "/repo".into(),
            task_type: "chat".into(),
            kind: "chat".into(),
            provider: "freehand".into(),
            timeout_ms: None,
            payload: json!({ "prompt": prompt }).to_string(),
            config: "{}".into(),
        };
        let home = json!({ HOME_VAR: self.data.path().join("freehand") });
        Prepared {
            ask: Ask::new(task, json!({})).unwrap(),
            settings: Settings {
                provider: "freehand".into(),
                mode: "interactive".into(),
                working_directory: self.data.path().to_string_lossy().into_owned(),
                environment_variables: home.as_object().cloned(),
                timeout_ms: 60_000.0,
                idle_timeout_ms: 60_000.0,
                approve_permissions: true,
                guard_commands: true,
                attended: true,
                ..Settings::default()
            },
            prompt: Prompt { prompt: prompt.into(), ..Prompt::default() },
            tools: None,
        }
    }

    fn start(&self, turn: Prepared, decision: Decision) -> Running {
        self.chats.live_turns().begin("chat");
        let (events, sent) = mpsc::unbounded_channel();
        let (steers, steered) = mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        let approver = Arc::new(Approves(Ok(decision), Mutex::default()));
        let guard = Guard {
            enabled: turn.settings.guard_commands,
            chat: "chat".into(),
            approvals: Approvals::default(),
            approver: Some(approver as _),
            events: events.clone(),
            stop: cancel.clone(),
        };
        let links = Links {
            events,
            steers: steered,
            end_tasks: mpsc::unbounded_channel().1,
            cancel: cancel.clone(),
            guard,
            mcp_tokens: Arc::new(NoTokens),
        };
        let provider = self.provider.clone();
        let reply = tokio::spawn(async move { provider.run(&turn, links).await });
        Running { reply, events: sent, steers, cancel }
    }

    async fn run(&self, turn: Prepared) -> (Reply, Vec<Event>) {
        self.start(turn, Decision::Deny).end().await
    }

    /// The live reply's timeline, as JSON.
    fn timeline(&self) -> String {
        let live = self.chats.live_turns().get("chat").unwrap().live();
        live.prop("timeline").stringify().unwrap()
    }
}

impl Running {
    async fn end(mut self) -> (Reply, Vec<Event>) {
        let reply = tokio::time::timeout(WAIT, self.reply).await.expect("an end").unwrap();
        let mut events = Vec::new();
        while let Ok(event) = self.events.try_recv() {
            events.push(event);
        }
        (reply, events)
    }
}

#[test]
fn reads_the_listed_models() {
    let models = parse_models("gpt-5.4  (GPT 5.4)\n\n  plain  \nodd rest\nempty ()\n");
    let models = Js::Arr(models).stringify().unwrap();
    assert_eq!(models, r#"[{"id":"gpt-5.4","name":"GPT 5.4"},{"id":"plain","name":"plain"}]"#);
}

#[tokio::test]
async fn a_turn_starts_the_agent_with_its_settings_and_the_next_loads_its_session() {
    let host = host!();
    let mut turn = host.turn("INFO");
    turn.settings.model = Some("gpt-5.4".into());
    turn.settings.reasoning_effort = Some("high".into());
    turn.prompt.system_message = Some(json!({ "mode": "append", "content": "Be brief." }));
    turn.settings.mcp_servers =
        json!({ "files": { "command": "files", "args": [] } }).as_object().cloned();
    turn.tools = Some(CocTools {
        url: "http://127.0.0.1:1/mcp".into(),
        token: "secret".into(),
        names: vec!["react".into()],
        overrides: Vec::new(),
    });
    let (reply, events) = host.run(turn).await;
    assert_eq!(reply.error, None);
    assert_eq!(reply.model.as_deref(), Some("gpt-5.4"));
    let session = reply.session_id.clone().expect("a session");
    assert_eq!(events[0], Event::Session(session.clone()));
    assert!(events.iter().any(|e| matches!(e, Event::Tools(t) if t["provider"] == "freehand")));
    let told: Value = serde_json::from_str(&reply.text).unwrap();
    assert_eq!(told["argv"], json!(["--model", "gpt-5.4", "--effort", "high", "acp"]));
    assert_eq!(told["mcpServers"].as_array().unwrap().len(), 2, "{told}");
    assert!(told["prompt"].as_str().unwrap().contains("Be brief."), "{told}");
    let live = host.chats.live_turns().get("chat").unwrap().live();
    assert_eq!(live.prop("content"), Js::str(reply.text.clone()));

    let mut next = host.turn("INFO");
    next.settings.session_id = Some(session.clone());
    let (reply, _) = host.run(next).await;
    assert_eq!(reply.session_id, Some(session));
}

#[tokio::test]
async fn tool_calls_and_usage_go_into_the_reply() {
    let host = host!();
    let (reply, _) = host.run(host.turn("TOOL and USAGE")).await;
    assert_eq!(reply.error, None);
    let usage = reply.usage.unwrap();
    assert_eq!((&usage["currentTokens"], &usage["tokenLimit"]), (&json!(1234), &json!(200_000)));
    let timeline = host.timeline();
    assert!(timeline.contains("tool-complete") && timeline.contains("done"), "{timeline}");

    let (reply, _) = host.run(host.turn("TOOLFAIL")).await;
    assert_eq!(reply.error, None);
    assert!(host.timeline().contains("tool-failed"), "{}", host.timeline());
}

#[tokio::test]
async fn a_dangerous_command_waits_for_the_guard() {
    let host = host!();
    let mut allowed = Vec::new();
    for decision in [Decision::Deny, Decision::ApproveOnce] {
        let (reply, _) = host.start(host.turn("PERMISSION rm -rf /"), decision).end().await;
        assert_eq!(reply.error, None);
        allowed.push(reply.text);
    }
    assert_eq!(allowed, ["permission:no", "permission:yes"]);
}

#[tokio::test]
async fn a_failed_turn_says_why() {
    let host = host!();
    let (reply, _) = host.run(host.turn("ERROR")).await;
    let error = reply.error.unwrap();
    assert!(error.starts_with("Freehand error: ") && error.contains("mock failure"), "{error}");
    let error = host.run(host.turn("CRASH")).await.0.error.unwrap();
    assert!(error.starts_with("Freehand error: "), "{error}");

    let mut late = host.turn("HANG");
    late.settings.idle_timeout_ms = 300.0;
    let error = host.run(late).await.0.error.unwrap();
    assert_eq!(error, "Request idle-timed out after 300ms with no activity");

    let mut mixed = host.turn("hello");
    mixed.settings.read_only_directories = vec!["/docs".into()];
    let error = host.run(mixed).await.0.error.unwrap();
    assert!(error.starts_with("Freehand cannot enforce read-only"), "{error}");
}

#[tokio::test]
async fn a_stopped_turn_ends_aborted_and_takes_no_message() {
    let host = host!();
    let mut running = host.start(host.turn("HANG"), Decision::Deny);
    while !matches!(running.events.recv().await.expect("a session"), Event::Session(_)) {}
    assert!(running.steers.is_closed());
    running.cancel.cancel();
    let (reply, _) = running.end().await;
    assert_eq!(reply.error.as_deref(), Some("Request aborted"));
}
