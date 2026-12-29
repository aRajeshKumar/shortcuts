//! Whole turns on the core's fake CLI (skipped when `node` is missing).

use std::sync::Mutex;
use std::time::Duration;

use coc_native_core::sqlite::Database;
use coc_native_core::store::process_ops::{get_turns_json, insert_process_json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::chat_turns::{Ask, Prompt, Settings};
use crate::copilot_clis::tests::{node, setup_for, Setup};
use crate::provider_accounts::{ProviderAccounts, COPILOT};
use crate::turn_guard::tests::Answers as Approves;
use crate::turn_guard::{Approvals, Approver, Decision};
use crate::turns::Turn;

pub(super) const WAIT: Duration = Duration::from_secs(20);

fn computer_form(app: &str) -> Value {
    json!({"elicitationSource":"computer-use","message":format!("Copilot Computer Use wants to use {app}."),
        "requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["allow","always"]}}}})
}

#[tokio::test]
async fn computer_all_apps_is_only_for_this_control_session_and_stop_revokes_it() {
    let (events, _) = mpsc::unbounded_channel();
    let approved = Arc::new(Approves(Ok(Decision::ApproveSession), Mutex::default()));
    let cancel = CancellationToken::new();
    let answers = Answers {
        approve: true,
        guard: Guard {
            enabled: false,
            chat: "computer-test".into(),
            approvals: Approvals::default(),
            approver: Some(approved.clone()),
            events: events.clone(),
            stop: cancel.clone(),
        },
        mcp_tokens: Arc::new(Token),
        events,
        computer: Some(Control::begin("workspace".into(), "computer-test".into())),
    };
    for app in ["Calculator", "Notepad"] {
        let answer = answers.answer("elicitation", computer_form(app)).await.unwrap();
        assert_eq!(answer.prop("action"), Js::str("accept"));
        assert_eq!(answer.prop("content").prop("choice"), Js::str("allow"));
    }
    assert_eq!(approved.1.lock().unwrap().len(), 1);
    cancel.cancel();
    assert_eq!(
        answers.answer("elicitation", computer_form("Another")).await.unwrap().prop("action"),
        Js::str("decline")
    );
    let mut next = answers.clone();
    next.guard.stop = CancellationToken::new();
    next.computer = Some(Control::begin("workspace".into(), "next-control-test".into()));
    next.answer("elicitation", computer_form("Calculator")).await.unwrap();
    assert_eq!(approved.1.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn computer_consent_refuses_unattended_and_unknown_forms() {
    let (events, _) = mpsc::unbounded_channel();
    let answers = Answers {
        approve: true,
        guard: Guard {
            enabled: false,
            chat: "unattended-computer-test".into(),
            approvals: Approvals::default(),
            approver: None,
            events: events.clone(),
            stop: CancellationToken::new(),
        },
        mcp_tokens: Arc::new(Token),
        events,
        computer: Some(Control::begin("workspace".into(), "unattended-computer-test".into())),
    };
    for request in
        [computer_form("Calculator"), json!({"elicitationSource":"other","message":"Approve"})]
    {
        assert_eq!(
            answers.answer("elicitation", request).await.unwrap().prop("action"),
            Js::str("decline")
        );
    }
}

macro_rules! host {
    () => {
        match node() {
            Some(node) => Host::new(node),
            None => return eprintln!("skipped: node not found"),
        }
    };
}
pub(super) use host;

struct Token;

#[async_trait]
impl McpTokens for Token {
    async fn answer(&self, request: &Value) -> Result<Value, String> {
        Ok(json!({ "kind": "token", "accessToken": format!("for {}", request["serverName"]) }))
    }
}

pub(super) struct Host {
    pub(super) clis: Setup,
    chats: ChatDatabase,
    pub(super) provider: CopilotProvider,
    pub(super) data: tempfile::TempDir,
}

/// A turn in progress.
pub(super) struct Running {
    reply: tokio::task::JoinHandle<Reply>,
    events: mpsc::UnboundedReceiver<Event>,
    pub(super) steers: mpsc::UnboundedSender<Steer>,
    pub(super) cancel: CancellationToken,
    approver: Arc<Approves>,
}

impl Host {
    pub(super) fn new(node: String) -> Self {
        Self::with_env(node, &[])
    }

    fn with_env(node: String, more: &[(&str, &str)]) -> Self {
        Self::with_options(node, more, false)
    }

    fn with_options(node: String, more: &[(&str, &str)], computer: bool) -> Self {
        let data = tempfile::tempdir().unwrap();
        let log = data.path().join("cli.log").to_string_lossy().into_owned();
        let mut env = vec![("FAKE_COPILOT_LOG", &*log), ("FAKE_COPILOT_AUTH", "user")];
        env.extend_from_slice(more);
        let chats = ChatDatabase::default();
        let mut clis = setup_for(node, &env, Some(ProviderAccounts::new(chats.clone())));
        if computer {
            clis.computer();
        }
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
        let database: Database = chats.get().unwrap();
        insert_process_json(&database, &chat.to_string(), &turns.to_string()).unwrap();
        let home = clis.home.path().to_owned();
        let provider = CopilotProvider::new(
            clis.clis.clone(),
            chats.clone(),
            home,
            crate::wsl_agent::WslAgents::for_process().unwrap(),
        );
        Self { clis, chats, provider, data }
    }

    pub(super) fn turn(&self, prompt: &str) -> Prepared {
        let turn = Turn {
            queue: 1,
            task_id: "task".into(),
            attempt: 1,
            process_id: "chat".into(),
            repo_id: "w".into(),
            root_path: "/repo".into(),
            task_type: "chat".into(),
            kind: "chat".into(),
            provider: "copilot".into(),
            timeout_ms: None,
            payload: json!({ "prompt": prompt }).to_string(),
            config: "{}".into(),
        };
        Prepared {
            ask: Ask::new(turn, json!({})).unwrap(),
            settings: Settings {
                provider: "copilot".into(),
                mode: "interactive".into(),
                working_directory: self.data.path().to_string_lossy().into_owned(),
                infinite_sessions: json!({ "enabled": true }),
                timeout_ms: 60_000.0,
                idle_timeout_ms: 60_000.0,
                approve_permissions: true,
                guard_commands: true,
                attended: true,
                sign_ins: true,
                ..Settings::default()
            },
            prompt: Prompt { prompt: prompt.into(), ..Prompt::default() },
            tools: None,
        }
    }

    pub(super) fn start(&self, turn: Prepared, decision: Decision) -> Running {
        let approver = Arc::new(Approves(Ok(decision), Mutex::default()));
        self.start_asking(turn, approver.clone(), approver)
    }

    fn start_asking(
        &self,
        turn: Prepared,
        approver: Arc<Approves>,
        asks: Arc<dyn Approver>,
    ) -> Running {
        self.chats.live_turns().begin("chat");
        let (events, sent) = mpsc::unbounded_channel();
        let (steers, steered) = mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        let guard = Guard {
            enabled: turn.settings.guard_commands,
            chat: "chat".into(),
            approvals: Approvals::default(),
            approver: turn.settings.attended.then_some(asks),
            events: events.clone(),
            stop: cancel.clone(),
        };
        let links = Links {
            events,
            steers: steered,
            end_tasks: mpsc::unbounded_channel().1,
            cancel: cancel.clone(),
            guard,
            mcp_tokens: Arc::new(Token),
        };
        let provider = self.provider.clone();
        let reply = tokio::spawn(async move { provider.run(&turn, links).await });
        Running { reply, events: sent, steers, cancel, approver }
    }

    pub(super) async fn run(&self, turn: Prepared) -> (Reply, Vec<Event>) {
        self.start(turn, Decision::Deny).end().await
    }

    /// The parameters of each `method` the CLI got.
    pub(super) fn sent(&self, method: &str) -> Vec<Value> {
        let log = std::fs::read_to_string(self.data.path().join("cli.log")).unwrap_or_default();
        let messages = log.lines().map(|line| serde_json::from_str::<Value>(line).unwrap());
        messages.filter(|m| m["method"] == method).map(|m| m["params"].clone()).collect()
    }
}

impl Running {
    pub(super) async fn end(mut self) -> (Reply, Vec<Event>) {
        drop(self.steers);
        let reply = tokio::time::timeout(WAIT, self.reply).await.expect("an end").unwrap();
        let mut events = Vec::new();
        while let Ok(event) = self.events.try_recv() {
            events.push(event);
        }
        (reply, events)
    }

    /// Wait until the provider's session exists.
    pub(super) async fn session(&mut self) {
        while !matches!(self.events.recv().await.expect("a session"), Event::Session(_)) {}
    }
}

#[tokio::test]
async fn a_turn_answers_and_its_reply_is_stored_as_it_streams() {
    let host = host!();
    let mut turn = host.turn("use a tool");
    turn.settings.model = Some("m".into());
    turn.tools = Some(CocTools {
        url: "http://127.0.0.1:1/mcp".into(),
        token: "secret".into(),
        names: vec!["ask_user".into(), "react".into()],
        overrides: vec!["ask_user".into()],
    });
    let (reply, events) = host.run(turn).await;
    assert_eq!((reply.error, reply.text.as_str()), (None, "listed: a b"));
    assert_eq!(reply.model.as_deref(), Some("m"));
    assert!(reply.usage.is_some() && reply.user_message_event_id.is_some());
    let session = reply.session_id.unwrap();
    assert_eq!(events[0], Event::Session(session.clone()));
    let listed = |e: &Event| matches!(e, Event::Tools(tools) if tools.to_string().contains("bash"));
    assert!(events.iter().any(listed), "{events:?}");

    let live = host.chats.live_turns().get("chat").unwrap().live();
    assert_eq!(live.prop("content"), Js::str("listed: a b"));
    let turns = get_turns_json(&host.chats.get().unwrap(), "chat").unwrap();
    assert_eq!(serde_json::from_str::<Vec<Value>>(&turns).unwrap().len(), 2, "{turns}");

    let created = &host.sent("session.create")[0];
    assert_eq!(created["sessionId"], session);
    let server = &created["mcpServers"]["coc_llm_tools"];
    assert_eq!(server["headers"]["Authorization"], "Bearer secret");
    assert_eq!((&server["type"], &server["timeout"]), (&json!("http"), &json!(2_147_483_647)));
    assert_eq!(
        created["excludedTools"],
        json!(["builtin:ask_user", "computer-use-exec_js", "computer-use-exec_js_reset"])
    );
    assert!(host.sent("session.send")[0].get("mode").is_none(), "a first message has no mode");
}

#[tokio::test]
async fn the_guard_stands_before_what_the_settings_allow() {
    let host = host!();
    let ask = |command: &str| host.turn(&format!("ask permission: {command}"));
    let (reply, _) = host.run(ask("ls")).await;
    assert_eq!(reply.text, "permission: approve-once");

    let running = host.start(ask("rm -rf /"), Decision::Deny);
    let approver = running.approver.clone();
    let (reply, events) = running.end().await;
    assert_eq!(reply.text, "permission: reject");
    assert_eq!(approver.1.lock().unwrap()[0]["command"], "rm -rf /");
    assert!(events.iter().any(|e| matches!(e, Event::Guarded(r) if r["decision"] == "denied")));
    let answers = host.sent("session.permissions.handlePendingPermissionRequest");
    let feedback = answers[1]["result"]["feedback"].as_str().unwrap();
    assert!(feedback.contains("The user denied it."), "{feedback}");

    let (reply, _) = host.start(ask("rm -rf /"), Decision::ApproveOnce).end().await;
    assert_eq!(reply.text, "permission: approve-once");

    let mut refuses_all = ask("ls");
    refuses_all.settings.approve_permissions = false;
    assert_eq!(host.run(refuses_all).await.0.text, "permission: reject");
}

#[tokio::test]
async fn coc_signs_in_to_teams_and_the_user_to_other_servers() {
    let host = host!();
    let mut turn = host.turn("sign in to Microsoft Teams");
    let url = "https://Microsoft Teams.example/mcp";
    turn.settings.mcp_servers =
        json!({ "Microsoft Teams": { "type": "http", "url": url } }).as_object().cloned();
    let (reply, events) = host.run(turn).await;
    assert!(reply.text.contains("accessToken"), "{}", reply.text);
    assert!(!events.iter().any(|event| matches!(event, Event::SignIn(_))));

    let (_, events) = host.run(host.turn("sign in to other")).await;
    let sign_in = events.iter().find_map(|event| match event {
        Event::SignIn(event) => Some(event),
        _ => None,
    });
    assert_eq!(sign_in.unwrap()["serverName"], "other");
}

#[tokio::test]
async fn a_message_steers_the_running_turn() {
    let host = host!();
    let mut running = host.start(host.turn("please wait"), Decision::Deny);
    running.session().await;
    // Not taken until the turn runs; the queue would keep it.
    loop {
        let (taken, answer) = oneshot::channel();
        let steer = Steer { text: "left".into(), attachments: Vec::new(), taken };
        running.steers.send(steer).ok().unwrap();
        if tokio::time::timeout(WAIT, answer).await.unwrap().unwrap() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(running.end().await.0.text, "steered: left");
}

/// A 1x1 PNG.
const DOT: [u8; 70] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
    0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 96, 248, 95, 15, 0, 2,
    135, 1, 128, 235, 71, 186, 146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

/// What joins a running turn with `fruit.txt` and an image, which the agent
/// takes there as in a turn of its own.
const WITH_FILES: &str =
    "What fruit?\n\n<attached_file name=\"fruit.txt\">\napple\n</attached_file>";

#[tokio::test]
async fn a_message_with_files_joins_the_running_turn_with_them() {
    let host = host!();
    let image = host.data.path().join("dot.png");
    std::fs::write(&image, DOT).unwrap();
    let file = json!({ "type": "file", "path": image.to_string_lossy(), "displayName": "dot.png" });
    let mut running = host.start(host.turn("please wait"), Decision::Deny);
    running.session().await;
    loop {
        let (taken, answer) = oneshot::channel();
        let steer = Steer { text: WITH_FILES.into(), attachments: vec![file.clone()], taken };
        running.steers.send(steer).ok().unwrap();
        if tokio::time::timeout(WAIT, answer).await.unwrap().unwrap() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    running.end().await;
    let sent = host.sent("session.send");
    let steered = sent.last().unwrap();
    assert_eq!(steered["prompt"], WITH_FILES);
    assert_eq!(steered["attachments"], json!([file]));
}

#[tokio::test]
async fn a_stopped_turn_ends_and_its_cli_is_not_kept() {
    let host = host!();
    let mut turn = host.turn("please wait");
    turn.settings.keep_warm = true;
    let mut running = host.start(turn, Decision::Deny);
    running.session().await;
    running.cancel.cancel();
    let (reply, _) = running.end().await;
    assert_eq!(reply.error.as_deref(), Some("Copilot SDK error: Request aborted"));
    assert_eq!(host.sent("runtime.shutdown").len(), 1);

    // One that ended well is: the second turn starts no other.
    let mut started = Vec::new();
    for prompt in ["one", "two"] {
        let mut turn = host.turn(prompt);
        turn.settings.keep_warm = true;
        assert_eq!(host.run(turn).await.0.text, format!("echo: {prompt}"));
        started.push(host.sent("connect").len());
    }

    assert_eq!(started[0], started[1]);
    host.clis.clis.evict("chat").await;
}

#[tokio::test]
async fn leave_many_ends_parked_clients_but_not_running_turns() {
    let host = host!();
    let mut turn = host.turn("please wait");
    turn.settings.keep_warm = true;
    let mut running = host.start(turn, Decision::Deny);
    running.session().await;
    assert!(host.provider.leave_many(&["chat"]).await.is_err());
    running.cancel.cancel();
    running.end().await;

    let mut turn = host.turn("one");
    turn.settings.keep_warm = true;
    assert_eq!(host.run(turn).await.0.text, "echo: one");
    let lease = host.clis.clis.parked("chat").expect("client is parked");
    let conn = Arc::clone(lease.conn());
    lease.release(true).await;
    host.provider.leave_many(&["chat"]).await.unwrap();
    assert!(!conn.process_running());
    assert!(host.clis.clis.parked("chat").is_none());
}

#[tokio::test]
async fn the_session_lists_its_models_before_the_prompt_goes_out() {
    let host = host!();
    assert_eq!(host.run(host.turn("hello")).await.0.text, "echo: hello");
    let log = std::fs::read_to_string(host.data.path().join("cli.log")).unwrap();
    let at = |method: &str| log.find(&format!("\"method\":\"{method}\""));
    let listed = at("session.model.list").expect("the models are listed");
    assert!(listed < at("session.send").expect("the prompt is sent"), "{log}");
}

#[tokio::test]
async fn a_model_list_that_never_answers_does_not_hold_back_the_prompt() {
    let Some(node) = node() else { return eprintln!("skipped: node not found") };
    let host = Host::with_env(node, &[("FAKE_COPILOT_SILENT_MODEL_LIST", "1")]);
    assert_eq!(host.run(host.turn("hello")).await.0.text, "echo: hello");
    assert_eq!(host.sent("session.send").len(), 1);
}

#[tokio::test]
async fn a_stop_at_any_point_aborts_the_session_before_letting_go_of_it() {
    let host = host!();
    let log = host.data.path().join("cli.log");
    let methods = || {
        let log = std::fs::read_to_string(&log).unwrap_or_default();
        // A line being written is not read yet.
        let messages = log.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok());
        messages.filter_map(|m| m["method"].as_str().map(str::to_owned)).collect::<Vec<_>>()
    };
    for after in
        ["session.create", "session.mode.set", "session.tools.getCurrentMetadata", "session.send"]
    {
        std::fs::remove_file(&log).ok();
        let running = host.start(host.turn("please wait"), Decision::Deny);
        let deadline = tokio::time::Instant::now() + WAIT;
        while !methods().iter().any(|method| method == after) {
            assert!(tokio::time::Instant::now() < deadline, "no {after}: {:?}", methods());
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        running.cancel.cancel();
        let (reply, _) = running.end().await;
        assert_eq!(reply.error.as_deref(), Some("Copilot SDK error: Request aborted"), "{after}");
        let told = methods();
        let last = |name: &str| told.iter().rposition(|method| method == name);
        let abort =
            last("session.abort").unwrap_or_else(|| panic!("no abort after {after}: {told:?}"));
        // No prompt goes out after the abort, and the session is let go of only then.
        assert!(last("session.send").is_none_or(|send| send < abort), "{after}: {told:?}");
        assert!(last("session.detach").is_some_and(|detach| abort < detach), "{after}: {told:?}");
        assert_eq!(told.last().map(String::as_str), Some("runtime.shutdown"), "{after}: {told:?}");
    }
}

#[tokio::test]
async fn a_later_message_resumes_or_fails_when_it_must() {
    let host = host!();
    let mut turn = host.turn("again");
    turn.ask.start = crate::chat_turns::Start::FollowUp;
    turn.settings.session_id = Some("known".into());
    let (reply, _) = host.run(turn.clone()).await;
    assert_eq!(reply.session_id.as_deref(), Some("known"));
    assert_eq!(host.sent("session.send")[0]["mode"], "enqueue");

    turn.settings.session_id = Some("missing".into());
    turn.settings.strict_resume = true;
    let error = host.run(turn.clone()).await.0.error.unwrap();
    assert_eq!(error, "Session resume failed: Session not found: missing");
    turn.settings.strict_resume = false;
    assert_eq!(host.run(turn.clone()).await.0.text, "echo: again");

    // A folder of this system: on Windows, "/no/such" would mean one in WSL.
    let missing = std::env::temp_dir().join("coc-no-such-folder");
    turn.settings.working_directory = missing.to_string_lossy().into_owned();
    let error = host.run(turn.clone()).await.0.error.unwrap();
    assert!(error.starts_with("Copilot SDK error: Working directory"), "{error}");
    turn.settings.strict_resume = true;
    let error = host.run(turn).await.0.error.unwrap();
    assert!(error.starts_with("Session resume failed: Working directory"), "{error}");
}

#[tokio::test]
async fn background_work_and_compaction_are_reported() {
    let host = host!();
    let (_, events) = host.run(host.turn("leave a server running")).await;
    let last = events.iter().rev().find_map(|event| match event {
        Event::BackgroundTasks(tasks) => Some(tasks),
        _ => None,
    });
    let last = last.unwrap();
    assert_eq!((&last["afterTurn"], &last["backgroundTotalActive"]), (&json!(true), &json!(1)));
    assert!(last.to_string().contains("npm start"), "{last}");

    let (_, events) = host.run(host.turn("todos and compaction")).await;
    assert!(events.iter().any(|event| matches!(event, Event::Compaction(_))), "{events:?}");
    assert_eq!(background_tasks(None)["backgroundWaitingForDrain"], true);
}

#[tokio::test]
async fn a_cli_that_dies_fails_the_turn() {
    let host = host!();
    let mut turn = host.turn("crash now");
    turn.settings.keep_warm = true;
    let error = host.run(turn).await.0.error.unwrap();
    assert!(error.starts_with("Copilot SDK error: "), "{error}");
}

#[tokio::test]
async fn a_history_is_shortened_on_the_chats_own_cli_or_one_for_this_alone() {
    let host = host!();
    let compact = |session: &str, instructions: Option<&str>| Compaction {
        chat: "chat".into(),
        session_id: session.into(),
        working_directory: host.data.path().to_string_lossy().into_owned(),
        instructions: instructions.map(str::to_owned),
        codex_base_url: String::new(),
    };
    let starts = || host.sent("connect").len();
    // Nothing runs yet: the CLI for it is stopped again.
    let result = host.provider.compact(&compact("s-1", None)).await.unwrap();
    assert_eq!(result.prop("tokensRemoved"), Js::Num(900.0));
    assert_eq!(result.prop("summaryContent"), Js::str("They said hello."));
    assert_eq!(result.prop("contextUsage").prop("currentTokens"), Js::Num(100.0));
    assert_eq!(host.sent("session.history.compact"), [json!({ "sessionId": "s-1" })]);
    assert_eq!(host.sent("runtime.shutdown").len(), 1);

    let mut turn = host.turn("hello");
    turn.settings.keep_warm = true;
    let (reply, _) = host.run(turn).await;
    let session = reply.session_id.unwrap();
    let before = starts();
    host.provider.compact(&compact(&session, Some("keep names"))).await.unwrap();
    assert_eq!(starts(), before);
    assert_eq!(host.sent("session.history.compact")[1]["customInstructions"], "keep names");
    assert_eq!(host.sent("session.detach").last().unwrap()["sessionId"], json!(session));
    assert!(host.clis.clis.parked("chat").is_some());

    let failed = host.provider.compact(&compact("missing", None)).await.unwrap_err();
    assert_eq!(failed, CompactError::Failed("Session not found: missing".into()));
}

#[tokio::test]
async fn a_session_goes_back_on_a_cli_of_its_own() {
    let host = host!();
    let mut turn = host.turn("hello");
    turn.settings.keep_warm = true;
    let session = host.run(turn).await.0.session_id.unwrap();
    let rewind = |event: &str| Rewind {
        chat: "chat".into(),
        session_id: session.clone(),
        working_directory: host.data.path().to_string_lossy().into_owned(),
        event_id: event.into(),
    };
    assert_eq!(host.provider.rewind(&rewind("e-1")).await, Ok(None));
    let sent = host.sent("session.history.truncate");
    assert_eq!(sent, [json!({ "sessionId": session, "eventId": "e-1" })]);
    // The one with the whole history is gone, and the one for this too.
    assert!(host.clis.clis.parked("chat").is_none());
    assert_eq!(host.sent("runtime.shutdown").len(), host.sent("connect").len());

    let failed = host.provider.rewind(&rewind("gone")).await;
    assert_eq!(failed, Err(CompactError::Failed("Event not found: gone".into())));
}

/// Never answers; says what it is asked, and when nobody waits any more.
struct Waits(mpsc::UnboundedSender<Option<Value>>);

struct Gone(mpsc::UnboundedSender<Option<Value>>);

impl Drop for Gone {
    fn drop(&mut self) {
        let _ = self.0.send(None);
    }
}

#[async_trait]
impl Approver for Waits {
    async fn ask(&self, request: &Value) -> Result<Decision, String> {
        let _gone = Gone(self.0.clone());
        let _ = self.0.send(Some(request.clone()));
        std::future::pending().await
    }
}

#[tokio::test]
async fn a_chat_waits_until_its_account_is_back() {
    let host = host!();
    let accounts = host.provider.clis.accounts().unwrap().clone();
    accounts.choose(COPILOT, Some("me")).unwrap();
    let (asks, mut asked) = mpsc::unbounded_channel();
    let nobody = || Arc::new(Approves(Ok(Decision::Deny), Mutex::default()));
    let mut running = host.start_asking(host.turn("Hi"), nobody(), Arc::new(Waits(asks.clone())));
    let card = asked.recv().await.unwrap().unwrap();
    assert_eq!(
        card,
        json!({
            "kind": "provider-account", "provider": "copilot", "name": "Copilot",
            "computer": coc_base::logging::hostname(), "used": "someone", "source": "sign-in", "wanted": "me",
        })
    );
    assert!(host.sent("session.create").is_empty(), "nothing went to the wrong account");
    // Another sign-in that is not the right one either: a new card.
    accounts.look_again();
    assert_eq!(asked.recv().await.unwrap(), None);
    assert_eq!(asked.recv().await.unwrap(), Some(card));
    accounts.choose(COPILOT, Some("someone")).unwrap();
    running.session().await;
    let (reply, _) = running.end().await;
    assert_eq!(reply.error, None);
    assert_eq!(host.sent("session.send").len(), 1);

    // Stopped while it waits.
    accounts.choose(COPILOT, None).unwrap();
    host.provider.leave("chat").await;
    while asked.try_recv().is_ok() {}
    let running = host.start_asking(host.turn("Hi"), nobody(), Arc::new(Waits(asks)));
    assert_eq!(asked.recv().await.unwrap().unwrap()["wanted"], Value::Null);
    running.cancel.cancel();
    let (reply, _) = running.end().await;
    assert_eq!(reply.error.as_deref(), Some("Request aborted"));
}

#[tokio::test]
async fn the_person_picks_the_account_or_the_chat_stops() {
    let host = host!();
    let accounts = host.provider.clis.accounts().unwrap().clone();
    let changed = async || {
        host.provider.leave("chat").await;
        accounts.choose(COPILOT, Some("me")).unwrap();
    };
    changed().await;
    let (reply, _) = host.start(host.turn("Hi"), Decision::Deny).end().await;
    let error = reply.error.unwrap();
    assert!(error.starts_with("Copilot now uses someone on this computer, not me."), "{error}");

    let mut alone = host.turn("Hi");
    alone.settings.attended = false;
    let mut scheduled = host.turn("Hi");
    scheduled.ask.payload["context"] = json!({ "scheduleId": "sch_1" });
    for turn in [alone, scheduled] {
        let error = host.start(turn, Decision::ApproveSession).end().await.0.error.unwrap();
        assert!(error.contains("Sign in under AI providers"), "{error}");
    }
    assert!(host.sent("session.create").is_empty());

    let (reply, _) = host.start(host.turn("Hi"), Decision::ApproveSession).end().await;
    assert_eq!(reply.error, None);
    host.provider.leave("chat").await;
    assert_eq!(host.run(host.turn("Hi")).await.0.error, None, "it is the chosen one now");
}

#[tokio::test]
async fn computer_use_waits_for_the_chosen_account_before_sending() {
    let Some(node) = node() else { return };
    let host = Host::with_options(node, &[("FAKE_COPILOT_TOKEN", "gho_test1234")], true);
    let accounts = host.provider.clis.accounts().unwrap().clone();
    accounts.choose(COPILOT, Some("me")).unwrap();
    let (asks, mut asked) = mpsc::unbounded_channel();
    let mut turn = host.turn("Hi");
    turn.settings.computer_use = true;
    let mut running = host.start_asking(
        turn,
        Arc::new(Approves(Ok(Decision::Deny), Mutex::default())),
        Arc::new(Waits(asks)),
    );
    let card = asked.recv().await.unwrap().unwrap();
    assert_eq!(card["kind"], "provider-account");
    assert_eq!(card["used"], "someone");
    assert!(host.sent("session.create").is_empty());
    let home = host.sent("computer-home")[0]["path"].as_str().unwrap().to_owned();
    assert!(std::path::Path::new(&home).is_dir());
    accounts.choose(COPILOT, Some("someone")).unwrap();
    running.session().await;
    let (reply, _) = running.end().await;
    assert_eq!(reply.error, None);
    assert_eq!(reply.session_id, None);
    assert!(host.sent("computer-home").iter().all(|entry| entry["path"] == home));
    assert_eq!(host.sent("session.send").len(), 1);
    assert!(!std::path::Path::new(&home).exists());
    accounts.choose(COPILOT, Some("me")).unwrap();
    let mut scheduled = host.turn("Hi");
    scheduled.settings.computer_use = true;
    scheduled.ask.payload["context"] = json!({ "scheduleId": "sch_1" });
    let (reply, _) = host.start(scheduled, Decision::ApproveSession).end().await;
    assert!(reply.error.unwrap().contains("Sign in under AI providers"));
    assert_eq!(host.sent("session.send").len(), 1);
}

#[tokio::test]
async fn computer_use_without_sign_in_waits_and_rechecks_or_cleans_up_on_stop() {
    let Some(node) = node() else { return };
    let files = tempfile::tempdir().unwrap();
    let signed_out = files.path().join("signed-out");
    let path = signed_out.to_string_lossy().into_owned();
    let host = Host::with_options(
        node,
        &[("FAKE_COPILOT_TOKEN", "gho_test1234"), ("FAKE_COPILOT_SIGNED_OUT", &path)],
        true,
    );
    let accounts = host.provider.clis.accounts().unwrap().clone();
    accounts.choose(COPILOT, Some("someone")).unwrap();
    for stopped in [true, false] {
        std::fs::write(&signed_out, "").unwrap();
        let (asks, mut asked) = mpsc::unbounded_channel();
        let mut turn = host.turn("Hi");
        turn.settings.computer_use = true;
        let mut running = host.start_asking(
            turn,
            Arc::new(Approves(Ok(Decision::Deny), Mutex::default())),
            Arc::new(Waits(asks)),
        );
        let card = asked.recv().await.unwrap().unwrap();
        assert_eq!(card["kind"], "provider-account");
        assert_eq!(card["used"], Value::Null);
        assert!(host.sent("session.create").is_empty());
        let home = host.sent("computer-home").last().unwrap()["path"].as_str().unwrap().to_owned();
        assert!(std::path::Path::new(&home).is_dir());
        if stopped {
            running.cancel.cancel();
        } else {
            std::fs::remove_file(&signed_out).unwrap();
            accounts.look_again();
            running.session().await;
        }
        let (reply, _) = running.end().await;
        if stopped {
            assert_eq!(reply.error.as_deref(), Some("Request aborted"));
            assert!(host.sent("session.send").is_empty());
        } else {
            assert_eq!(reply.error, None);
            assert_eq!(host.sent("session.send").len(), 1);
            assert_eq!(
                host.sent("computer-home").last().unwrap()["path"],
                home,
                "the retry keeps the same isolated folder"
            );
        }
        assert!(!std::path::Path::new(&home).exists());
    }
}
