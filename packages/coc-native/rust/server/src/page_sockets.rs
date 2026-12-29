//! The dashboard's own live connection, `/ws`: agent commands for the browser of
//! one open desktop window, and questions to one open dashboard or about the
//! extension page a window shows. Which window
//! serves what is decided by `coc_native_core::live_relays`; this module gives
//! it sockets, time limits and callers.
//!
//! A command waits for the user without a time limit, and a caller that goes away
//! stops it.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use coc_native_core::live_relays::{
    browser::BrowserRelay, dashboard::DashboardRelay, extension_page::ExtensionPageRelay,
};
use coc_native_core::llm_tools::browser_sites;
use coc_native_core::ralph::json::Js;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use crate::rpc::{self, RpcError, Upstream};
use crate::services::Registry;
use crate::websocket::{self, closing, Socket, SocketHandler, HEARTBEAT};

const SOCKET_PATH: &str = "/ws";
/// The stream of what the pages and the relays must hear.
const UPDATES_STREAM: &str = "page-updates";
const RECONNECT_DELAY: Duration = Duration::from_secs(1);
/// How long a page waits for the first update, which has the settings.
const CONNECT_WAIT: Duration = Duration::from_secs(10);
/// How long a window has for a browser command, not counting the user's time.
const COMMAND_LIMIT: Duration = Duration::from_secs(60);
const QUESTION_LIMIT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
enum Relay {
    Browser,
    Dashboard,
    ExtensionPage,
}

enum Outcome {
    /// The answer's JSON text.
    Answer(String),
    Failed(String),
    Aborted,
}

impl Outcome {
    /// The line of the stream.
    fn line(self) -> Value {
        match self {
            Outcome::Answer(answer) => json!({ "answer": answer }),
            Outcome::Failed(error) => json!({ "error": error }),
            Outcome::Aborted => json!({ "aborted": true }),
        }
    }
}

struct Page {
    id: String,
    send: UnboundedSender<Message>,
}

/// A request a window is working on.
struct Call {
    done: oneshot::Sender<Outcome>,
    /// Whether its time limit runs.
    clock: watch::Sender<bool>,
}

struct State {
    browser: BrowserRelay,
    dashboard: DashboardRelay,
    extension_page: ExtensionPageRelay,
    pages: HashMap<u32, Page>,
    last_page: u32,
    calls: HashMap<String, Call>,
    /// The browser settings every browser operation runs under.
    policy: Js,
    data_dir: String,
    /// Sites allowed once: workspace, chat and site.
    allowed_once: HashSet<(String, String, String)>,
}

impl State {
    /// Runs an operation and carries out what it decided. `answer` is what a
    /// call gets when the relay only says that its answer is valid.
    fn run(&mut self, relay: Relay, op: Vec<(&str, Js)>, answer: Option<&Js>) -> Js {
        let decided = self.decide(relay, op);
        self.carry_out(&decided, answer);
        decided
    }

    fn decide(&mut self, relay: Relay, mut op: Vec<(&str, Js)>) -> Js {
        // As JSON would carry it: a field that is not there is missing.
        op.retain(|(_, value)| !matches!(value, Js::Undef));
        let decided = match relay {
            Relay::Browser => {
                op.push(("policy", self.policy.clone()));
                self.browser.run(&Js::obj(op))
            }
            Relay::Dashboard => self.dashboard.run(&Js::obj(op)),
            Relay::ExtensionPage => self.extension_page.run(&Js::obj(op)),
        };
        decided.expect("this module names only operations the relays know")
    }

    fn carry_out(&mut self, decided: &Js, answer: Option<&Js>) {
        let Some(Js::Arr(effects)) = decided.get("effects") else { return };
        for effect in effects {
            if let Some(page) = effect.get("send") {
                // A page that is just gone ends its calls as it disconnects.
                if let Some(page) = self.pages.get(&(page.to_number() as u32)) {
                    let _ = page.send.send(Message::text(string(effect, "text")));
                }
            } else if effect.get("clock").is_some() {
                if let Some(call) = self.calls.get(&string(effect, "clock")) {
                    call.clock.send_replace(effect.prop("run").truthy());
                }
            } else if effect.get("allow").is_some() {
                self.allow_site(effect);
            } else if let Some(call) = self.calls.remove(&string(effect, "finish")) {
                let outcome = if effect.prop("aborted").truthy() {
                    Outcome::Aborted
                } else if effect.get("error").is_some() {
                    Outcome::Failed(string(effect, "error"))
                } else {
                    let ok = effect.prop("ok");
                    let answer = answer.unwrap_or(&ok).stringify();
                    Outcome::Answer(answer.unwrap_or_else(|| "null".to_owned()))
                };
                let _ = call.done.send(outcome);
            }
        }
    }

    fn allow_site(&mut self, effect: &Js) {
        let site = string(effect, "site");
        if string(effect, "allow") != "always" {
            let chat = (string(effect, "workspaceId"), string(effect, "processId"));
            self.allowed_once.insert((chat.0, chat.1, site));
            return;
        }
        let args = Js::obj(vec![("dataDir", Js::str(&*self.data_dir)), ("site", Js::str(site))]);
        if let Err(error) = browser_sites::add(&args) {
            eprintln!("[coc-server] {}", error.message);
        }
    }

    fn is_allowed(&self, ask: &Js) -> bool {
        let site = string(ask, "site");
        let once = (string(ask, "workspaceId"), string(ask, "processId"), site.clone());
        let args = Js::obj(vec![("dataDir", Js::str(&*self.data_dir))]);
        self.allowed_once.contains(&once)
            || matches!(browser_sites::list(&args), Js::Arr(sites) if sites.contains(&Js::Str(site)))
    }

    /// One update of `page-updates`.
    fn update(&mut self, update: &Js) {
        if let Some(policy) = update.get("policy") {
            self.policy = policy.clone();
            self.data_dir = string(update, "dataDir");
            self.run(Relay::Browser, vec![op("sync")], None);
        } else if update.get("all").is_some() {
            let text = Message::text(string(update, "all"));
            for page in self.pages.values() {
                let _ = page.send.send(text.clone());
            }
        } else if let Some(chat) = update.get("finish") {
            let fields = ["workspaceId", "processId"].map(|key| (key, chat.prop(key)));
            let mut finish = vec![op("finishProcess")];
            finish.extend(fields);
            self.run(Relay::Browser, finish, None);
        } else if let Some(chat) = update.get("forget") {
            let chat = (string(chat, "workspaceId"), string(chat, "processId"));
            self.allowed_once.retain(|(workspace, id, _)| (workspace, id) != (&chat.0, &chat.1));
        }
    }

    /// What a page sent; anything that is not a message of `/ws` is passed over.
    fn message(&mut self, page: u32, text: &str) {
        let Some(message) = Js::parse(text) else { return };
        let Some(from) = self.pages.get(&page) else { return };
        let (client, client_id) =
            (("client", Js::Num(page.into())), ("clientId", Js::str(&*from.id)));
        let with = |name: &'static str, fields: &[&'static str]| {
            let mut fields: Vec<_> = fields.iter().map(|key| (*key, message.prop(key))).collect();
            fields.extend([op(name), client.clone(), client_id.clone()]);
            fields
        };
        use Relay::{Browser, Dashboard, ExtensionPage};
        match string(&message, "type").as_str() {
            "ping" => {
                let _ = from.send.send(Message::text(json!({ "type": "pong" }).to_string()));
            }
            "dashboard-discovery-capability" => {
                let advertise = with("advertise", &["workspaceId", "revision", "focused"]);
                self.run(Dashboard, advertise, None);
            }
            "dashboard-discovery-clear" => {
                self.run(Dashboard, with("disconnect", &[]), None);
            }
            kind @ ("dashboard-workspaces-result" | "dashboard-chats-result") => {
                let chats = kind == "dashboard-chats-result";
                let mut reply = with("reply", &["reply"]);
                reply.push(("kind", Js::str(if chats { "chats" } else { "workspaces" })));
                self.run(Dashboard, reply, None);
            }
            "extension-page-capability" => {
                self.run(ExtensionPage, with("advertise", &["canvases"]), None);
            }
            "extension-page-result" => {
                self.run(ExtensionPage, with("reply", &["reply"]), None);
            }
            "browser-capability" => {
                let fields = ["workspaceId", "focused", "background", "humanTakeoverSupported"];
                self.run(Browser, with("advertise", &fields), None);
            }
            "browser-capability-clear" => {
                self.run(Browser, with("clear", &["background"]), None);
            }
            "browser-takeover-state" => {
                self.run(Browser, with("takeoverState", &["state"]), None);
            }
            "browser-command-result" => {
                let result = message.prop("reply").prop("result");
                self.run(Browser, with("reply", &["reply"]), Some(&result));
            }
            "browser-command-waiting" => {
                self.run(Browser, with("waiting", &["id", "waiting"]), None);
            }
            "browser-navigation-check" => {
                let mut check = with("navigationCheck", &[]);
                check.push(("message", message.clone()));
                let decided = self.run(Browser, check.clone(), None);
                if let Some(ask) = decided.get("ask") {
                    check.push(("allowed", self.is_allowed(ask).into()));
                    self.run(Browser, check, None);
                }
            }
            "browser-navigation-answer" => {
                self.run(Browser, with("navigationAnswer", &["checkId", "answer"]), None);
            }
            _ => {}
        }
    }

    fn disconnect(&mut self, page: u32) {
        let Some(gone) = self.pages.remove(&page) else { return };
        for relay in [Relay::Browser, Relay::Dashboard, Relay::ExtensionPage] {
            let client = ("client", Js::Num(page.into()));
            let disconnect = vec![op("disconnect"), client, ("clientId", Js::str(&*gone.id))];
            self.run(relay, disconnect, None);
        }
    }
}

struct Inner {
    state: Mutex<State>,
    /// Whether the updates come in.
    connected: watch::Sender<bool>,
}

/// The open pages of this server.
#[derive(Clone)]
pub struct PageSockets(Arc<Inner>);

impl Default for PageSockets {
    fn default() -> Self {
        let state = State {
            browser: BrowserRelay::default(),
            dashboard: DashboardRelay::default(),
            extension_page: ExtensionPageRelay::default(),
            pages: HashMap::new(),
            last_page: 0,
            calls: HashMap::new(),
            policy: Js::obj(Vec::new()),
            data_dir: String::new(),
            allowed_once: HashSet::new(),
        };
        Self(Arc::new(Inner { state: Mutex::new(state), connected: watch::Sender::new(false) }))
    }
}

impl PageSockets {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Follow the updates for as long as this process runs.
    pub fn connect(&self, node: &Upstream) {
        let (pages, node) = (self.clone(), node.clone());
        tokio::spawn(async move {
            loop {
                let error = pages.follow(&node).await;
                pages.lose();
                rpc::before_reconnect("the page updates", &error, RECONNECT_DELAY).await;
            }
        });
    }

    async fn follow(&self, node: &Upstream) -> RpcError {
        let mut updates = match rpc::stream(node, UPDATES_STREAM, &json!({})).await {
            Ok(updates) => updates,
            Err(error) => return error,
        };
        loop {
            match updates.next_js().await {
                Ok(update) => {
                    self.state().update(&update);
                    // The first one has the settings.
                    self.0.connected.send_if_modified(|on| !std::mem::replace(on, true));
                }
                Err(error) => return error,
            }
        }
    }

    fn lose(&self) {
        let mut state = self.state();
        self.0.connected.send_replace(false);
        for page in state.pages.values() {
            let _ = page.send.send(closing(1001, "Server connection lost"));
        }
        let pages: Vec<u32> = state.pages.keys().copied().collect();
        for page in pages {
            state.disconnect(page);
        }
    }

    /// Sends a request to a window and waits for its answer; stops it once
    /// `caller` is closed.
    async fn call(
        &self,
        relay: Relay,
        name: &'static str,
        request: &Js,
        limit: Duration,
        caller: &mpsc::Sender<Value>,
    ) -> Outcome {
        let id = uuid::Uuid::new_v4().to_string();
        let (done, mut answered) = oneshot::channel();
        let (clock, mut runs) = watch::channel(true);
        let mut start: Vec<_> = match request {
            Js::Obj(fields) => fields.iter().map(|(key, value)| (&**key, value.clone())).collect(),
            _ => Vec::new(),
        };
        start.extend([op(name), ("id", Js::str(&*id))]);
        let decided = {
            let mut state = self.state();
            let decided = state.decide(relay, start);
            let refused = decided.get("refused").map(|_| string(&decided, "refused"));
            if refused.is_none() {
                state.calls.insert(id.clone(), Call { done, clock });
            }
            state.carry_out(&decided, None);
            if let Some(why) = refused {
                return Outcome::Failed(why);
            }
            decided
        };
        let mut left = limit;
        loop {
            let (running, since) = (*runs.borrow_and_update(), Instant::now());
            let ended = tokio::select! {
                biased;
                outcome = &mut answered => return outcome.unwrap_or(Outcome::Aborted),
                () = caller.closed() => {
                    let chat = ["workspaceId", "processId"].map(|key| (key, request.prop(key)));
                    let mut abort = vec![op("abort"), ("turnId", decided.prop("turnId"))];
                    abort.extend(chat);
                    abort
                }
                () = tokio::time::sleep(left), if running => vec![op("timeout")],
                Ok(()) = runs.changed() => {
                    if running {
                        left = left.saturating_sub(since.elapsed());
                    }
                    continue;
                }
            };
            let mut end = ended;
            end.push(("id", Js::str(&*id)));
            self.end(relay, end, &id);
            return answered.await.unwrap_or(Outcome::Aborted);
        }
    }

    /// Whether agents may use the browser; `None` while the settings are unknown.
    pub fn enabled(&self) -> Option<bool> {
        let connected = *self.0.connected.borrow();
        connected.then(|| self.state().policy.prop("enabled").truthy())
    }

    /// Counts how often the user took the browser over from the chat of `chat`.
    pub fn takeovers(&self, chat: &Js) -> f64 {
        let mut revision = vec![op("revision")];
        revision.extend(["workspaceId", "processId"].map(|key| (key, chat.prop(key))));
        let decided = self.state().run(Relay::Browser, revision, None);
        decided.prop("revision").to_number()
    }

    /// Has a desktop window run an agent's command; dropping this stops it.
    pub async fn execute(&self, request: Js) -> Result<Js, String> {
        self.ask(Relay::Browser, "execute", request, COMMAND_LIMIT).await
    }

    /// What the open dashboard of `workspace` can see: its workspaces, or the
    /// chats that `query` finds. Dropping this stops the question.
    pub async fn discover(&self, workspace: Js, query: Js) -> Result<Js, String> {
        let request = Js::obj(vec![("workspaceId", workspace), ("query", query)]);
        self.ask(Relay::Dashboard, "ask", request, QUESTION_LIMIT).await
    }

    /// What the desktop window that shows the extension canvas has on its page.
    /// Dropping this stops the question.
    pub async fn read_extension_page(&self, workspace: Js, canvas: Js) -> Result<Js, String> {
        let request = Js::obj(vec![("workspaceId", workspace), ("canvasId", canvas)]);
        self.ask(Relay::ExtensionPage, "ask", request, QUESTION_LIMIT).await
    }

    async fn ask(
        &self,
        relay: Relay,
        name: &'static str,
        request: Js,
        limit: Duration,
    ) -> Result<Js, String> {
        let (caller, mut line) = mpsc::channel(1);
        let pages = self.clone();
        tokio::spawn(async move {
            let answered = pages.call(relay, name, &request, limit, &caller);
            let _ = caller.send(answered.await.line()).await;
        });
        let line = line.recv().await.unwrap_or_default();
        match line["answer"].as_str().and_then(Js::parse) {
            Some(answer) => Ok(answer),
            None => Err(line["error"].as_str().unwrap_or("The request was stopped").to_owned()),
        }
    }

    fn end(&self, relay: Relay, end: Vec<(&str, Js)>, id: &str) {
        let mut state = self.state();
        state.run(relay, end, None);
        // Ended by that, unless its answer was already on the way.
        state.calls.remove(id);
    }

    /// Answers WebSocket handshakes. The caller has checked who asks.
    fn sockets(&self) -> SocketHandler {
        let pages = self.clone();
        Arc::new(move |req| {
            let pages = pages.clone();
            websocket::open(req, move |socket| pages.serve(socket))
        })
    }

    async fn serve(self, mut socket: Socket) {
        let mut connected = self.0.connected.subscribe();
        let ready = connected.wait_for(|connected| *connected);
        if !matches!(tokio::time::timeout(CONNECT_WAIT, ready).await, Ok(Ok(_))) {
            let _ = socket.send(closing(1011, "Internal server error")).await;
            return;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (mut write, mut read) = socket.split();
        let (send, mut queued) = mpsc::unbounded_channel();
        let welcome = json!({
            "type": "welcome", "clientId": id,
            "timestamp": coc_native_core::dreams::now_millis(),
        });
        let _ = send.send(Message::text(welcome.to_string()));
        let page = {
            let mut state = self.state();
            if !*self.0.connected.borrow() {
                return;
            }
            state.last_page += 1;
            let page = state.last_page;
            state.pages.insert(page, Page { id, send: send.clone() });
            page
        };
        // Its own task: a page that reads slowly must not hold up its input.
        let mut writer = tokio::spawn(async move {
            while let Some(message) = queued.recv().await {
                let last = message.is_close();
                if write.send(message).await.is_err() || last {
                    break;
                }
            }
        });
        let mut heartbeat = tokio::time::interval(HEARTBEAT);
        heartbeat.tick().await;
        let mut alive = true;
        loop {
            tokio::select! {
                message = read.next() => match message {
                    Some(Ok(Message::Pong(_))) => alive = true,
                    Some(Ok(message @ (Message::Text(_) | Message::Binary(_)))) => {
                        let text = message.into_data();
                        self.state().message(page, &String::from_utf8_lossy(&text));
                    }
                    Some(Ok(Message::Ping(_) | Message::Frame(_))) => {}
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                },
                _ = heartbeat.tick() => {
                    if !std::mem::take(&mut alive) {
                        writer.abort();
                        break;
                    }
                    let _ = send.send(Message::Ping(Bytes::new()));
                }
                // The connection failed, or the server closed it.
                _ = &mut writer => break,
            }
        }
        self.state().disconnect(page);
    }

    /// Answer the pages' live connections here.
    pub fn accept(&self, registry: &mut Registry) {
        registry.accept_sockets(SOCKET_PATH, self.sockets());
    }
}

fn op(name: &'static str) -> (&'static str, Js) {
    ("op", Js::str(name))
}

fn string(value: &Js, key: &str) -> String {
    match value.get(key) {
        Some(Js::Str(text)) => text.clone(),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn js(value: Value) -> Js {
        Js::parse(&value.to_string()).unwrap()
    }

    /// Pages with browser control on and one window showing `w`; what the
    /// window gets comes out of the receiver.
    fn window() -> (PageSockets, mpsc::UnboundedReceiver<Message>) {
        let pages = PageSockets::default();
        let (send, got) = mpsc::unbounded_channel();
        let mut state = pages.state();
        state.update(&js(json!({ "policy": { "enabled": true, "approval": true } })));
        state.pages.insert(1, Page { id: "window".into(), send });
        let shows = json!({ "type": "browser-capability", "workspaceId": "w", "focused": true });
        state.message(1, &shows.to_string());
        drop(state);
        pages.0.connected.send_replace(true);
        (pages, got)
    }

    fn next(got: &mut mpsc::UnboundedReceiver<Message>) -> Value {
        serde_json::from_str(got.try_recv().unwrap().to_text().unwrap()).unwrap()
    }

    type Execute = tokio::task::JoinHandle<(Value, Duration)>;

    /// A command and the caller's end of it.
    async fn execute(pages: &PageSockets) -> (Execute, mpsc::Receiver<Value>) {
        let request = js(json!({
            "workspaceId": "w", "processId": "p", "command": { "action": "snapshot" },
            "turnId": "t", "inputAllowed": true,
        }));
        let (caller, open) = mpsc::channel(1);
        let pages = pages.clone();
        let call = tokio::spawn(async move {
            let since = Instant::now();
            let limit = COMMAND_LIMIT;
            let outcome = pages.call(Relay::Browser, "execute", &request, limit, &caller).await;
            (outcome.line(), since.elapsed())
        });
        tokio::task::yield_now().await;
        (call, open)
    }

    #[tokio::test(start_paused = true)]
    async fn a_command_has_a_minute_without_the_time_it_waits_for_the_user() {
        let (pages, mut got) = window();
        let (call, _open) = execute(&pages).await;
        let id = next(&mut got)["request"]["id"].clone();
        let waiting = |waiting: bool| {
            let message =
                json!({ "type": "browser-command-waiting", "id": id, "waiting": waiting });
            pages.state().message(1, &message.to_string());
        };
        tokio::time::sleep(Duration::from_secs(40)).await;
        waiting(true);
        tokio::time::sleep(Duration::from_secs(3600)).await;
        assert!(!call.is_finished());
        waiting(false);
        let (outcome, took) = call.await.unwrap();
        assert_eq!(outcome, json!({ "error": "Browser command timed out after 60s" }));
        assert_eq!(took, Duration::from_secs(3660));
        assert_eq!(next(&mut got), json!({ "type": "browser-command-cancel", "id": id }));
        assert!(pages.state().calls.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_caller_that_goes_away_stops_its_command() {
        let (pages, mut got) = window();
        let (call, open) = execute(&pages).await;
        let id = next(&mut got)["request"]["id"].clone();
        drop(open);
        assert_eq!(call.await.unwrap(), (json!({ "aborted": true }), Duration::ZERO));
        assert_eq!(next(&mut got)["type"], "browser-turn-finished");
        assert_eq!(next(&mut got), json!({ "type": "browser-command-cancel", "id": id }));
    }

    #[tokio::test]
    async fn an_extension_page_is_read_from_the_window_that_shows_it() {
        let (pages, mut got) = window();
        let read = |canvas: &'static str| {
            let pages = pages.clone();
            tokio::spawn(
                async move { pages.read_extension_page(Js::str("w"), Js::str(canvas)).await },
            )
        };
        let canvases = json!([{ "workspaceId": "w", "canvasId": "a" }]);
        let shows = json!({ "type": "extension-page-capability", "canvases": canvases });
        pages.state().message(1, &shows.to_string());
        let call = read("a");
        let sent = got.recv().await.unwrap();
        let sent: Value = serde_json::from_str(sent.to_text().unwrap()).unwrap();
        assert_eq!(sent["request"]["canvasId"], "a");
        let page = json!({ "title": "Board", "text": "3 tasks", "truncated": false });
        let reply = json!({ "id": sent["request"]["id"], "page": page });
        let result = json!({ "type": "extension-page-result", "reply": reply });
        pages.state().message(1, &result.to_string());
        assert_eq!(call.await.unwrap().unwrap().stringify().unwrap(), page.to_string());
        assert!(read("b").await.unwrap().unwrap_err().contains("No CoC desktop window shows"));
        assert!(pages.state().calls.is_empty());
    }

    #[tokio::test]
    async fn lost_updates_disconnect_every_page() {
        let (pages, mut got) = window();
        let (call, _open) = execute(&pages).await;
        next(&mut got);
        pages.lose();
        let error = "CoC desktop window disconnected during browser command";
        assert_eq!(call.await.unwrap().0, json!({ "error": error }));
        assert!(got.try_recv().unwrap().is_close());
        let (refused, _open) = execute(&pages).await;
        let error = "No CoC desktop window is open for this workspace";
        assert_eq!(refused.await.unwrap().0, json!({ "error": error }));
        assert!(pages.state().pages.is_empty());
    }
}
