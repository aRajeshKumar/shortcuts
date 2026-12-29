//! A JSON-RPC client connection to a child process over its stdio.
//!
//! Threads per connection: a writer (so a large message never blocks the
//! caller on a full stdin pipe), a stdout reader, a stderr reader keeping
//! what the [`Protocol`] wants of it for the exit message, and the waiter.
//!
//! Everything the child says reaches the callback as [`Event`] batches, one
//! per stdout read, in wire order: notifications, peer→client requests and
//! responses to [`Connection::request`] travel the same channel, so a caller
//! sees a turn's last update before the response that ends it.
//! [`Event::Closed`] comes last and once, after the process exited and its
//! output drained (at most [`DRAIN_GRACE`]); it fails every pending request.
//! [`Connection::spawn_listening`] talks to the child over a WebSocket the child
//! listens on; everything else is the same. [`Connection::joined`] has a socket
//! that a running program opened, and no child.
//! [`Connection::dispose`] closes without an event and kills the tree.

use std::collections::HashSet;
use std::io::{self, Read, Write};
use std::marker::PhantomData;
use std::net::{Shutdown, TcpStream};
use std::process::Stdio;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use super::socket::{self, AddressFinder};
use super::wire::{
    self, ContentLengthSplitter, Framing, LineSplitter, LspSplitter, ReadlineSplitter,
};
use crate::child_process::{self, exit_code_and_signal, Supervised};
use crate::pty::Utf8StreamDecoder;

/// How long output is drained after the child exits.
pub const DRAIN_GRACE: Duration = Duration::from_secs(1);

/// How long a child whose socket closed has to exit.
const EXIT_GRACE: Duration = Duration::from_secs(3);

/// What of stderr is kept for the exit message, in UTF-16 code units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StderrCapture {
    /// The last `n` units (`.slice(-n)` of everything).
    Tail(usize),
    /// Decoded chunks appended while fewer than `n` units are held
    /// (`if (stderr.length < n) stderr += chunk`).
    Head(usize),
}

/// One classified inbound line.
#[derive(Clone, Debug, PartialEq)]
pub enum Classified<P, O> {
    Notification {
        method: String,
        params: P,
    },
    /// A peer→client request. `id` is the JSON text to answer with. With
    /// `refusal`, the connection answers it at once with that error and the
    /// event is informational.
    Request {
        id: String,
        method: String,
        params: P,
        refusal: Option<(f64, String)>,
    },
    /// A response; `id` is whatever number the peer sent.
    Response {
        id: f64,
        outcome: O,
    },
}

/// The per-protocol part of a connection.
pub trait Protocol: Send + Sync + 'static {
    /// How `params` reach the caller.
    type Params: Send + 'static;
    /// How a response reaches the caller.
    type Outcome: Send + 'static;
    /// Thread-name prefix (`<NAME>-writer`, `-stdout`, `-stderr`, `-waiter`).
    const NAME: &'static str;
    const FRAMING: Framing;
    const STDERR: StderrCapture;
    /// The close reason [`Connection::dispose`] gives.
    const DISPOSED_REASON: &'static str;
    /// Windows: the child, and what it starts, end when this process ends,
    /// even when it is killed and stops nothing itself.
    const ENDS_WITH_THIS_PROCESS: bool = false;

    /// Classify one line from [`Self::FRAMING`]; `None` ignores it.
    fn classify(line: &str) -> Option<Classified<Self::Params, Self::Outcome>>;
    /// The close reason for a program that cannot start.
    fn spawn_failure(command: &str, error: &io::Error) -> String;
    /// The close reason for an exit: the code or Node's signal name, and the
    /// captured stderr.
    fn exit_reason(code: Option<i32>, signal: Option<&str>, stderr: &str) -> String;

    /// The notification a chunk of stderr becomes, for a protocol whose
    /// caller follows stderr live; `None` only captures it.
    fn stderr_event(_text: &str) -> Option<Classified<Self::Params, Self::Outcome>> {
        None
    }
    /// The line for a client→peer request (JSON-RPC unless overridden).
    fn request_line(id: u32, method: &str, params: Option<&str>) -> String {
        wire::request_line(id, method, params)
    }
    /// The line for a client→peer notification.
    fn notification_line(method: &str, params: Option<&str>) -> String {
        wire::notification_line(method, params)
    }
    /// The success reply to a peer→client request; `id` is its JSON text.
    fn result_line(id: &str, result: &str) -> String {
        wire::result_line(id, result)
    }
    /// The error reply to a peer→client request; `id` is its JSON text.
    fn error_line(id: &str, code: f64, message: &str) -> String {
        wire::error_line(id, code, message)
    }
}

/// How to start the child.
#[derive(Clone, Debug, Default)]
pub struct SpawnOptions {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    /// The whole environment; `None` inherits this process's.
    pub env: Option<Vec<(String, String)>>,
}

/// One thing the child did.
#[derive(Clone, Debug, PartialEq)]
pub enum Event<P, O> {
    Notification {
        method: String,
        params: P,
    },
    /// Answer with [`Connection::respond`] or [`Connection::respond_error`],
    /// unless the protocol already refused it.
    Request {
        id: String,
        method: String,
        params: P,
    },
    /// The outcome of the [`Connection::request`] that returned `id`.
    Response {
        id: u32,
        outcome: O,
    },
    /// The child exited; every pending request failed with `reason`.
    Closed {
        reason: String,
    },
}

/// Why a call could not be made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CallError {
    /// The connection is closed; the reason it closed.
    Closed(String),
    /// Caller-supplied JSON did not parse.
    InvalidJson(String),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Closed(reason) => f.write_str(reason),
            Self::InvalidJson(error) => write!(f, "invalid JSON: {error}"),
        }
    }
}

impl std::error::Error for CallError {}

type ProtocolEvent<P> = Event<<P as Protocol>::Params, <P as Protocol>::Outcome>;
type Callback<P> = Box<dyn Fn(Vec<ProtocolEvent<P>>) + Send + Sync>;

struct State {
    closed: Option<String>,
    next_id: u32,
    pending: HashSet<u32>,
    writer: Option<Sender<Vec<u8>>>,
    framing: Framing,
}

struct Inner<P: Protocol> {
    state: Mutex<State>,
    callback: Mutex<Option<Callback<P>>>,
    stderr: Mutex<String>,
    /// Where a child that listens can be reached.
    address: Mutex<Option<String>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl<P: Protocol> Inner<P> {
    /// With the lines to write.
    fn new(
        on_events: impl Fn(Vec<ProtocolEvent<P>>) + Send + Sync + 'static,
    ) -> (Arc<Self>, mpsc::Receiver<Vec<u8>>) {
        let (writer, lines) = mpsc::channel::<Vec<u8>>();
        let inner = Self {
            state: Mutex::new(State {
                closed: None,
                next_id: 1,
                pending: HashSet::new(),
                writer: Some(writer),
                framing: P::FRAMING,
            }),
            callback: Mutex::new(Some(Box::new(on_events))),
            stderr: Mutex::new(String::new()),
            address: Mutex::new(None),
        };
        (Arc::new(inner), lines)
    }

    /// Hand on what `from` says until it ends.
    fn read(&self, mut from: impl Read) {
        let mut chunk = vec![0u8; 64 * 1024];
        macro_rules! split {
            ($splitter:expr) => {{
                let mut splitter = $splitter;
                while let Ok(read @ 1..) = from.read(&mut chunk) {
                    self.on_lines(splitter.push(&chunk[..read]));
                }
                splitter
            }};
        }
        match P::FRAMING {
            Framing::Trimmed => drop(split!(LineSplitter::new())),
            Framing::Readline => self.on_lines(split!(ReadlineSplitter::new()).finish()),
            Framing::Lsp => drop(split!(LspSplitter::new())),
            Framing::ContentLength => drop(split!(ContentLengthSplitter::new())),
        }
    }

    fn emit(&self, events: Vec<ProtocolEvent<P>>) {
        if events.is_empty() {
            return;
        }
        if let Some(callback) = lock(&self.callback).as_ref() {
            callback(events);
        }
    }

    /// Mark closed (once), fail every pending request, close stdin. True if
    /// this call closed it.
    fn close(&self, reason: &str) -> bool {
        let mut state = lock(&self.state);
        if state.closed.is_some() {
            return false;
        }
        state.closed = Some(reason.to_owned());
        state.pending.clear();
        state.writer = None;
        true
    }

    fn on_lines(&self, lines: Vec<String>) {
        let mut events = Vec::with_capacity(lines.len());
        for line in lines {
            match P::classify(&line) {
                Some(Classified::Notification { method, params }) => {
                    events.push(Event::Notification { method, params })
                }
                Some(Classified::Request { id, method, params, refusal }) => {
                    if let Some((code, message)) = refusal {
                        send(&lock(&self.state), P::error_line(&id, code, &message));
                    }
                    events.push(Event::Request { id, method, params })
                }
                Some(Classified::Response { id, outcome }) => {
                    if id.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&id) {
                        continue;
                    }
                    let id = id as u32;
                    if lock(&self.state).pending.remove(&id) {
                        events.push(Event::Response { id, outcome });
                    }
                }
                None => {}
            }
        }
        self.emit(events);
    }

    fn on_stderr(&self, text: &str) {
        self.capture_stderr(text);
        if let Some(Classified::Notification { method, params }) = P::stderr_event(text) {
            self.emit(vec![Event::Notification { method, params }]);
        }
    }

    fn capture_stderr(&self, text: &str) {
        let mut held = lock(&self.stderr);
        match P::STDERR {
            StderrCapture::Tail(limit) => append_tail(&mut held, text, limit),
            StderrCapture::Head(limit) => {
                if held.chars().map(char::len_utf16).sum::<usize>() < limit {
                    held.push_str(text);
                }
            }
        }
    }
}

/// Puts `child` in the job that ends with this process. What it started
/// before this call is not in it; a child normally starts nothing that soon.
#[cfg(windows)]
fn ending_with_this_process(child: &std::process::Child) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    static JOB: OnceLock<Result<crate::process_job::Job, String>> = OnceLock::new();
    let job = JOB
        .get_or_init(|| {
            crate::process_job::Job::ending_with_this_process().map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(|error| {
            io::Error::other(format!("no job to end the child with this process: {error}"))
        })?;
    // SAFETY: the child's handle is open while `child` lives.
    unsafe { job.add(child.as_raw_handle()) }
}

/// What is at the other end.
enum Peer {
    Child(Supervised),
    /// A program that connected by itself, by its process id.
    Joined(TcpStream, u32),
}

/// A live connection. Dropping it disposes it.
pub struct Connection<P: Protocol> {
    inner: Arc<Inner<P>>,
    peer: Peer,
    protocol: PhantomData<P>,
}

impl<P: Protocol> Connection<P> {
    /// Spawn the child. `Err` is [`Protocol::spawn_failure`]'s close reason.
    pub fn spawn(
        options: &SpawnOptions,
        on_events: impl Fn(Vec<ProtocolEvent<P>>) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        Self::start(options, None, on_events)
    }

    /// [`Self::spawn`] for a child whose arguments make it listen on a
    /// WebSocket (`listening on: ws://…` on stderr) for clients with `token`.
    /// The child ends with this process.
    pub fn spawn_listening(
        options: &SpawnOptions,
        token: String,
        on_events: impl Fn(Vec<ProtocolEvent<P>>) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        Self::start(options, Some(token), on_events)
    }

    fn start(
        options: &SpawnOptions,
        token: Option<String>,
        on_events: impl Fn(Vec<ProtocolEvent<P>>) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let failed = |error: io::Error| P::spawn_failure(&options.command, &error);
        #[cfg(unix)]
        let mut command = if token.is_some() {
            let mut args = vec!["-c".into(), socket::ENDS_WITH_STDIN.into(), "sh".into()];
            args.push(options.command.clone());
            args.extend(options.args.iter().cloned());
            child_process::command("/bin/sh", &args, Stdio::piped())
        } else {
            child_process::command(&options.command, &options.args, Stdio::piped())
        };
        #[cfg(not(unix))]
        let mut command = child_process::command(&options.command, &options.args, Stdio::piped());
        if let Some(cwd) = &options.cwd {
            command.current_dir(cwd);
        }
        if let Some(env) = &options.env {
            command.env_clear().envs(env.iter().map(|(k, v)| (k, v)));
        }
        let mut child = command.spawn().map_err(failed)?;
        #[cfg(windows)]
        if P::ENDS_WITH_THIS_PROCESS || token.is_some() {
            if let Err(error) = ending_with_this_process(&child) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(failed(error));
            }
        }
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let (inner, lines) = Inner::<P>::new(on_events);

        let spawn_thread = |role: &str, body: Box<dyn FnOnce() + Send>| {
            thread::Builder::new().name(format!("{}-{role}", P::NAME)).spawn(body).map_err(failed)
        };
        let (done_sender, done_receiver) = mpsc::channel::<()>();
        let mut readers = 0;
        let mut found = None;
        if let Some(token) = token {
            readers += 1;
            let (address, addresses) = mpsc::channel::<String>();
            found = Some((AddressFinder::default(), address));
            let inner = Arc::clone(&inner);
            let done = done_sender.clone();
            spawn_thread(
                "socket",
                Box::new(move || {
                    // Without an address the child ended first.
                    if let Ok(address) = addresses.recv() {
                        if let Err(error) = follow_socket(&inner, &address, &token, lines) {
                            inner.capture_stderr(&format!("{error}\n"));
                        }
                    }
                    drop(stdin);
                    let _ = done.send(());
                    // Its exit says why; one that stays is of no use any more.
                    thread::sleep(EXIT_GRACE);
                    let reason = format!("{} closed its connection", P::NAME);
                    if inner.close(&reason) {
                        inner.emit(vec![Event::Closed { reason }]);
                    }
                }),
            )?;
        } else if let Some(stdin) = stdin {
            spawn_thread("writer", Box::new(move || write_lines(stdin, lines)))?;
        }
        if let Some(stdout) = stdout {
            readers += 1;
            let inner = Arc::clone(&inner);
            let done = done_sender.clone();
            spawn_thread(
                "stdout",
                Box::new(move || {
                    inner.read(stdout);
                    let _ = done.send(());
                }),
            )?;
        }
        if let Some(mut stderr) = stderr {
            readers += 1;
            let inner = Arc::clone(&inner);
            let done = done_sender.clone();
            spawn_thread(
                "stderr",
                Box::new(move || {
                    let mut decoder = Utf8StreamDecoder::new();
                    let mut chunk = vec![0u8; 64 * 1024];
                    while let Ok(read @ 1..) = stderr.read(&mut chunk) {
                        let text = decoder.decode(&chunk[..read]);
                        if let Some((finder, address)) = &mut found {
                            if let Some(at) = finder.push(&text) {
                                let _ = address.send(at);
                                found = None;
                            }
                        }
                        inner.on_stderr(&text);
                    }
                    drop(found);
                    inner.on_stderr(&decoder.finish());
                    let _ = done.send(());
                }),
            )?;
        }
        drop(done_sender);

        let waited = Arc::clone(&inner);
        let child = Supervised::watch(
            child,
            &format!("{}-waiter", P::NAME),
            done_receiver,
            readers,
            DRAIN_GRACE,
            move |status| {
                let (code, signal) = exit_code_and_signal(status);
                let stderr = lock(&waited.stderr).clone();
                let reason = P::exit_reason(code, signal.as_deref(), &stderr);
                if waited.close(&reason) {
                    waited.emit(vec![Event::Closed { reason }]);
                }
                // Nothing follows the close; release the callback.
                lock(&waited.callback).take();
            },
        )
        .map_err(failed)?;
        Ok(Self { inner, peer: Peer::Child(child), protocol: PhantomData })
    }

    /// Talk to the program `pid` over the socket it opened. The connection is
    /// closed, with `reason`, once the socket is; the program is not ended by it.
    pub fn joined(
        stream: TcpStream,
        pid: u32,
        reason: &str,
        on_events: impl Fn(Vec<ProtocolEvent<P>>) + Send + Sync + 'static,
    ) -> io::Result<Self> {
        stream.set_nodelay(true)?;
        let (read, write) = (stream.try_clone()?, stream.try_clone()?);
        let (inner, lines) = Inner::<P>::new(on_events);
        let connection = Self { inner, peer: Peer::Joined(stream, pid), protocol: PhantomData };
        let name = |role: &str| thread::Builder::new().name(format!("{}-{role}", P::NAME));
        name("writer").spawn(move || write_lines(write, lines))?;
        let (inner, reason) = (Arc::clone(&connection.inner), reason.to_owned());
        name("socket").spawn(move || {
            inner.read(read);
            if inner.close(&reason) {
                inner.emit(vec![Event::Closed { reason }]);
            }
            lock(&inner.callback).take();
        })?;
        Ok(connection)
    }

    pub fn pid(&self) -> u32 {
        match &self.peer {
            Peer::Child(child) => child.pid(),
            Peer::Joined(_, pid) => *pid,
        }
    }

    /// Where a child that listens can be reached (`ws://…`), once it is.
    pub fn address(&self) -> Option<String> {
        lock(&self.inner.address).clone()
    }

    /// Whether the supervised child has not yet been reaped.
    pub fn process_running(&self) -> bool {
        match &self.peer {
            Peer::Child(child) => child.running(),
            Peer::Joined(..) => self.closed_reason().is_none(),
        }
    }

    /// Wait until the supervised child, if there is one, has exited.
    pub fn wait_for_exit(&self, timeout: Duration) -> Result<(), String> {
        match &self.peer {
            Peer::Child(child) => child.wait(timeout),
            Peer::Joined(..) => Ok(()),
        }
    }

    /// Why the connection closed, once it has.
    pub fn closed_reason(&self) -> Option<String> {
        lock(&self.inner.state).closed.clone()
    }

    /// Send a request; its outcome arrives as [`Event::Response`] with the
    /// returned id, or the [`Event::Closed`] that fails it. `params` is JSON
    /// text, omitted from the message when `None`.
    pub fn request(&self, method: &str, params: Option<&str>) -> Result<u32, CallError> {
        let params = checked(params)?;
        let mut state = lock(&self.inner.state);
        if let Some(reason) = &state.closed {
            return Err(CallError::Closed(reason.clone()));
        }
        let id = state.next_id;
        state.next_id = state.next_id.wrapping_add(1).max(1);
        state.pending.insert(id);
        send(&state, P::request_line(id, method, params));
        Ok(id)
    }

    /// Send a notification; a no-op once closed.
    pub fn notify(&self, method: &str, params: Option<&str>) -> Result<(), CallError> {
        let params = checked(params)?;
        send(&lock(&self.inner.state), P::notification_line(method, params));
        Ok(())
    }

    /// Send a line the caller built, for a protocol that matches requests and
    /// responses itself; a no-op once closed.
    pub fn write_line(&self, line: String) {
        send(&lock(&self.inner.state), line);
    }

    /// Answer a peer→client request with JSON `result`; a no-op once closed.
    pub fn respond(&self, id: &str, result: &str) -> Result<(), CallError> {
        let result = checked(Some(result))?.unwrap_or("{}");
        send(&lock(&self.inner.state), P::result_line(id, result));
        Ok(())
    }

    /// Answer a peer→client request with an error; a no-op once closed.
    pub fn respond_error(&self, id: &str, code: f64, message: &str) {
        send(&lock(&self.inner.state), P::error_line(id, code, message));
    }

    /// What stderr holds so far, as [`Protocol::STDERR`] keeps it.
    pub fn stderr(&self) -> String {
        lock(&self.inner.stderr).clone()
    }

    /// Signal the child's tree without closing the connection: its exit
    /// still arrives as the closed event. A no-op once it exited.
    pub fn kill(&self, signal: i32) {
        if let Peer::Child(child) = &self.peer {
            child.kill(signal);
        }
    }

    /// Close the child's stdin (EOF) without closing the connection: a
    /// runtime that exits on EOF can finish its own cleanup, and its exit
    /// still arrives as the closed event. Later writes are dropped.
    pub fn end_input(&self) {
        lock(&self.inner.state).writer = None;
    }

    /// Close with [`Protocol::DISPOSED_REASON`] (no event; pending requests
    /// are the caller's to fail), stop all events, and `SIGTERM` the child's
    /// process group (its tree on Windows) if it is still running. A program that
    /// joined only loses the connection.
    pub fn dispose(&self) {
        self.inner.close(P::DISPOSED_REASON);
        lock(&self.inner.callback).take();
        match &self.peer {
            Peer::Child(child) => child.kill(child_process::SIGTERM),
            Peer::Joined(stream, _) => drop(stream.shutdown(Shutdown::Both)),
        }
    }
}

impl<P: Protocol> Drop for Connection<P> {
    fn drop(&mut self) {
        self.dispose();
    }
}

fn checked(json: Option<&str>) -> Result<Option<&str>, CallError> {
    json.map(wire::checked_json)
        .transpose()
        .map_err(|error| CallError::InvalidJson(error.to_string()))
}

fn send(state: &State, line: String) {
    if state.closed.is_none() {
        if let Some(writer) = &state.writer {
            let _ = writer.send(state.framing.frame(line));
        }
    }
}

/// Talk to the child over its socket until that closes.
fn follow_socket<P: Protocol>(
    inner: &Inner<P>,
    address: &str,
    token: &str,
    lines: mpsc::Receiver<Vec<u8>>,
) -> Result<(), String> {
    let (mut socket, write) = socket::connect(address, token)?;
    *lock(&inner.address) = Some(format!("ws://{address}"));
    let writer = move || {
        for line in lines {
            if lock(&write).write_all(&socket::message(line)).is_err() {
                return;
            }
        }
    };
    let name = format!("{}-writer", P::NAME);
    thread::Builder::new().name(name).spawn(writer).map_err(|error| error.to_string())?;
    while let Some(line) = socket::next(&mut socket) {
        inner.on_lines(vec![line]);
    }
    Ok(())
}

fn write_lines(mut stdin: impl Write, lines: mpsc::Receiver<Vec<u8>>) {
    for line in lines {
        if stdin.write_all(&line).and_then(|()| stdin.flush()).is_err() {
            // The child stopped reading; its exit reports why.
            return;
        }
    }
}

/// Append to a stderr tail, keeping its last `limit` UTF-16 units
/// (`.slice(-limit)`).
pub fn append_tail(tail: &mut String, text: &str, limit: usize) {
    tail.push_str(text);
    let mut units: usize = tail.chars().map(char::len_utf16).sum();
    if units <= limit {
        return;
    }
    let mut cut = 0;
    for ch in tail.chars() {
        if units <= limit {
            break;
        }
        units -= ch.len_utf16();
        cut += ch.len_utf8();
    }
    tail.drain(..cut);
}
