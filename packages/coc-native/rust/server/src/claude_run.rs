//! Whole Claude chat turns. A run starts the Claude Code CLI (or goes on with the
//! live session of a pinned chat), sends the prompt and follows the CLI's frames to
//! the end of the turn. What a frame means is core's `claude::turn`; [`turn`] runs
//! its actions and the turn's timers. A pinned chat's CLI stays open between turns
//! in [`Runs`]: a turn goes on with the idle session when its fingerprint and
//! session match, and idle sessions are closed to make room.
//!
//! [`provider`] runs it as a [`crate::chat_turns::Provider`], prepared by
//! [`prepare`], and answers what the CLI asks: permissions behind the
//! dangerous-command guard, and storing the tool inventory. The reply goes into
//! the chat's live turn ([`crate::turn_writes`]) as it comes; a stopped turn fails
//! its open tool calls and always ends as aborted, also when a frame already
//! waiting could have ended it as a success.
//!
//! A turn that failed has failed; the one repeat is a live CLI found dead before it
//! answered, which runs again on a new CLI.

mod compact;
mod prepare;
mod provider;
mod question;
mod terminal;
mod turn;

pub(crate) use prepare::proxy_env;
pub use provider::ClaudeProvider;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use coc_native_core::claude::ClaudeSpawnOptions;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::agents_at_work::at_work;
use crate::chat_database::ChatDatabase;
use crate::claude_turns::{invalid, lock, Query};
use crate::internal::ChannelError;
use crate::provider_accounts::ProviderAccounts;
use crate::turn_writes::Reply;
use crate::wsl_agent::WslAgent;
use turn::{Command, Done};

/// A turn's fields (see the module docs).
pub(crate) struct Request {
    launch: ClaudeSpawnOptions,
    /// What `launch` runs in, when that is a WSL distribution.
    wsl: Option<Arc<WslAgent>>,
    initialize: Option<String>,
    bidirectional: bool,
    content: Value,
    session_id: String,
    permissions: bool,
    inventory: bool,
    usage: bool,
    text_only: bool,
    idle_timeout_ms: f64,
    drain_cap: Duration,
    context_usage_timeout: Duration,
    live: Option<LiveRequest>,
    /// The chat's reply, when it is written here.
    reply: Option<Reply>,
    /// What a new CLI's account is checked against before it gets the prompt.
    accounts: Option<ProviderAccounts>,
}

struct LiveRequest {
    key: String,
    fingerprint: String,
    resume: Option<String>,
    max: usize,
}

/// The answer to a question, or its handler's error.
type Answer = Result<Value, String>;

/// Why a question to the rest of the server has no answer.
enum AskError {
    /// The handler failed with this message.
    Failed(String),
    /// Nobody waits for the answer any more.
    Over,
}

/// The way out of a run: its lines, and the questions waiting for an answer.
struct Out {
    lines: mpsc::UnboundedSender<Value>,
    /// `None` once the run is over.
    asks: Mutex<Option<HashMap<u64, oneshot::Sender<Answer>>>>,
    next_ask: Mutex<u64>,
}

impl Out {
    fn emit(&self, line: Value) {
        let _ = self.lines.send(line);
    }

    fn log(&self, level: &str, message: &str, fields: Value) {
        self.emit(json!({ "kind": "log", "level": level, "message": message, "fields": fields }));
    }

    /// Ask the rest of the server; the answer comes on the receiver, which closes when
    /// the question is dropped.
    fn ask(&self, kind: &str, payload: &Value) -> (u64, oneshot::Receiver<Answer>) {
        let (tx, rx) = oneshot::channel();
        let id = {
            let mut next = lock(&self.next_ask);
            *next += 1;
            *next
        };
        if let Some(asks) = lock(&self.asks).as_mut() {
            asks.insert(id, tx);
            self.emit(
                json!({ "kind": "ask", "id": id, "type": kind, "payload": payload.to_string() }),
            );
        }
        (id, rx)
    }

    fn answer(&self, id: u64, answer: Answer) {
        if let Some(waiting) = lock(&self.asks).as_mut().and_then(|asks| asks.remove(&id)) {
            let _ = waiting.send(answer);
        }
    }

    /// The CLI took its question back.
    fn cancel_ask(&self, id: u64) {
        if lock(&self.asks).as_mut().and_then(|asks| asks.remove(&id)).is_some() {
            self.emit(json!({ "kind": "cancelAsk", "id": id }));
        }
    }
}

/// The end of a stopped turn's processes, while it is awaited.
type Ending = Arc<Mutex<Option<JoinHandle<()>>>>;

/// What reaches a running turn.
#[derive(Clone)]
struct Handle {
    out: Arc<Out>,
    commands: mpsc::UnboundedSender<Command>,
    stop: Arc<watch::Sender<bool>>,
    /// Ends the processes of a stopped turn; there once its `done` line is.
    ending: Ending,
}

/// A CLI process a turn runs on.
struct Session {
    query: Arc<Query>,
    lines: mpsc::UnboundedReceiver<Value>,
    /// Close it after the running turn.
    retire: Arc<AtomicBool>,
    /// It answered an earlier turn.
    reused: bool,
}

/// A pinned chat's open session.
struct Live {
    fingerprint: String,
    session_id: String,
    query: Arc<Query>,
    retire: Arc<AtomicBool>,
    /// The unread lines; `None` while a turn runs on it.
    lines: Option<mpsc::UnboundedReceiver<Value>>,
    used: u64,
}

#[derive(Default)]
struct LiveSessions {
    by_key: HashMap<String, Live>,
    uses: u64,
}

/// The turns running here, and the live sessions of pinned chats.
#[derive(Clone, Default)]
pub struct Runs {
    runs: Arc<Mutex<HashMap<String, Handle>>>,
    live: Arc<Mutex<LiveSessions>>,
    /// The chat database, when this process owns it: `writesTurn` runs are
    /// written there.
    chats: Option<ChatDatabase>,
}

impl Runs {
    pub(crate) fn writing_to(chats: Option<ChatDatabase>) -> Self {
        Self { chats, ..Self::default() }
    }

    /// How many turns are running (tests).
    pub fn run_count(&self) -> usize {
        lock(&self.runs).len()
    }

    /// How many live sessions are open (tests).
    pub fn live_count(&self) -> usize {
        lock(&self.live).by_key.len()
    }

    /// Start the turn `request` as run `id`; its lines end with `done`, which
    /// does not wait for the processes of a stopped turn ([`Handle::ending`]).
    fn start(
        &self,
        id: String,
        request: Request,
    ) -> Result<(Handle, mpsc::UnboundedReceiver<Value>), ChannelError> {
        let (lines, run_lines) = mpsc::unbounded_channel();
        let (commands, inbox) = mpsc::unbounded_channel();
        let handle = Handle {
            out: Arc::new(Out {
                lines,
                asks: Mutex::new(Some(HashMap::new())),
                next_ask: Mutex::default(),
            }),
            commands,
            stop: Arc::new(watch::channel(false).0),
            ending: Ending::default(),
        };
        {
            let mut runs = lock(&self.runs);
            if runs.contains_key(&id) {
                return Err(invalid(format!("run `{id}` is already running")));
            }
            runs.insert(id.clone(), handle.clone());
        }
        // Said first: from here on the other operations find the run.
        handle.out.emit(json!({ "kind": "started" }));
        let runs = self.clone();
        let started = handle.clone();
        tokio::spawn(async move {
            let done = runs.drive(&request, &handle, inbox).await;
            lock(&runs.runs).remove(&id);
            lock(&handle.out.asks).take();
            handle.out.emit(done.line());
        });
        Ok((started, run_lines))
    }

    /// Run the turn, on its chat's live session when it has a fitting one.
    async fn drive(
        &self,
        request: &Request,
        handle: &Handle,
        mut inbox: mpsc::UnboundedReceiver<Command>,
    ) -> Done {
        loop {
            let mut closed = Vec::new();
            let (session, key) = match self.session(request, &mut closed) {
                Ok(opened) => opened,
                Err(message) => return Done::thrown(message, request.session_id.clone(), closed),
            };
            let query = Arc::clone(&session.query);
            // Stopping it on Windows ends all it ever started.
            let at_work = at_work(query.pid(), cfg!(unix)).await;
            let (mut done, lines) =
                turn::run(request, session, key.is_some(), handle, &mut inbox).await;
            drop(at_work);
            if let Some(key) = key {
                done.live = self.settle(key, &query, lines, &done.session_id);
            }
            done.closed = closed;
            // The reused CLI had exited; nothing reached the user yet.
            if !done.lost {
                return done;
            }
        }
    }

    /// The session for a turn, and the key it may stay open under.
    fn session<'a>(
        &self,
        request: &'a Request,
        closed: &mut Vec<String>,
    ) -> Result<(Session, Option<&'a str>), String> {
        let open = || {
            let (initialize, wsl) = (request.initialize.as_deref(), request.wsl.clone());
            Query::start(&request.launch, initialize, request.bidirectional, wsl)
        };
        let cold = |(query, lines)| Session { query, lines, retire: Arc::default(), reused: false };
        let Some(live) = &request.live else { return Ok((cold(open()?), None)) };
        let mut sessions = lock(&self.live);
        if let Some(existing) = sessions.by_key.get_mut(&live.key) {
            // A turn is already running on it: this one runs beside it.
            let Some(lines) = existing.lines.take() else { return Ok((cold(open()?), None)) };
            if existing.fingerprint == live.fingerprint
                && live.resume.as_ref() == Some(&existing.session_id)
                && !existing.query.is_closed()
            {
                let session = Session {
                    query: Arc::clone(&existing.query),
                    lines,
                    retire: Arc::clone(&existing.retire),
                    reused: true,
                };
                return Ok((session, Some(&live.key)));
            }
            existing.query.kill();
            sessions.by_key.remove(&live.key);
        }
        let session = cold(open()?);
        sessions.by_key.insert(
            live.key.clone(),
            Live {
                fingerprint: live.fingerprint.clone(),
                session_id: request.session_id.clone(),
                query: Arc::clone(&session.query),
                retire: Arc::clone(&session.retire),
                lines: None,
                used: 0,
            },
        );
        // Make room: the least recently used idle ones go.
        while sessions.by_key.len() > live.max {
            let idle = sessions.by_key.iter().filter(|(_, session)| session.lines.is_some());
            let Some(key) =
                idle.min_by_key(|(_, session)| session.used).map(|(key, _)| key.clone())
            else {
                break;
            };
            if let Some(victim) = sessions.by_key.remove(&key) {
                victim.query.kill();
            }
            closed.push(key);
        }
        Ok((session, Some(&live.key)))
    }

    /// After a turn on `key`'s session: keep it open with its unread `lines`,
    /// or close it (`None`, or retired meanwhile). Whether it stayed open.
    fn settle(
        &self,
        key: &str,
        query: &Query,
        lines: Option<mpsc::UnboundedReceiver<Value>>,
        session_id: &str,
    ) -> bool {
        let mut sessions = lock(&self.live);
        sessions.uses += 1;
        let used = sessions.uses;
        let Some(session) = sessions.by_key.get_mut(key) else { return false };
        match lines {
            Some(lines) if !session.retire.load(Ordering::Relaxed) => {
                session.lines = Some(lines);
                session.used = used;
                session_id.clone_into(&mut session.session_id);
                true
            }
            _ => {
                sessions.by_key.remove(key);
                query.kill();
                false
            }
        }
    }

    /// Let no CLI that runs take another turn: its account is not the one that chats
    /// use any more.
    pub(crate) fn renew(&self) {
        self.close_live(None, None);
    }

    fn close_live(&self, key: Option<&str>, session_id: Option<&str>) -> Vec<String> {
        let mut sessions = lock(&self.live);
        let matching: Vec<String> = sessions
            .by_key
            .iter()
            .filter(|(k, _)| key.is_none_or(|key| key == *k))
            .filter(|(_, session)| session_id.is_none_or(|id| id == session.session_id))
            .map(|(key, _)| key.clone())
            .collect();
        matching
            .into_iter()
            .filter(|key| {
                let session = &sessions.by_key[key];
                session.retire.store(true, Ordering::Relaxed);
                let idle = session.lines.is_some();
                if idle {
                    session.query.kill();
                    sessions.by_key.remove(key);
                }
                idle
            })
            .collect()
    }

    /// Remove only parked sessions; an active one must finish its turn.
    async fn close_idle(&self, keys: &[&str]) -> Result<(), String> {
        let queries = {
            let mut sessions = lock(&self.live);
            if keys
                .iter()
                .any(|key| sessions.by_key.get(*key).is_some_and(|session| session.lines.is_none()))
            {
                return Err("A chat in this sandbox is still running".into());
            }
            keys.iter()
                .filter_map(|key| sessions.by_key.remove(*key))
                .map(|session| session.query)
                .collect::<Vec<_>>()
        };
        for query in queries {
            query.kill();
            query.wait_process().await?;
        }
        Ok(())
    }

    /// End the turns that run in WSL, which this process's end doesn't reach.
    async fn stop_in_wsl(&self) {
        let running: Vec<_> =
            lock(&self.live).by_key.values().map(|session| Arc::clone(&session.query)).collect();
        for query in running {
            query.stop_in_wsl().await;
        }
    }
}
