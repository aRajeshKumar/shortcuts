//! The `codex app-server` processes of this process's own Codex turns, and which
//! one a chat's next turn can use again, on the core's [`WarmScopes`]. A parked
//! process lives `COC_WARM_CLIENT_TTL_MS` (default five minutes) after its last
//! turn, or without a limit when pinned (project orchestrators, at most
//! `COC_PINNED_WARM_MAX`). A turn that failed or was stopped does not park its
//! process. No session is cached: a parked process only keeps its threads loaded.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use coc_native_core::codex::client::{CodexClient, ThreadOptions, CLIENT_CLOSED};
use coc_native_core::codex::CodexAppServerSpawnOptions;
use coc_native_core::warm_scopes::{AcquirePath, ReleaseAction, StatusChange, WarmScopes};
use serde_json::{Map, Value};
use tokio::sync::OnceCell;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::warmth::Warmth;
use crate::wsl_agent::WslAgent;

/// The default idle lifetime of a warm client.
pub const DEFAULT_TTL_MS: f64 = 300_000.0;
/// The default number of pinned warm clients.
pub const DEFAULT_PINNED_MAX: f64 = 8.0;

/// A client, and what runs its process in WSL when that is not on this computer.
#[derive(Clone)]
struct Process {
    client: Arc<CodexClient>,
    wsl: Option<Arc<WslAgent>>,
    thread: Arc<Mutex<Option<Thread>>>,
    /// Its warm key; `None` for a process of one turn alone.
    key: Arc<Mutex<Option<String>>>,
}

/// What a process last opened the chat's thread with.
#[derive(Clone)]
pub struct Thread {
    /// `None` until a new one has its id.
    pub id: Option<String>,
    pub spawn: CodexAppServerSpawnOptions,
    pub options: ThreadOptions,
}

impl Process {
    fn new(client: CodexClient, wsl: Option<Arc<WslAgent>>) -> Self {
        Self { client: Arc::new(client), wsl, thread: Arc::default(), key: Arc::default() }
    }
}

/// A start of one warm key, shared by the turns that wait for it.
type Start = Arc<OnceCell<Result<Process, String>>>;

/// What a chat's process starts with. A turn with another one gets a new process.
#[derive(Clone, Default, PartialEq)]
pub struct Launch {
    pub args: Vec<String>,
    /// The chat's own environment variables.
    pub env: Option<Map<String, Value>>,
    /// Whether Codex's own terminal can join it.
    pub shared: bool,
}

struct Warm {
    scopes: WarmScopes,
    /// By key, with the generation the start belongs to.
    starts: HashMap<String, (u64, Launch, Start)>,
    /// Wakes for the next idle process.
    timer: Option<JoinHandle<()>>,
}

struct Inner {
    warm: Mutex<Warm>,
    evictions: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    began: Instant,
    warmth: Warmth,
}

/// The Codex processes of this process's turns.
#[derive(Clone)]
pub struct CodexClients(Arc<Inner>);

/// A client held for one turn; every one is [released](Self::release).
pub struct Lease {
    clients: CodexClients,
    process: Process,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Stop the client's process and wait for its actor.
async fn close(Process { client, wsl, .. }: Process) -> Result<(), String> {
    client.close();
    let stopped = tokio::task::spawn_blocking(move || client.wait_closed())
        .await
        .map_err(|error| error.to_string())?;
    if let Some(wsl) = wsl {
        wsl.stop().await;
    }
    stopped
}

/// A client whose process has started and answered `initialize`.
async fn connect(
    spawn: CodexAppServerSpawnOptions,
    shared: bool,
    wsl: Option<Arc<WslAgent>>,
) -> Result<Process, String> {
    let client = if shared { CodexClient::shared() } else { CodexClient::new(false) };
    let process = Process::new(client, wsl);
    let started = process.client.connect(spawn).await.unwrap_or_else(|_| Err(CLIENT_CLOSED.into()));
    match started {
        Ok(()) => Ok(process),
        Err(reason) => {
            if let Err(error) = close(process).await {
                eprintln!("[coc-server] could not end Codex client: {error}");
            }
            Err(reason)
        }
    }
}

impl CodexClients {
    pub fn new(ttl_ms: f64, max_pinned: f64, warmth: Warmth) -> Self {
        Self(Arc::new(Inner {
            warm: Mutex::new(Warm {
                scopes: WarmScopes::new(ttl_ms, max_pinned),
                starts: HashMap::new(),
                timer: None,
            }),
            began: Instant::now(),
            evictions: Mutex::new(HashMap::new()),
            warmth,
        }))
    }

    /// Under the lock, so that changes are told in their order.
    fn tell(&self, changes: Vec<StatusChange>) {
        self.0.warmth.tell("codex", changes);
    }

    fn now(&self) -> f64 {
        self.0.began.elapsed().as_secs_f64() * 1000.0
    }

    /// A client for one turn: the parked one of `key` (a chat's id), a new
    /// one kept for it, or, without a key or with warming off, one of the
    /// turn alone whose process stops whenever no turn runs. A parked one that
    /// started with another `launch` is replaced. `wsl` is what `spawn` runs in.
    pub async fn acquire(
        &self,
        key: Option<&str>,
        pin: bool,
        spawn: &CodexAppServerSpawnOptions,
        launch: &Launch,
        wsl: Option<Arc<WslAgent>>,
    ) -> Result<Lease, String> {
        let key = key.filter(|key| !key.is_empty());
        let Some(key) = key.filter(|_| lock(&self.0.warm).scopes.warming_enabled()) else {
            let process = Process::new(CodexClient::new(true), wsl);
            return Ok(Lease { clients: self.clone(), process });
        };
        let other = lock(&self.0.warm).starts.get(key).is_some_and(|(_, own, _)| own != launch);
        if other {
            self.evict(key).await;
        }
        let (generation, path, start) = {
            let mut warm = lock(&self.0.warm);
            let (generation, path, changes) = warm.scopes.acquire(key, pin, self.now());
            self.tell(changes);
            let entry = warm.starts.entry(key.to_owned()).or_default();
            if entry.0 != generation {
                *entry = (generation, launch.clone(), Start::default());
            }
            let start = Arc::clone(&entry.2);
            self.schedule(&mut warm);
            (generation, path, start)
        };
        let connecting = || connect(spawn.clone(), launch.shared, wsl);
        let started = start.get_or_init(connecting).await.clone();
        let mut warm = lock(&self.0.warm);
        match started {
            Ok(process) => {
                if path == AcquirePath::Cold {
                    warm.scopes.cold_started(key, generation);
                    *lock(&process.key) = Some(key.to_owned());
                }
                Ok(Lease { clients: self.clone(), process })
            }
            Err(message) => {
                if path == AcquirePath::Cold {
                    self.tell(warm.scopes.cold_failed(key, generation));
                } else {
                    self.tell(warm.scopes.attach_failed(key, generation));
                }
                if !warm.scopes.has(key) {
                    warm.starts.remove(key);
                }
                Err(message)
            }
        }
    }

    /// The process `key` has, if Codex's own terminal can join it.
    pub fn join(&self, key: &str) -> Option<Lease> {
        let mut warm = lock(&self.0.warm);
        let process = warm.starts.get(key)?.2.get()?.clone().ok()?;
        if !warm.scopes.is_warm(key) || process.client.shared_at().is_none() {
            return None;
        }
        let (_, _, changes) = warm.scopes.acquire(key, false, self.now());
        self.tell(changes);
        self.schedule(&mut warm);
        Some(Lease { clients: self.clone(), process })
    }

    /// The process of `from` is `to`'s from now on, where it works on the thread
    /// `session`. `to` has none yet.
    pub fn rename(&self, from: &str, to: &str, session: &str) -> Result<(), String> {
        let mut warm = lock(&self.0.warm);
        let (renamed, changes) = warm.scopes.rename(from, to);
        self.tell(changes);
        let start = renamed.then(|| warm.starts.remove(from)).flatten();
        let start = start.ok_or("The chat's Codex process can't be moved to the new chat.")?;
        if let Some(Ok(process)) = start.2.get() {
            *lock(&process.key) = Some(to.to_owned());
            if let Some(thread) = &mut *lock(&process.thread) {
                thread.id = Some(session.to_owned());
            }
        }
        warm.starts.insert(to.to_owned(), start);
        Ok(())
    }

    /// Whether `key` has a process, parked or in a turn (tests).
    #[cfg(test)]
    pub fn is_warm(&self, key: &str) -> bool {
        lock(&self.0.warm).scopes.is_warm(key)
    }

    /// Stop a chat's parked process, if it has one.
    pub async fn evict(&self, key: &str) {
        if let Err(error) = self.evict_inner(key, false).await {
            eprintln!("[coc-server] could not end Codex client: {error}");
        }
    }

    pub async fn evict_idle(&self, key: &str) -> Result<(), String> {
        self.evict_inner(key, true).await
    }

    async fn evict_inner(&self, key: &str, idle_only: bool) -> Result<(), String> {
        let gate = {
            let mut gates = lock(&self.0.evictions);
            gates.retain(|_, gate| Arc::strong_count(gate) > 1);
            Arc::clone(gates.entry(key.to_owned()).or_default())
        };
        let _held = gate.lock().await;
        let start = {
            let mut warm = lock(&self.0.warm);
            if idle_only && warm.scopes.is_active(key) {
                return Err("A chat in this sandbox is still running".into());
            }
            let (generation, changes) = warm.scopes.evict(key);
            self.tell(changes);
            let start = generation.and_then(|_| warm.starts.remove(key));
            self.schedule(&mut warm);
            start
        };
        let Some((_, _, start)) = start else { return Ok(()) };
        // One that still starts is stopped once it has.
        let started = start
            .get_or_init(|| async {
                Err("The chat's Codex process was stopped while it started".to_owned())
            })
            .await;
        if let Ok(process) = started {
            close(process.clone()).await?;
        }
        Ok(())
    }

    /// Stop every warm process. One in a turn ends that turn.
    pub async fn stop(&self) {
        let keys: Vec<String> = lock(&self.0.warm).starts.keys().cloned().collect();
        let mut stops = tokio::task::JoinSet::new();
        for key in keys {
            let clients = self.clone();
            stops.spawn(async move { clients.evict(&key).await });
        }
        stops.join_all().await;
    }

    /// Wake when the next parked process has been idle for long enough.
    fn schedule(&self, warm: &mut Warm) {
        if let Some(timer) = warm.timer.take() {
            timer.abort();
        }
        let Some(at) = warm.scopes.next_deadline() else { return };
        let clients = self.clone();
        warm.timer = Some(tokio::spawn(async move {
            let wait = Duration::from_secs_f64((at - clients.now()).max(0.0) / 1000.0);
            tokio::time::sleep(wait).await;
            let due = {
                let mut warm = lock(&clients.0.warm);
                // The deadline is this timer's own, whatever the clock's fractions say.
                let due = warm.scopes.take_due(clients.now().max(at));
                warm.timer = None;
                clients.schedule(&mut warm);
                due
            };
            for key in due {
                let clients = clients.clone();
                tokio::spawn(async move {
                    if let Err(error) = clients.evict_idle(&key).await {
                        eprintln!("[coc-server] could not end idle Codex client: {error}");
                    }
                });
            }
        }));
    }
}

impl Lease {
    /// The client, to run a turn on.
    pub fn client(&self) -> Arc<CodexClient> {
        Arc::clone(&self.process.client)
    }

    /// What the chat's thread was last opened with.
    pub fn thread(&self) -> Option<Thread> {
        lock(&self.process.thread).clone()
    }

    pub fn set_thread(&self, thread: Thread) {
        *lock(&self.process.thread) = Some(thread);
    }

    /// The turn is over. `keep` parks a warm process for the chat's next
    /// turn: say it only after a turn that ended well and was not stopped.
    pub async fn release(self, keep: bool) {
        if lock(&self.process.key).is_none() {
            if let Err(error) = close(self.process).await {
                eprintln!("[coc-server] could not end Codex client: {error}");
            }
            return;
        }
        let (key, action) = {
            let mut warm = lock(&self.clients.0.warm);
            // It may have been renamed since.
            let key = lock(&self.process.key).clone().unwrap_or_default();
            let (action, changes) = warm.scopes.release(&key, keep, self.clients.now());
            self.clients.tell(changes);
            self.clients.schedule(&mut warm);
            (key, action)
        };
        drop(self.process);
        if action == ReleaseAction::Evict {
            self.clients.evict(&key).await;
        }
    }
}
