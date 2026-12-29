//! The server-to-server event channel: its database, its links to the peers this
//! server dials (`coc_native_core::peer_channel`) and `PeerService`, which other
//! CoC servers call.
//!
//! Events run once per sender in order, a failure stops the rest of a `Deliver`,
//! and a request to a peer this server can't dial goes down the stream that peer
//! holds open here.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::Duration;

use coc_api::v1::{
    peer_service_stream_response::Item as StreamItem, PeerEvent, PeerEventResult,
    PeerServiceAckRequest, PeerServiceAckResponse, PeerServiceAnswerRequest,
    PeerServiceAnswerResponse, PeerServiceDeliverRequest, PeerServiceDeliverResponse,
    PeerServiceFetchRequest, PeerServiceFetchResponse, PeerServicePutRequest,
    PeerServicePutResponse, PeerServiceStreamRequest, PeerServiceStreamResponse,
};
use coc_native_core::peer_channel::{
    DeadEvent, HandleFuture, Inbound, LinkStatus, Options, Peer, PeerChannel,
};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Notify};

use crate::peer_rpc;
use crate::rpc::{self, RpcError, Upstream};
use crate::services::sandbox_thread_asks::{ThreadStarts, THREAD_START};
use crate::services::thread_moves::{ThreadMoves, THREAD_MOVE, THREAD_MOVE_PARCEL};
use crate::services::{encode, Answer, Code, ConnectError, Registry};
use crate::streams::{self, Item};

/// The channel's file in the data folder.
const DATABASE: &str = "peer-channel.db";
/// How often a stream with nothing to send beats.
const HEARTBEAT: Duration = Duration::from_secs(15);
const STREAM_BATCH: u32 = 100;
/// A handler that never answers is treated as failed after this long.
const HANDLER_TIMEOUT: Duration = Duration::from_secs(600);

/// Open streams of one peer: how many, how many take requests, and the
/// requests waiting to go out on them.
#[derive(Default)]
struct Streams {
    open: u32,
    answering: u32,
    requests: VecDeque<PeerEvent>,
}

/// A request sent down a stream, until its answer comes.
struct Waiting {
    peer: String,
    reply: oneshot::Sender<PeerEventResult>,
}

#[derive(Default)]
struct Inner {
    channel: OnceLock<Arc<PeerChannel>>,
    node: OnceLock<Upstream>,
    /// Where the handlers are asked from: the main runtime, not the channel's own
    /// thread.
    runtime: OnceLock<tokio::runtime::Handle>,
    /// Events being handled for `Deliver` (`sender\0id`).
    dialed_in: Mutex<HashSet<String>>,
    streams: Mutex<HashMap<String, Streams>>,
    connections_changed: Arc<Notify>,
    wakes: Mutex<HashMap<String, Arc<Notify>>>,
    answers: Mutex<HashMap<String, Waiting>>,
    heartbeat: OnceLock<Duration>,
    /// The methods this front answers, for `rpc.call` (`peer_rpc`).
    calls: OnceLock<Registry>,
    /// Starts the threads other servers ask for, when that is done here.
    starts: OnceLock<ThreadStarts>,
    /// This server's end of the moves of threads.
    moves: OnceLock<ThreadMoves>,
}

/// This process's end of the event channel.
#[derive(Clone, Default)]
pub struct PeerLinks {
    inner: Arc<Inner>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn refused(code: Code, message: impl Into<String>) -> ConnectError {
    ConnectError::new(code, message)
}

fn require(value: &str, field: &str) -> Result<String, ConnectError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(refused(Code::InvalidArgument, format!("{field} is required")));
    }
    Ok(value.to_owned())
}

fn dialed_key(sender: &str, id: &str) -> String {
    format!("{sender}\0{id}")
}

/// The error a handler gave, without the channel's framing.
fn node_error(error: RpcError) -> String {
    if let RpcError::Status(_, body) = &error {
        let body: Value = serde_json::from_str(body).unwrap_or_default();
        if let Some(message) = body["error"]["message"].as_str() {
            return message.to_owned();
        }
    }
    format!("the handler did not run: {error}")
}

/// Runs an `rpc.call` here, once `peer_rpc` has checked it.
fn serve_call(inner: &Inner, sender: &str, dialed_in: bool, payload: String) -> HandleFuture {
    let call = match peer_rpc::check(sender, dialed_in, &payload) {
        Ok(call) => call,
        Err(why) => return Box::pin(async move { Err(why) }),
    };
    let runtime = inner.runtime.get().cloned();
    let local = inner.calls.get().cloned();
    Box::pin(async move {
        let Some(runtime) = runtime else {
            return Err("this server is still starting".into());
        };
        let ran = runtime.spawn(async move { peer_rpc::run(call, local.as_ref()).await });
        match ran.await {
            Ok(answer) => answer.map(Some),
            Err(_) => Err("the call went away".into()),
        }
    })
}

/// Runs received events: `peer-event` answers `{result}` (the JSON text, or null)
/// or `{failed}` with the handler's error.
struct ToNode(Weak<Inner>);

impl Inbound for ToNode {
    fn handle(&self, sender: &str, event: PeerEvent) -> HandleFuture {
        let Some(inner) = self.0.upgrade() else {
            return Box::pin(async { Err("the event channel is closed".into()) });
        };
        let dialed_in = lock(&inner.dialed_in).contains(&dialed_key(sender, &event.id));
        if event.r#type == peer_rpc::EVENT {
            return serve_call(&inner, sender, dialed_in, event.payload_json);
        }
        let starts = inner.starts.get().filter(|_| event.r#type == THREAD_START).cloned();
        if let (Some(starts), Some(runtime)) = (starts, inner.runtime.get().cloned()) {
            let from = sender.to_owned();
            return Box::pin(async move {
                let started =
                    runtime.spawn(async move { starts.receive(&from, &event.payload_json).await });
                started.await.unwrap_or_else(|_| Err("the thread start went away".into()))
            });
        }
        let kind = event.r#type.as_str();
        let moves = inner.moves.get().filter(|_| [THREAD_MOVE, THREAD_MOVE_PARCEL].contains(&kind));
        if let (Some(moves), Some(runtime)) = (moves.cloned(), inner.runtime.get().cloned()) {
            let from = sender.to_owned();
            return Box::pin(async move {
                let done = runtime.spawn(async move {
                    match event.r#type == THREAD_MOVE {
                        true => moves.receive(&from, &event.payload_json).await,
                        false => {
                            moves.receive_parcel(&from, &event.payload_json).await.map(|()| None)
                        }
                    }
                });
                done.await.unwrap_or_else(|_| Err("the move went away".into()))
            });
        }
        let body = json!({
            "sender": sender,
            "dialedIn": dialed_in,
            "event": {
                "id": event.id,
                "type": event.r#type,
                "payloadJson": event.payload_json,
                "createdAt": event.created_at,
            },
        });
        let (node, runtime) = (inner.node.get().cloned(), inner.runtime.get().cloned());
        Box::pin(async move {
            let (Some(node), Some(runtime)) = (node, runtime) else {
                return Err("the server is not ready".into());
            };
            let asked = runtime.spawn(async move {
                rpc::query_within(&node, "peer-event", &body, HANDLER_TIMEOUT).await
            });
            match asked.await {
                Ok(Ok(answer)) => match answer["failed"].as_str() {
                    Some(why) => Err(why.to_owned()),
                    None => Ok(answer["result"].as_str().map(str::to_owned)),
                },
                Ok(Err(error)) => Err(node_error(error)),
                Err(_) => Err("the handler went away".into()),
            }
        })
    }

    fn given_up(&self, events: Vec<DeadEvent>) {
        let Some(inner) = self.0.upgrade() else { return };
        let (Some(node), Some(runtime)) = (inner.node.get().cloned(), inner.runtime.get()) else {
            return;
        };
        let events: Vec<Value> = events.iter().map(dead_json).collect();
        let body = json!({ "events": Value::Array(events).to_string() });
        runtime.spawn(async move { rpc::send_event(&node, "peer-given-up", &body).await });
    }
}

fn dead_json(event: &DeadEvent) -> Value {
    json!({
        "peer": event.peer,
        "id": event.id,
        "type": event.event_type,
        "createdAt": event.created_at,
        "reason": event.reason,
    })
}

fn link_json(link: &LinkStatus) -> Value {
    json!({
        "peer": link.peer,
        "url": link.url,
        "connected": link.connected,
        "supported": link.supported,
        "delivering": link.delivering(),
        "lastError": link.last_error,
    })
}

/// Ends a stream's turn in the counts, also when the client went away.
struct Open<'a> {
    links: &'a PeerLinks,
    peer: String,
    answering: bool,
}

impl Drop for Open<'_> {
    fn drop(&mut self) {
        let mut streams = lock(&self.links.inner.streams);
        let Some(entry) = streams.get_mut(&self.peer) else { return };
        entry.open -= 1;
        entry.answering -= u32::from(self.answering);
        if entry.open > 0 {
            return;
        }
        let left = streams.remove(&self.peer).map(|entry| entry.requests).unwrap_or_default();
        drop(streams);
        // Requests that never went out fail now rather than at their timeout.
        let mut answers = lock(&self.links.inner.answers);
        for request in left {
            if let Some(waiting) = answers.remove(&request.id) {
                let error =
                    format!("server {} disconnected before the request was sent", self.peer);
                let _ = waiting.reply.send(PeerEventResult {
                    id: request.id,
                    accepted: false,
                    result_json: String::new(),
                    error,
                });
            }
        }
    }
}

impl PeerLinks {
    /// A live channel in either direction can take this peer's queued events.
    pub(crate) fn can_send(&self, peer: &str) -> bool {
        lock(&self.inner.streams).get(peer).is_some_and(|stream| stream.open > 0)
            || self.channel().is_ok_and(|channel| {
                channel
                    .status()
                    .iter()
                    .any(|link| link.peer == peer && link.connected && link.supported)
            })
    }

    /// Whether a request can be attempted now: through a configured dial or a
    /// live stream in either direction. The request's timeout handles a dial
    /// that is still reconnecting.
    pub(crate) fn can_request(&self, peer: &str) -> bool {
        self.channel().is_ok_and(|channel| channel.dials(peer)) || self.can_send(peer)
    }

    pub(crate) fn connections_changed(&self) -> Arc<Notify> {
        self.inner.connections_changed.clone()
    }

    /// Opens the channel at `<data_dir>/peer-channel.db` as `identity`, once.
    pub fn open(&self, identity: &str, data_dir: &str) -> Result<(), String> {
        self.open_at(identity, Some(PathBuf::from(data_dir).join(DATABASE)), None)
    }

    /// [`Self::open`] with the database at `path` (`None`: in memory) and
    /// streams beating every `heartbeat` (tests).
    pub fn open_at(
        &self,
        identity: &str,
        path: Option<PathBuf>,
        heartbeat: Option<Duration>,
    ) -> Result<(), String> {
        if let Some(channel) = self.inner.channel.get() {
            return match channel.identity() == identity {
                true => Ok(()),
                false => Err(format!("the event channel is open as {}", channel.identity())),
            };
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let _ = self.inner.runtime.set(runtime);
        }
        let _ = self.inner.heartbeat.set(heartbeat.unwrap_or(HEARTBEAT));
        let inbound = Arc::new(ToNode(Arc::downgrade(&self.inner)));
        let channel = PeerChannel::open(Options::new(identity, path), inbound)?;
        if self.inner.channel.set(Arc::new(channel)).is_err() {
            return Err("the event channel was opened twice at once".into());
        }
        Ok(())
    }

    /// This server's identity on the channel, once it is open.
    pub fn identity(&self) -> Option<String> {
        self.inner.channel.get().map(|channel| channel.identity().to_owned())
    }

    /// The part of the server whose handlers run the received events.
    pub fn connect(&self, node: &Upstream) {
        let _ = self.inner.node.set(node.clone());
    }

    /// The rest of the server, once connected.
    pub fn node(&self) -> Option<Upstream> {
        self.inner.node.get().cloned()
    }

    /// Dials `peers` from now on, and only them.
    pub fn set_peers(&self, peers: Vec<Peer>) -> Result<(), String> {
        self.channel()?.set_peers(peers);
        Ok(())
    }

    /// The methods this front answers itself, for calls from other servers.
    pub fn answer_calls(&self, registry: &Registry) {
        let _ = self.inner.calls.set(registry.clone());
    }

    /// Has `thread.start` answered by `starts`.
    pub fn start_threads(&self, starts: &ThreadStarts) {
        let _ = self.inner.starts.set(starts.clone());
    }

    /// Has this server do its part in moves of threads.
    pub fn move_threads(&self, moves: &ThreadMoves) {
        let _ = self.inner.moves.set(moves.clone());
    }

    /// Stops the links and lets go of the database.
    pub fn stop(&self) {
        if let Some(channel) = self.inner.channel.get() {
            channel.close();
        }
    }

    fn channel(&self) -> Result<Arc<PeerChannel>, String> {
        self.inner.channel.get().cloned().ok_or_else(|| "the event channel is not open yet".into())
    }

    fn wake_of(&self, peer: &str) -> Arc<Notify> {
        lock(&self.inner.wakes).entry(peer.to_owned()).or_default().clone()
    }

    fn wake(&self, peer: &str) {
        self.wake_of(peer).notify_waiters();
    }

    /// Queue an event for `peer`; answers its id.
    pub fn send(
        &self,
        peer: &str,
        event_type: &str,
        payload: &str,
        coalesce_key: Option<&str>,
        id: Option<&str>,
    ) -> Result<String, String> {
        let id = self.channel()?.send(peer, event_type, payload, coalesce_key, id)?;
        self.wake(peer);
        Ok(id)
    }

    /// Ask `peer` and answer its handler's result: straight to a peer this
    /// server dials, else down the stream that peer holds open here.
    pub async fn request(
        &self,
        peer: &str,
        event_type: &str,
        payload: &str,
        timeout: Duration,
    ) -> Result<Option<String>, String> {
        let channel = self.channel()?;
        if channel.dials(peer) {
            return channel.request(peer, event_type, payload, timeout).await;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let answer = {
            let mut streams = lock(&self.inner.streams);
            let entry = streams.get_mut(peer).filter(|entry| entry.open > 0).ok_or_else(|| {
                format!(
                    "server {peer} cannot be reached from here and has no connection open to this server"
                )
            })?;
            if entry.answering == 0 {
                return Err(format!(
                    "server {peer} runs an older CoC that cannot take requests from this server. Update CoC on {peer}."
                ));
            }
            let (reply, answer) = oneshot::channel();
            lock(&self.inner.answers).insert(id.clone(), Waiting { peer: peer.to_owned(), reply });
            entry.requests.push_back(PeerEvent {
                id: id.clone(),
                r#type: event_type.to_owned(),
                payload_json: payload.to_owned(),
                from: channel.identity().to_owned(),
                created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                seq: 0,
                epoch: String::new(),
            });
            answer
        };
        self.wake(peer);
        match tokio::time::timeout(timeout, answer).await {
            Ok(Ok(answer)) if answer.accepted => {
                Ok(Some(answer.result_json).filter(|result| !result.is_empty()))
            }
            Ok(Ok(answer)) if answer.error.is_empty() => {
                Err("the peer did not handle the request".into())
            }
            Ok(Ok(answer)) => Err(answer.error),
            Ok(Err(_)) => Err("the event channel is closed".into()),
            Err(_) => {
                lock(&self.inner.answers).remove(&id);
                if let Some(entry) = lock(&self.inner.streams).get_mut(peer) {
                    entry.requests.retain(|request| request.id != id);
                }
                Err("no answer in time; the request may or may not have been handled".into())
            }
        }
    }

    /// Share the file at `path` with `peer` as data of `data_type`.
    pub async fn share(
        &self,
        peer: &str,
        path: &str,
        data_type: &str,
        meta: &str,
    ) -> Result<String, String> {
        let channel = self.channel()?;
        let (peer_owned, path, data_type, meta) =
            (peer.to_owned(), path.to_owned(), data_type.to_owned(), meta.to_owned());
        let id = tokio::task::spawn_blocking(move || {
            channel.share(&peer_owned, std::path::Path::new(&path), &data_type, &meta)
        })
        .await
        .map_err(|error| error.to_string())??;
        self.wake(peer);
        Ok(id)
    }

    /// The links to dialed peers.
    pub fn status_json(&self) -> Value {
        let links = self.channel().map(|channel| channel.status()).unwrap_or_default();
        Value::Array(links.iter().map(link_json).collect())
    }

    fn addressed(&self, channel: &PeerChannel, to: &str) -> Result<(), ConnectError> {
        channel.addressed(to).map_err(|why| refused(Code::FailedPrecondition, why))
    }

    fn opened(&self) -> Result<Arc<PeerChannel>, ConnectError> {
        self.channel().map_err(|why| refused(Code::Unavailable, why))
    }

    /// `Deliver`: `from`'s events in order. A repeat is answered from the
    /// record of its first run; after a failure the rest are not accepted.
    pub async fn deliver(
        &self,
        req: PeerServiceDeliverRequest,
    ) -> Result<PeerServiceDeliverResponse, ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let from = require(&req.from, "from")?;
        let mut results = Vec::with_capacity(req.events.len());
        let mut blocked = false;
        for mut event in req.events {
            if blocked {
                let error = "waiting for an earlier event".to_owned();
                results.push(PeerEventResult { id: event.id, error, ..Default::default() });
                continue;
            }
            event.from = from.clone();
            let id = event.id.clone();
            let key = dialed_key(&from, &id);
            lock(&self.inner.dialed_in).insert(key.clone());
            let received = channel.receive(&from, event).await;
            lock(&self.inner.dialed_in).remove(&key);
            results.push(match received {
                Ok(result) => PeerEventResult {
                    id,
                    accepted: true,
                    result_json: result.unwrap_or_default(),
                    error: String::new(),
                },
                Err(error) => {
                    blocked = true;
                    let error = if error.is_empty() { "the handler failed".into() } else { error };
                    PeerEventResult { id, error, ..Default::default() }
                }
            });
        }
        Ok(PeerServiceDeliverResponse { results })
    }

    pub fn ack(&self, req: PeerServiceAckRequest) -> Result<PeerServiceAckResponse, ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let peer = require(&req.peer, "peer")?;
        channel.ack(&peer, req.up_to_seq).map_err(|why| refused(Code::Internal, why))?;
        Ok(PeerServiceAckResponse {})
    }

    pub fn answer(
        &self,
        req: PeerServiceAnswerRequest,
    ) -> Result<PeerServiceAnswerResponse, ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let from = require(&req.from, "from")?;
        if let Some(result) = req.result {
            let mut answers = lock(&self.inner.answers);
            // Only the peer the request went to may answer it.
            if answers.get(&result.id).is_some_and(|waiting| waiting.peer == from) {
                if let Some(waiting) = answers.remove(&result.id) {
                    let _ = waiting.reply.send(result);
                }
            }
        }
        Ok(PeerServiceAnswerResponse {})
    }

    pub async fn fetch(
        &self,
        req: PeerServiceFetchRequest,
    ) -> Result<PeerServiceFetchResponse, ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let peer = require(&req.peer, "peer")?;
        let chunk =
            tokio::task::spawn_blocking(move || channel.fetch_chunk(&peer, &req.id, req.offset))
                .await
                .map_err(|error| refused(Code::Internal, error.to_string()))?
                .map_err(|why| refused(Code::Internal, why))?;
        Ok(match chunk {
            Some(chunk) => PeerServiceFetchResponse { chunk, found: true },
            None => PeerServiceFetchResponse { chunk: Vec::new(), found: false },
        })
    }

    pub async fn put(
        &self,
        req: PeerServicePutRequest,
    ) -> Result<PeerServicePutResponse, ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let from = require(&req.from, "from")?;
        let writer = channel.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            writer.put_chunk(&from, &req.id, req.offset, &req.chunk)
        })
        .await
        .map_err(|error| refused(Code::Internal, error.to_string()))?
        .map_err(|why| refused(Code::Internal, why))?;
        if outcome.done {
            // Run the data's handler off this call, which the sender waits on.
            tokio::spawn(async move { channel.finish_data().await });
        }
        Ok(PeerServicePutResponse { next: outcome.next, done: outcome.done, known: outcome.known })
    }

    /// `Stream`: the requests for the peer as they come, and the events
    /// queued for it after `after_seq` of `epoch` (none while this server
    /// delivers them itself), with a heartbeat first and whenever nothing was
    /// sent for a while. Ends when `out` closes.
    pub async fn stream(
        &self,
        req: PeerServiceStreamRequest,
        out: mpsc::Sender<PeerServiceStreamResponse>,
    ) -> Result<(), ConnectError> {
        let channel = self.opened()?;
        self.addressed(&channel, &req.to)?;
        let peer = require(&req.peer, "peer")?;
        let answering = req.accepts_requests;
        {
            let mut streams = lock(&self.inner.streams);
            let entry = streams.entry(peer.clone()).or_default();
            entry.open += 1;
            entry.answering += u32::from(answering);
        }
        let _open = Open { links: self, peer: peer.clone(), answering };
        self.inner.connections_changed.notify_one();
        let heartbeat = *self.inner.heartbeat.get().unwrap_or(&HEARTBEAT);
        let beat = || PeerServiceStreamResponse { item: Some(StreamItem::Heartbeat(true)) };
        let (mut cursor, mut epoch) = (req.after_seq, req.epoch);
        let wake = self.wake_of(&peer);
        if out.send(beat()).await.is_err() {
            return Ok(());
        }
        // A wake-up that sends nothing must not put off the next beat.
        let mut beat_at = tokio::time::Instant::now() + heartbeat;
        loop {
            let woken = wake.notified();
            tokio::pin!(woken);
            woken.as_mut().enable();
            let mut sent = false;
            while let Some(request) = self.next_request(&peer, answering) {
                let item = PeerServiceStreamResponse { item: Some(StreamItem::Request(request)) };
                if let Err(failed) = out.send(item).await {
                    // Not sent: the next stream takes it, or `Open` fails it.
                    if let Some(StreamItem::Request(request)) = failed.0.item {
                        self.requeue(&peer, request);
                    }
                    return Ok(());
                }
                sent = true;
            }
            let batch = channel
                .pending(&peer, cursor, &epoch, STREAM_BATCH)
                .map_err(|why| refused(Code::Internal, why))?;
            let full = batch.len() == STREAM_BATCH as usize;
            for event in batch {
                cursor = cursor.max(event.seq);
                epoch.clone_from(&event.epoch);
                let item = PeerServiceStreamResponse { item: Some(StreamItem::Event(event)) };
                if out.send(item).await.is_err() {
                    return Ok(());
                }
                sent = true;
            }
            if sent {
                beat_at = tokio::time::Instant::now() + heartbeat;
            }
            let waiting = answering
                && lock(&self.inner.streams).get(&peer).is_some_and(|e| !e.requests.is_empty());
            if full || waiting {
                continue;
            }
            let woken = tokio::select! {
                () = &mut woken => true,
                () = tokio::time::sleep_until(beat_at) => false,
                () = out.closed() => return Ok(()),
            };
            if !woken {
                if out.send(beat()).await.is_err() {
                    return Ok(());
                }
                beat_at = tokio::time::Instant::now() + heartbeat;
            }
        }
    }

    /// The next request to send down a stream that takes them.
    fn next_request(&self, peer: &str, answering: bool) -> Option<PeerEvent> {
        let mut streams = lock(&self.inner.streams);
        streams.get_mut(peer).filter(|_| answering).and_then(|entry| entry.requests.pop_front())
    }

    /// Puts a request a stream could not send back at the front. One whose
    /// asker stopped waiting meanwhile is dropped, not sent later.
    fn requeue(&self, peer: &str, request: PeerEvent) {
        if !lock(&self.inner.answers).contains_key(&request.id) {
            return;
        }
        if let Some(entry) = lock(&self.inner.streams).get_mut(peer) {
            entry.requests.push_front(request);
        }
        // A stream of the same peer opened meanwhile would sleep to its next beat.
        self.wake(peer);
    }
}

/// Serve `PeerService` to callers on this machine.
pub fn register(registry: &mut Registry, links: &PeerLinks) {
    macro_rules! serve {
        ($method:literal, |$links:ident, $req:ident| $call:expr) => {
            let handler = links.clone();
            registry.register_unary(concat!("coc.v1.PeerService/", $method), move |$req| {
                let $links = handler.clone();
                async move { $call.map_err(Answer::from) }
            });
        };
    }
    serve!("Deliver", |links, req| links.deliver(req).await);
    serve!("Ack", |links, req| links.ack(req));
    serve!("Answer", |links, req| links.answer(req));
    serve!("Fetch", |links, req| links.fetch(req).await);
    serve!("Put", |links, req| links.put(req).await);
    let handler = links.clone();
    registry.register_stream("coc.v1.PeerService/Stream", move |codec, request, out| {
        let links = handler.clone();
        async move {
            let (items, mut answers) = mpsc::channel(16);
            let forward = async {
                while let Some(answer) = answers.recv().await {
                    if out.send(Item::Message(encode(codec, &answer))).await.is_err() {
                        break;
                    }
                }
            };
            let (ended, ()) = tokio::join!(links.stream(request, items), forward);
            ended.map_err(|error| streams::end_with(&error))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn steady_wake_ups_that_send_nothing_do_not_put_off_the_heartbeat() {
        let heartbeat = Duration::from_millis(200);
        let links = PeerLinks::default();
        links.open_at("here", None, Some(heartbeat)).unwrap();
        let (to, mut items) = mpsc::channel(16);
        let request = PeerServiceStreamRequest { peer: "there".into(), ..Default::default() };
        let streaming = links.clone();
        tokio::spawn(async move { streaming.stream(request, to).await });
        let next = async |items: &mut mpsc::Receiver<PeerServiceStreamResponse>| {
            let item = tokio::time::timeout(heartbeat * 4, items.recv()).await;
            item.expect("a heartbeat in time").expect("the stream is open").item
        };
        assert_eq!(next(&mut items).await, Some(StreamItem::Heartbeat(true)));

        // Nothing is queued for `there`: each wake-up finds nothing to send.
        let waking = links.clone();
        let wakes = tokio::spawn(async move {
            loop {
                waking.wake("there");
                tokio::time::sleep(heartbeat / 8).await;
            }
        });
        for _ in 0..3 {
            assert_eq!(next(&mut items).await, Some(StreamItem::Heartbeat(true)));
        }
        wakes.abort();
    }

    #[tokio::test]
    async fn a_request_taken_for_a_stream_that_cannot_send_it_fails_at_once() {
        let links = PeerLinks::default();
        links.open_at("here", None, None).unwrap();
        // The beat fills the channel, so the request waits to be sent.
        let (to, items) = mpsc::channel(1);
        let request = PeerServiceStreamRequest {
            peer: "there".into(),
            accepts_requests: true,
            ..Default::default()
        };
        let streaming = links.clone();
        tokio::spawn(async move { streaming.stream(request, to).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let asking = links.clone();
        let asked = tokio::spawn(async move {
            asking.request("there", "t", "{}", Duration::from_secs(5)).await
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(items);
        let answer = tokio::time::timeout(Duration::from_secs(2), asked)
            .await
            .expect("fails at once, not at its time limit")
            .unwrap();
        assert!(answer.unwrap_err().contains("before the request was sent"));
    }

    #[tokio::test]
    async fn a_request_a_stream_could_not_send_goes_at_once_down_a_second_open_stream() {
        let links = PeerLinks::default();
        links.open_at("here", None, Some(Duration::from_secs(60))).unwrap();
        let request = || PeerServiceStreamRequest {
            peer: "there".into(),
            accepts_requests: true,
            ..Default::default()
        };
        // The first stream's channel is full and unread: it holds the request.
        let (first, items) = mpsc::channel(1);
        let streaming = links.clone();
        tokio::spawn(async move { streaming.stream(request(), first).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let asking = links.clone();
        let asked = tokio::spawn(async move {
            asking.request("there", "t", "{}", Duration::from_secs(5)).await
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (second, mut taken) = mpsc::channel(16);
        let streaming = links.clone();
        tokio::spawn(async move { streaming.stream(request(), second).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(matches!(
            taken.recv().await.and_then(|item| item.item),
            Some(StreamItem::Heartbeat(true))
        ));
        drop(items);
        let item = tokio::time::timeout(Duration::from_secs(2), taken.recv())
            .await
            .expect("the second stream is woken, not left to its beat");
        assert!(matches!(item.and_then(|item| item.item), Some(StreamItem::Request(_))));
        asked.abort();
    }
}
