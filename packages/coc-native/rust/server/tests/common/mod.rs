//! A front, and stand-ins for the parts of the server that its stores ask,
//! which record what they are asked.

// Each test program compiles its own copy and may use only part of it.
#![allow(dead_code)]

pub mod graph;
pub mod microsoft;
pub mod phone;
pub mod queue;
pub mod remote;
mod stores;
#[allow(dead_code)]
pub mod teams;

use std::collections::HashMap;
use std::future::IntoFuture;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::extract::DefaultBodyLimit;
use axum::http::{Request, Uri};
use axum::Router;
use bytes::Bytes;
use coc_api::v1::{
    ListAccountsRequest, ListAccountsResponse, ListExtensionsRequest, ListExtensionsResponse,
    ListRemoteServersRequest, ListRemoteServersResponse, UpdateExtensionRequest,
    UpdateExtensionResponse, UpdateSettingsRequest, UpdateSettingsResponse,
};
use coc_server::account_chats::AccountChats;
use coc_server::accounts::{self, Providers};
use coc_server::agent_tools::AgentTools;
use coc_server::chat_database::ChatDatabase;
use coc_server::chat_delivery::ChatDelivery;
use coc_server::chat_timers::ChatTimers;
use coc_server::file_store::FileStore;
use coc_server::internal::ErrorCode;
use coc_server::language_servers::LanguageServers;
use coc_server::live_config::LiveConfig;
use coc_server::pairings::PhonePairings;
use coc_server::peer_links::PeerLinks;
use coc_server::pr_watches::PrWatches;
use coc_server::proxy::{Front as Proxy, Readiness};
use coc_server::remote_servers::RemoteServers;
use coc_server::rpc::Upstream;
use coc_server::sandboxes::Sandboxes;
use coc_server::schedule_runs::ScheduleRuns;
use coc_server::services::repo_status::RepoStatus;
use coc_server::services::sandbox_thread_asks::{Parts, ThreadStarts};
use coc_server::services::{decode, encode, failed, project_config, Codec, Registry};
use coc_server::stores::Stores;
use coc_server::task_queues::TaskQueues;
use coc_server::teams_chats::TeamsChats;
use coc_server::teams_connection::TeamsConnection;
use coc_server::terminals::Terminals;
use coc_server::transforms::Transforms;
use coc_server::voice::Voice;
use coc_server::whatsapp_connection::WhatsAppConnection;
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

/// The (path, body) of each request the stand-in for the rest of the server got.
pub type Seen = Arc<Mutex<Vec<(String, String)>>>;

/// How the stand-in for the rest of the server answers one query or stream. A test
/// passes the answers it needs (`Front::start_answering`), so a new query's fake
/// answer lives in the test file, or a file of its own here, never in this one.
#[derive(Clone)]
pub enum NodeAnswer {
    /// `{"result": <value>}`, whatever the body.
    Result(Value),
    /// The whole answer, from the request's body.
    Reply(Arc<dyn Fn(&str) -> String + Send + Sync>),
}

impl NodeAnswer {
    /// An answer made from each request's body.
    pub fn reply(reply: impl Fn(&str) -> String + Send + Sync + 'static) -> Self {
        NodeAnswer::Reply(Arc::new(reply))
    }

    fn answer(&self, body: &str) -> String {
        match self {
            NodeAnswer::Result(result) => json!({ "result": result }).to_string(),
            NodeAnswer::Reply(reply) => reply(body),
        }
    }
}

impl From<Value> for NodeAnswer {
    fn from(result: Value) -> Self {
        NodeAnswer::Result(result)
    }
}

/// The answer to `copilot-transform`: the scripted Copilot CLI, which says `reply`
/// to any prompt.
pub fn copilot_saying(reply: &str) -> NodeAnswer {
    let cli = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../core/tests/fixtures/copilot/fake-cli.cjs");
    let launch = json!({ "command": "node", "args": [cli], "set": { "FAKE_COPILOT_SAYS": reply } });
    json!({ "transport": "sdk", "launch": launch }).into()
}

/// The answer by query or stream name, or by method (`ChatService/GetChat`); any
/// other query gets `"node"`.
pub type Answers = HashMap<&'static str, NodeAnswer>;

/// Serves `app` on a free port of this computer until the test ends.
pub async fn serve(app: Router) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = app.layer(DefaultBodyLimit::disable());
    tokio::spawn(axum::serve(listener, app).into_future());
    addr
}

fn fake_node(answers: Answers, down: Arc<AtomicBool>) -> (Upstream, Seen) {
    let seen = Seen::default();
    let record = Arc::clone(&seen);
    let answers = Arc::new(answers);
    let app = Router::new().fallback(move |uri: Uri, body: Bytes| async move {
        if down.load(Ordering::Relaxed) {
            // Ends without an answer, and without a panic's message.
            std::panic::resume_unwind(Box::new("hangs up"));
        }
        let path = uri.path().to_owned();
        let body = String::from_utf8_lossy(&body).into_owned();
        let name = path
            .strip_prefix("/query/")
            .or_else(|| path.strip_prefix("/stream/"))
            .or_else(|| path.strip_prefix("/rpc/coc.v1."));
        let answer = match name.and_then(|name| answers.get(name)) {
            Some(answer) => answer.answer(&body),
            None if path.starts_with("/event/") => json!({ "result": null }).to_string(),
            None => "\"node\"".to_owned(),
        };
        record.lock().unwrap().push((path, body));
        answer
    });
    (Upstream::new(app.layer(DefaultBodyLimit::disable())), seen)
}

/// Only the stand-in, with these `answers` to queries.
pub fn node_answering(
    answers: impl IntoIterator<Item = (&'static str, NodeAnswer)>,
) -> (Upstream, Seen) {
    fake_node(answers.into_iter().collect(), Arc::default())
}

/// A server whose start is over.
pub fn ready() -> watch::Receiver<Readiness> {
    let (tx, ready) = watch::channel(Readiness::Ready);
    // Its last word.
    drop(tx);
    ready
}

/// The address of a front that answers what `registry` has.
pub async fn front_of(registry: Registry) -> SocketAddr {
    front_when(ready(), registry, None).await
}

/// [`front_of`] that waits until it is `ready`; `settings` name the pages that
/// may open WebSockets.
pub async fn front_when(
    ready: watch::Receiver<Readiness>,
    registry: Registry,
    settings: Option<LiveConfig>,
) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let proxy = Proxy::new(ready, Arc::new(OnceLock::from(registry)), Default::default(), settings);
    let (closed, grace) = (CancellationToken::new(), Duration::from_secs(10));
    tokio::spawn(proxy.serve(listener, None, closed, grace));
    addr
}

/// The other parts of the server, none of which knows any question.
pub fn nobody() -> Upstream {
    Upstream::new(Router::new())
}

/// The other parts of a server that has just stopped.
pub fn gone() -> Upstream {
    fake_node(Answers::new(), Arc::new(AtomicBool::new(true))).0
}

/// What sends the chats their messages.
pub fn delivery(chats: &ChatDatabase) -> ChatDelivery {
    ChatDelivery::new(chats.clone(), TaskQueues::new(chats.clone()))
}

/// `stores` with everything the chat apps need besides the chats; what a test
/// does not bring is off.
fn with_chat_apps(stores: Stores, chats: &ChatDatabase) -> Stores {
    let teams = || TeamsConnection::new(chats.clone(), None, Default::default());
    Stores {
        teams_chats: Some(stores.teams_chats.unwrap_or_default()),
        teams_connection: Some(stores.teams_connection.unwrap_or_else(teams)),
        account_chats: Some(stores.account_chats.unwrap_or_default()),
        whatsapp: Some(stores.whatsapp.unwrap_or_default()),
        ..stores
    }
}

/// `stores` with everything the automations need besides the files.
fn with_automation_parts(stores: Stores, chats: &ChatDatabase, schedules: &FileStore) -> Stores {
    let queue = stores.queue.unwrap_or_else(|| TaskQueues::new(chats.clone()));
    let runs = || ScheduleRuns::new(chats.clone(), schedules.clone(), queue.clone());
    let timers = || ChatTimers::new(chats.clone(), delivery(chats));
    let watches = || PrWatches::new(chats.clone(), delivery(chats));
    Stores {
        schedule_runs: Some(stores.schedule_runs.unwrap_or_else(runs)),
        chat_timers: Some(stores.chat_timers.unwrap_or_else(timers)),
        pr_watches: Some(stores.pr_watches.unwrap_or_else(watches)),
        transforms: Some(stores.transforms.unwrap_or_default()),
        queue: Some(queue),
        ..stores
    }
}

/// The parts that start the threads in `sandboxes`; no other server is known.
fn with_thread_starts(stores: Stores, chats: &ChatDatabase, sandboxes: &Sandboxes) -> Stores {
    let queue = stores.queue.unwrap_or_else(|| TaskQueues::new(chats.clone()));
    let servers = RemoteServers::new(chats.clone(), Default::default());
    let links = PeerLinks::default();
    links.open_at("here", None, None).unwrap();
    let starts = ThreadStarts::new(Parts {
        chats: chats.clone(),
        sandboxes: sandboxes.clone(),
        queues: queue.clone(),
        transforms: stores.transforms.clone(),
        servers: servers.clone(),
        links: links.clone(),
    });
    Stores {
        queue: Some(queue),
        remote_servers: Some(servers),
        peer_channel: Some(links),
        thread_starts: Some(starts),
        ..stores
    }
}

/// The methods of other services that an export and an import of a project call.
fn stand_in(registry: &mut Registry, answers: &Answers) {
    macro_rules! answer {
        ($method:literal, $request:ident, $response:ident) => {
            if let Some(answer) = answers.get($method).cloned() {
                let method = concat!("coc.v1.", $method);
                registry.register_unary(method, move |request: $request| {
                    let request = encode(Codec::Json, &request);
                    let answer = answer.answer(std::str::from_utf8(&request).unwrap());
                    let answer = decode::<$response>(Codec::Json, answer.into());
                    async move { answer.map_err(|error| failed("the stand-in", error.message)) }
                });
            }
        };
    }
    answer!("ServerService/ListRemoteServers", ListRemoteServersRequest, ListRemoteServersResponse);
    answer!("SettingService/ListAccounts", ListAccountsRequest, ListAccountsResponse);
    answer!("SettingService/UpdateSettings", UpdateSettingsRequest, UpdateSettingsResponse);
    answer!("ExtensionService/ListExtensions", ListExtensionsRequest, ListExtensionsResponse);
    answer!("ExtensionService/UpdateExtension", UpdateExtensionRequest, UpdateExtensionResponse);
    project_config::register(registry);
}

pub struct Front {
    public: SocketAddr,
    pub stores: Stores,
    seen: Seen,
    node_down: Arc<AtomicBool>,
    /// The stand-in that its stores ask.
    pub node: Upstream,
}

impl Front {
    /// A front that owns the stores of files and the chat database and answers the
    /// service `env` names (`COMMENT_SERVICE`). The rest of the server answers every
    /// query `"node"`.
    pub async fn start(env: &str) -> Front {
        Self::start_answering(env, []).await
    }

    /// [`Self::start`] with the rest of the server's `answers` to queries.
    pub async fn start_answering(
        env: &str,
        answers: impl IntoIterator<Item = (&'static str, NodeAnswer)>,
    ) -> Front {
        Self::start_with(env, Stores::default(), answers.into_iter().collect(), None).await
    }

    /// The account methods with these `providers`, and the rest of the server's
    /// `answers` to queries.
    pub async fn with_accounts(
        providers: Providers,
        answers: HashMap<&'static str, Value>,
    ) -> Front {
        let answers = answers.into_iter().map(|(name, result)| (name, result.into())).collect();
        Self::start_with("SettingService", Stores::default(), answers, Some(providers)).await
    }

    /// The Teams chats.
    pub async fn with_teams(chats: &TeamsChats, accounts: AccountChats) -> Front {
        let stores = Stores {
            teams_chats: Some(chats.clone()),
            account_chats: Some(accounts),
            ..Stores::default()
        };
        Self::start_with("MessagingService", stores, Answers::new(), None).await
    }

    /// The WhatsApp connection.
    pub async fn with_whatsapp(whatsapp: &WhatsAppConnection) -> Front {
        let stores = Stores { whatsapp: Some(whatsapp.clone()), ..Stores::default() };
        Self::start_with("MessagingService", stores, Answers::new(), None).await
    }

    /// The phone pairing methods.
    pub async fn with_pairings(pairings: PhonePairings) -> Front {
        let stores = Stores { pairings: Some(pairings), ..Stores::default() };
        Self::start_with("ServerService", stores, Answers::new(), None).await
    }

    /// The voice methods, with the rest of the server's `context` and its AI model's
    /// `reply`.
    pub async fn with_voice(voice: Voice, context: Value, reply: &str) -> Front {
        let stores = Stores { voice: Some(voice), ..Stores::default() };
        let reply = json!({ "reply": reply });
        let answers =
            Answers::from([("voice-context", context.into()), ("dictation-ai", reply.into())]);
        Self::start_with("ServerService", stores, answers, None).await
    }

    /// The voice methods, with the AI model asked here on a CLI that says `reply`.
    pub async fn with_voice_and_cli(voice: Voice, context: Value, reply: &str) -> Front {
        let transforms = Some(Transforms::default());
        let stores = Stores { voice: Some(voice), transforms, ..Stores::default() };
        let answers =
            [("voice-context", context.into()), ("copilot-transform", copilot_saying(reply))];
        Self::start_with("ServerService", stores, answers.into(), None).await
    }

    /// The setting methods, with the rest of the server's `settings-context`.
    pub async fn with_settings(context: Value) -> Front {
        let live = LiveConfig::default();
        live.open(context["configPath"].as_str().unwrap(), None).unwrap();
        let stores = Stores { settings: Some(live), ..Stores::default() };
        let answers = Answers::from([("settings-context", context.into())]);
        Self::start_with("SettingService", stores, answers, None).await
    }

    /// The terminals, with the answer to `terminal-context`.
    pub async fn with_terminals(terminals: Terminals, context: Value) -> Front {
        let stores = Stores { terminals: Some(terminals), ..Stores::default() };
        let answers = Answers::from([("terminal-context", context.into())]);
        Self::start_with("ServerService", stores, answers, None).await
    }

    /// The agents' own terminals, with the answer to `terminal-context`.
    pub async fn with_agent_terminals(terminals: Terminals, context: Value) -> Front {
        let stores = Stores { chat_terminals: Some(terminals), ..Stores::default() };
        let answers = Answers::from([("terminal-context", context.into())]);
        Self::start_with("ServerService", stores, answers, None).await
    }

    /// The language servers, with the answer to `language-server-context`.
    pub async fn with_language_servers(
        servers: LanguageServers,
        context: impl Fn(&str) -> String + Send + Sync + 'static,
    ) -> Front {
        let stores = Stores { language_servers: Some(servers), ..Stores::default() };
        let answers = Answers::from([("language-server-context", NodeAnswer::reply(context))]);
        Self::start_with("ExtensionService", stores, answers, None).await
    }

    /// What picks a chat's skills, with the answer to `skill-context`.
    pub async fn with_chat_skills(
        context: impl Fn(&str) -> String + Send + Sync + 'static,
    ) -> Front {
        let stores = Stores::default();
        let answers = Answers::from([("skill-context", NodeAnswer::reply(context))]);
        Self::start_with("ExtensionService", stores, answers, None).await
    }

    /// The remote servers, with every change going to the rest of the server.
    pub async fn with_remote_servers(servers: RemoteServers) -> Front {
        let stores = Stores { remote_servers: Some(servers), ..Stores::default() };
        Self::start_with("ServerService", stores, Answers::new(), None).await
    }

    /// The event channel to other servers, with the rest of the server's `answers` (its
    /// handlers answer `peer-event`).
    pub async fn with_peer_links(links: PeerLinks, answers: Answers) -> Front {
        let stores = Stores { peer_channel: Some(links), ..Stores::default() };
        Self::start_with("ServerService", stores, answers, None).await
    }

    /// The agents' tools, with the rest of the server's `answers`.
    pub async fn with_agent_tools(
        answers: impl IntoIterator<Item = (&'static str, NodeAnswer)>,
    ) -> Front {
        let chats = ChatDatabase::default();
        let transforms = Some(Transforms::default());
        let tools = AgentTools::new(
            chats.clone(),
            Default::default(),
            transforms,
            Default::default(),
            Default::default(),
        );
        let stores = Stores { chats: Some(chats), agent_tools: Some(tools), ..Stores::default() };
        Self::start_with("ChatService", stores, answers.into_iter().collect(), None).await
    }

    pub async fn start_with(
        service: &str,
        stores: Stores,
        answers: Answers,
        providers: Option<Providers>,
    ) -> Front {
        let node_down = Arc::new(AtomicBool::new(false));
        let (node, seen) = fake_node(answers.clone(), Arc::clone(&node_down));
        let chats = stores.chats.clone().unwrap_or_default();
        let sandboxes = stores.sandboxes.clone();
        let sandboxes = sandboxes.unwrap_or_else(|| Sandboxes::new(chats.clone()));
        sandboxes.connect(node.clone());
        let git_status = stores.git_status.clone();
        let git_status = git_status.unwrap_or_else(|| RepoStatus::new(chats.clone()));
        let schedules = stores.schedules.clone().unwrap_or_default();
        let stores = match service {
            "AutomationService" => with_automation_parts(stores, &chats, &schedules),
            "SandboxService" if stores.thread_starts.is_none() => {
                with_thread_starts(stores, &chats, &sandboxes)
            }
            "ExtensionService" => Stores {
                mcp_sign_ins: Some(stores.mcp_sign_ins.unwrap_or_default()),
                agent_catalog: Some(stores.agent_catalog.unwrap_or_default()),
                ..stores
            },
            "SettingService" => {
                Stores { settings: Some(stores.settings.unwrap_or_default()), ..stores }
            }
            "ChatService" => Stores {
                queue: Some(stores.queue.unwrap_or_else(|| TaskQueues::new(chats.clone()))),
                ..stores
            },
            "MessagingService" => with_chat_apps(stores, &chats),
            _ => stores,
        };
        let stores = Stores {
            sandboxes: Some(sandboxes),
            git_status: Some(git_status),
            comments: Some(FileStore::default()),
            schedules: Some(schedules),
            accounts: Some(FileStore::default()),
            chats: Some(chats),
            ..stores
        };
        for terminals in [&stores.terminals, &stores.chat_terminals].into_iter().flatten() {
            terminals.connect(&node);
        }
        if let Some(servers) = &stores.language_servers {
            servers.connect(&node);
        }
        if let Some(tools) = &stores.agent_tools {
            tools.connect(&node);
        }
        if let Some(status) = &stores.git_status {
            status.connect(&node);
        }
        if let Some(servers) = &stores.remote_servers {
            servers.connect(&node);
        }
        if let Some(links) = &stores.peer_channel {
            links.connect(&node);
            if let Some(starts) = &stores.thread_starts {
                links.start_threads(starts);
            }
            if let Some(moves) = &stores.thread_moves {
                links.move_threads(moves);
            }
        }
        if let Some(delivery) = stores.chat_delivery.clone() {
            tokio::spawn(delivery.start(node.clone()));
        }
        if let Some(timers) = &stores.chat_timers {
            tokio::spawn(timers.clone().start(node.clone(), CancellationToken::new()));
        }
        if let Some(watches) = &stores.pr_watches {
            tokio::spawn(watches.clone().start(node.clone()));
        }
        if let Some(runs) = &stores.schedule_runs {
            tokio::spawn(runs.clone().start(node.clone()));
        }
        if let Some(starts) = &stores.thread_starts {
            starts.start(&node);
        }
        if let Some(plans) = stores.linked_plans.clone() {
            tokio::spawn(plans.start(node.clone()));
        }
        if let Some(moves) = stores.thread_moves.clone() {
            tokio::spawn(moves.start(node.clone()));
        }
        if let Some(results) = &stores.thread_results {
            results.start(node.clone());
        }
        if let Some(replies) = &stores.project_replies {
            tokio::spawn(replies.clone().start(node.clone()));
        }
        if let Some(messaging) = &stores.messaging {
            tokio::spawn(messaging.clone().start(node.clone()));
        }
        let mut registry = Registry::serving(&[service], &node, &stores);
        if service == "ProjectService" {
            stand_in(&mut registry, &answers);
        }
        if let (Some(providers), Some(store)) = (providers, &stores.accounts) {
            accounts::register(&mut registry, &node, store, providers);
        }
        if let Some(links) = &stores.peer_channel {
            links.answer_calls(&registry);
        }
        let public = front_when(ready(), registry, stores.settings.clone()).await;
        Front { public, stores, seen, node_down, node }
    }

    /// Have the chat database opened in the data folder `dir`.
    pub async fn open(&self, dir: impl AsRef<Path>) {
        let (chats, dir) = (self.stores.chats.clone().unwrap(), dir.as_ref().to_owned());
        let opened = tokio::task::spawn_blocking(move || chats.open(dir.to_str().unwrap()));
        opened.await.unwrap().unwrap();
    }

    /// Have the store of `comments`, `schedules` or `accounts` opened there.
    pub fn open_files(&self, store: &str, dir: impl AsRef<Path>) {
        let store = match store {
            "comments" => &self.stores.comments,
            "schedules" => &self.stores.schedules,
            "accounts" => &self.stores.accounts,
            _ => panic!("no files of {store}"),
        };
        assert!(store.as_ref().unwrap().open(dir.as_ref().to_str().unwrap()));
    }

    /// Have a store do `op` ([`stores::act`]): `{ result }` or
    /// `{ error: { code, message } }`.
    pub async fn store(&self, op: &str, body: Value) -> Value {
        match stores::act(self, op, body).await {
            Ok(result) => json!({ "result": result }),
            Err(error) => {
                let code = match error.code {
                    ErrorCode::InvalidArgument => "invalid_argument",
                    ErrorCode::Unavailable => "unavailable",
                    ErrorCode::Internal => "internal",
                };
                json!({ "error": { "code": code, "message": error.message } })
            }
        }
    }

    pub async fn rpc(&self, method: &str, body: Value) -> Value {
        let path = format!("/rpc/coc.v1.{method}");
        serde_json::from_str(&post(self.public, &path, body.to_string()).await).unwrap()
    }

    /// The address of a WebSocket on the public port.
    pub fn socket(&self, path: &str) -> String {
        format!("ws://{}{path}", self.public)
    }

    /// A `BatchReads` call with this body; the answer's envelopes as text.
    pub async fn batch(&self, body: Vec<u8>) -> String {
        let path = "/rpc/coc.v1.ServerService/BatchReads";
        send(self.public, path, "application/connect+json", body).await
    }

    /// The public port's URL.
    pub fn url(&self) -> String {
        format!("http://{}", self.public)
    }

    /// While `down`, the stand-in gives nobody an answer.
    pub fn set_node_down(&self, down: bool) {
        self.node_down.store(down, Ordering::Relaxed);
    }

    /// What the stand-in was asked since the last call.
    pub fn node_got(&self) -> Vec<(String, String)> {
        std::mem::take(&mut self.seen.lock().unwrap())
    }
}

async fn post(addr: SocketAddr, path: &str, body: String) -> String {
    send(addr, path, "application/json", body.into()).await
}

async fn send(addr: SocketAddr, path: &str, content_type: &str, body: Vec<u8>) -> String {
    let stream = TcpStream::connect(addr).await.unwrap();
    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.unwrap();
    tokio::spawn(conn);
    let req = Request::post(path)
        .header("host", addr.to_string())
        .header("content-type", content_type)
        .body(Full::new(Bytes::from(body)))
        .unwrap();
    let body = sender.send_request(req).await.unwrap().into_body().collect().await.unwrap();
    String::from_utf8_lossy(&body.to_bytes()).into_owned()
}

/// An `az` of this test process that knows one account, once it is signed in.
#[cfg(unix)]
pub struct AzureCli(tempfile::TempDir);

#[cfg(unix)]
impl AzureCli {
    /// Signed out. It changes this process's `PATH`.
    pub fn on_path() -> Self {
        let tools = tempfile::tempdir().unwrap();
        let (sub, tenant) =
            ("bbbbbbbb-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000001");
        let script = format!(
            r#"#!/bin/sh
token=$(cat "{}/token" 2>/dev/null) || {{ echo "Please run 'az login' to setup account." >&2; exit 1; }}
if [ "$2" = show ]; then
  echo '{{"id":"{sub}","tenantId":"{tenant}","user":{{"name":"active","type":"user"}}}}'
else
  echo '{{"accessToken":"'"$token"'","tokenType":"Bearer","tenant":"{tenant}","subscription":"{sub}","expires_on":4102444800}}'
fi
"#,
            tools.path().display()
        );
        coc_base::programs::write_program(&tools.path().join("az"), script).unwrap();
        let path = std::env::var("PATH").unwrap_or_default();
        std::env::set_var("PATH", format!("{}:{path}", tools.path().display()));
        Self(tools)
    }

    pub fn sign_in(&self, token: &str) {
        std::fs::write(self.0.path().join("token"), token).unwrap();
    }
}
