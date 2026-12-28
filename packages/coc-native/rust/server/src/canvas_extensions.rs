//! The canvas extensions of the chats: Copilot extensions, each a process of its
//! own that joined CoC as if it were the Copilot CLI
//! (`coc_native_core::canvas_extensions::host`). Needs the chat database.
//!
//! - [`registry`]: which of them run, for which chat, and until when.
//! - [`canvases`]: the canvases a chat has open, their saved records, and
//!   publishing the ones an agent makes.
//! - [`tools`]: the agents' canvas tools, and the tools and commands that
//!   extensions bring. `agent_tools.rs` runs them.
//!
//! What an extension says to its chat (`session.send`) goes through
//! [`crate::chat_delivery`].

mod canvases;
mod registry;
mod running;
mod tools;

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::Duration;

use coc_native_core::canvas_extensions::{Failure, Owner};
use coc_native_core::ralph::json::Js;
use coc_native_core::transcripts::json::Json;
use serde::Deserialize;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::chat_database::ChatDatabase;
use crate::chat_delivery::ChatDelivery;
use crate::rpc::{self, Upstream};
pub use registry::Runtime;
use registry::{Instance, State};
pub use tools::TOOLS;

/// How long the extensions get to end when this process stops: longer than a
/// host waits before it kills one.
const STOP_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a turn or command waits for extensions to start.
const SESSION_WAIT: Duration = Duration::from_secs(15);

/// Why something failed. `data` is the `{code, message}` an extension or a
/// tool gave for it.
#[derive(Clone, Debug, PartialEq)]
pub struct Fail {
    message: String,
    data: Option<Js>,
}

type Done<T> = Result<T, Fail>;

impl std::fmt::Display for Fail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl Fail {
    fn cancelled() -> Self {
        "This operation was aborted".into()
    }

    fn coded(code: &str, message: String) -> Self {
        let data = Js::obj(vec![("code", Js::str(code)), ("message", Js::str(&message))]);
        Self { message, data: Some(data) }
    }

    /// The message a person reads.
    pub(crate) fn shown(&self) -> String {
        self.data.as_ref().and_then(|data| text(data, "message")).unwrap_or(self.message.clone())
    }
}

impl From<&str> for Fail {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl From<String> for Fail {
    fn from(message: String) -> Self {
        Self { message, data: None }
    }
}

impl From<Failure> for Fail {
    fn from(failure: Failure) -> Self {
        use coc_native_core::canvas_extensions::generated::JSON_SYNTAX_CODE;
        use coc_native_core::canvas_extensions::publication::REVISION_CONFLICT_CODE;
        match failure.code.as_deref() {
            Some(REVISION_CONFLICT_CODE) => Self::coded(
                "revision-conflict",
                "Read the canvas and retry with its current revision".to_owned(),
            ),
            // The message is the text that could not be read.
            Some(JSON_SYNTAX_CODE) => "A saved canvas is not valid JSON".into(),
            _ => failure.message.into(),
        }
    }
}

/// `{success: false, error: {code, message}}`, what a tool shows its agent.
fn failure(error: &Fail) -> Js {
    let code = error.data.as_ref().and_then(|data| text(data, "code"));
    let error = Js::obj(vec![
        ("code", Js::Str(code.unwrap_or_else(|| "canvas-extension-error".to_owned()))),
        ("message", Js::Str(error.shown())),
    ]);
    Js::obj(vec![("success", Js::Bool(false)), ("error", error)])
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn parsed(json: &str) -> Js {
    Js::parse(json).unwrap_or(Js::Undef)
}

fn text(value: &Js, key: &str) -> Option<String> {
    match value.prop(key) {
        Js::Str(text) => Some(text),
        _ => None,
    }
}

fn list(value: Js) -> Vec<Js> {
    running::list(value)
}

fn to_js(value: &Json) -> Js {
    crate::kusto::to_js(value)
}

/// Without the fields that are not set.
fn to_json(value: &Js) -> Json {
    let text = value.stringify().unwrap_or_else(|| "null".to_owned());
    coc_native_core::canvas::js::parse(&text).unwrap_or(Json::Null)
}

/// What a saved record opens.
fn instance_of(saved: &Js) -> Instance {
    Instance {
        canvas_id: saved.prop("canvasId").js_string(),
        instance_id: saved.prop("instanceId").js_string(),
        input: saved.get("input").cloned(),
    }
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Done<T> {
    tokio::task::spawn_blocking(work).await.map_err(|error| error.to_string().into())
}

struct Inner {
    chats: ChatDatabase,
    /// Gives the chats their messages.
    delivery: ChatDelivery,
    node: OnceLock<Upstream>,
    idle: Duration,
    state: Mutex<State>,
    /// Held while a chat's canvases are opened or changed.
    queues: Mutex<HashMap<Owner, Weak<tokio::sync::Mutex<()>>>>,
    /// Held while a deleted chat's files go.
    deleting: tokio::sync::Mutex<()>,
    /// The cleanups under way after deleted chats, by workspace. A sweep that
    /// may reach any workspace counts under the empty name.
    cleanups: Mutex<HashMap<String, usize>>,
    cleaned: tokio::sync::Notify,
}

/// A cleanup of a deleted chat's canvases, from its start to its end.
pub struct Cleanup {
    extensions: CanvasExtensions,
    workspace: String,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let mut cleanups = lock(&self.extensions.0.cleanups);
        if let Some(count) = cleanups.get_mut(&self.workspace) {
            *count -= 1;
            if *count == 0 {
                cleanups.remove(&self.workspace);
            }
        }
        drop(cleanups);
        self.extensions.0.cleaned.notify_waiters();
    }
}

/// Keeps canvases closed while all data is wiped.
pub struct WipeHold(CanvasExtensions);

impl Drop for WipeHold {
    fn drop(&mut self) {
        self.0.wiped();
    }
}

/// The canvas extensions this process runs.
#[derive(Clone)]
pub struct CanvasExtensions(Arc<Inner>);

impl CanvasExtensions {
    pub fn new(chats: ChatDatabase, delivery: ChatDelivery) -> Self {
        Self(Arc::new(Inner {
            chats,
            delivery,
            node: OnceLock::new(),
            idle: registry::idle_time(),
            state: Mutex::default(),
            queues: Mutex::default(),
            deleting: tokio::sync::Mutex::default(),
            cleanups: Mutex::default(),
            cleaned: tokio::sync::Notify::new(),
        }))
    }

    /// Counts a cleanup in `workspace` (empty: in any) until the answer is dropped.
    pub fn cleaning(&self, workspace: &str) -> Cleanup {
        *lock(&self.0.cleanups).entry(workspace.to_owned()).or_default() += 1;
        Cleanup { extensions: self.clone(), workspace: workspace.to_owned() }
    }

    /// Waits until no cleanup that may write in `workspace` runs.
    pub async fn cleaned(&self, workspace: &str) {
        loop {
            let done = self.0.cleaned.notified();
            tokio::pin!(done);
            done.as_mut().enable();
            let running = {
                let cleanups = lock(&self.0.cleanups);
                cleanups.contains_key(workspace) || cleanups.contains_key("")
            };
            if !running {
                return;
            }
            done.await;
        }
    }

    /// Closes every canvas and deletes what the extensions kept, for a wipe of
    /// all data. None opens until the answer is dropped.
    pub async fn hold_for_wipe(&self) -> Result<WipeHold, String> {
        self.prepare_wipe().await.map_err(|error| error.shown())?;
        Ok(WipeHold(self.clone()))
    }

    /// The part of the server that answers what the extensions ask.
    pub fn connect(&self, node: &Upstream) {
        let _ = self.0.node.set(node.clone());
    }

    fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.0.state)
    }

    fn node(&self) -> Done<&Upstream> {
        self.0.node.get().ok_or_else(|| "the CoC server is still starting".into())
    }

    fn data_dir(&self) -> Done<String> {
        let data_dir = self.0.chats.data_dir().ok_or("the chat database is not open yet")?;
        Ok(data_dir.to_string_lossy().into_owned())
    }

    fn queue(&self, owner: &Owner) -> Arc<tokio::sync::Mutex<()>> {
        let mut queues = lock(&self.0.queues);
        queues.retain(|_, queue| queue.strong_count() > 0);
        let known = queues.get(owner).and_then(Weak::upgrade);
        known.unwrap_or_else(|| {
            let queue = Arc::default();
            queues.insert(owner.clone(), Arc::downgrade(&queue));
            queue
        })
    }

    /// Asks the rest of the server on a stream that answers with one line; dropping it
    /// gives the question up there too.
    async fn ask(&self, stream: &str, body: &Value) -> Done<String> {
        let failed = |error| Fail::from(format!("the CoC server did not answer: {error}"));
        let mut lines = rpc::stream_and_wait(self.node()?, stream, body).await.map_err(failed)?;
        let line = lines.next_js().await.map_err(failed)?;
        match text(&line, "error") {
            Some(error) => Err(error.into()),
            None => Ok(line.prop("result").js_string()),
        }
    }

    /// Runs `work` to its end; dropping the answer only cancels its signal, so
    /// it is never left half done.
    async fn detached<T, F>(&self, work: impl FnOnce(Self, CancellationToken) -> F) -> Done<T>
    where
        T: Send + 'static,
        F: Future<Output = Done<T>> + Send + 'static,
    {
        let signal = CancellationToken::new();
        let _dropped = signal.clone().drop_guard();
        let work = tokio::spawn(work(self.clone(), signal));
        work.await.unwrap_or_else(|error| Err(error.to_string().into()))
    }

    /// Whether chats can have canvases now.
    pub(crate) fn enabled(&self) -> bool {
        self.check_enabled().is_ok()
    }

    /// Opens a canvas for its page: the saved `canvas`, its extension started
    /// anew with `reload`, or without one the first of the extension `key`.
    /// Dropping the answer gives it up.
    pub(crate) async fn open_page(
        &self,
        owner: Owner,
        canvas: Option<String>,
        key: String,
        reload: bool,
    ) -> Result<Js, Fail> {
        let opened = self.detached(move |this, signal| async move {
            match canvas {
                Some(canvas) => this.reopen(&owner, &canvas, reload, &signal).await,
                None => this.open_by_key(&owner, &key).await,
            }
        });
        opened.await
    }

    /// Ends every extension.
    pub async fn stop(&self) {
        self.close();
        if tokio::time::timeout(STOP_TIMEOUT, self.stop_everything()).await.is_err() {
            eprintln!("[coc-server] some canvas extensions did not end in time");
        }
    }
}

/// The chat an operation is for.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Chat {
    workspace_id: String,
    process_id: String,
}

impl From<Chat> for Owner {
    fn from(chat: Chat) -> Self {
        Self { workspace_id: chat.workspace_id, process_id: chat.process_id }
    }
}
