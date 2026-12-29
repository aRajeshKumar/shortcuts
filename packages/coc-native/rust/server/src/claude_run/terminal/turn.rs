//! One turn of the chat in Claude's terminal, followed to its end. The history file
//! has the finished messages as the CLI's stream has them, so core's
//! [`ClaudeTurn`] reads them; the hooks add the text as it is written.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use std::time::Duration;

use coc_native_core::claude::{ClaudeTurn, ClaudeTurnAction};
use coc_native_core::image_file::{evaluate_claude_image_file, ClaudeImageEvaluation};
use coc_native_core::transcripts::json::Json;
use serde_json::{json, Value};
use tokio::time::{interval, sleep, timeout, MissedTickBehavior};

use super::{Happened, History, Open, ESCAPE};
use crate::chat_turns::{Event, Links, Prepared, Reply, Steer};
use crate::terminal_messages::Messages;
use crate::turn_writes;

/// How often the history file is read.
const READ_EVERY: Duration = Duration::from_millis(150);
/// How long Claude may take to stop.
const STOP_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the file may lag behind the end of a reply.
const LAST_LINES: Duration = Duration::from_millis(200);
/// What Claude writes for a person's message when a reply is stopped.
const INTERRUPTED: &str = "[Request interrupted by user";
/// The one id that streamed and finished text have here: they match by order.
const MESSAGE: &str = "terminal";
const ABORTED: &str = "Request aborted";
const ENDED: &str = "Claude's terminal ended during the reply";
/// The reply to a message that Claude read in the turn before its own could start.
const JOINED_EARLIER: &str = "Claude read this message while it wrote the reply above.";

/// How a turn ended.
enum End {
    Done,
    Stopped,
    Failed(String),
}

struct Turn<'a> {
    open: &'a Open,
    links: &'a Links,
    messages: &'a Messages,
    session: &'a str,
    writer: turn_writes::Reply,
    turn: ClaudeTurn,
    history: History,
    /// A line that was not whole yet.
    rest: Vec<u8>,
    /// Bytes of streamed text that no finished message had yet, and the reverse.
    streamed: usize,
    finished: usize,
    /// Messages sent into the turn that Claude has not read yet.
    queued: Vec<String>,
    /// The usage of each model answer.
    usage: HashMap<String, Value>,
    stopped: bool,
}

/// Run the chat's message on the terminal, or follow it if it was written there.
pub(in crate::claude_run) async fn run(
    open: &Arc<Open>,
    messages: &Messages,
    asked: &Prepared,
    links: &mut Links,
    writer: turn_writes::Reply,
) -> Reply {
    let session = asked.settings.session_id.clone().unwrap_or_default();
    let reply = Reply { session_id: Some(session.clone()), ..Reply::default() };
    let failed = |error: String| Reply { error: Some(error), ..reply.clone() };
    let mut happened = open.happened.lock().await;
    let said = messages.take(&session, asked.ask.text(), None);
    if said.as_ref().is_some_and(|said| said.starts.is_none()) {
        return Reply { text: JOINED_EARLIER.to_owned(), ..reply };
    }
    let text = match said {
        Some(said) => said.text,
        None => {
            let text = &asked.prompt.prompt;
            let images = images(&asked.settings.attachments);
            let written = tokio::select! {
                written = open.write(&session, text, &images) => written,
                () = links.cancel.cancelled() => Err(ABORTED.to_owned()),
            };
            if let Err(error) = written {
                return failed(error);
            }
            super::typed(text).trim().to_owned()
        }
    };
    let begun = async {
        while let Some(event) = happened.recv().await {
            match event {
                Happened::Message { session: on, text: taken, history }
                    if on == session && taken == text =>
                {
                    return Some(history)
                }
                _ => {}
            }
        }
        None
    };
    let history = timeout(STOP_TIMEOUT, begun).await.ok().flatten();
    let Some(history) = history else { return failed(ENDED.to_owned()) };
    let _ = links.events.send(Event::Session(session.clone()));
    open.guard.send_replace(Some(links.guard.clone()));

    let prompt = uuid::Uuid::new_v4().to_string();
    let mut steers = std::mem::replace(&mut links.steers, tokio::sync::mpsc::unbounded_channel().1);
    let mut end_tasks =
        std::mem::replace(&mut links.end_tasks, tokio::sync::mpsc::unbounded_channel().1);
    let mut turn = Turn {
        open,
        links,
        messages,
        session: &session,
        writer,
        turn: ClaudeTurn::new(prompt, session.clone(), true),
        history,
        rest: Vec::new(),
        streamed: 0,
        finished: 0,
        queued: Vec::new(),
        usage: HashMap::new(),
        stopped: false,
    };
    let end = turn.follow(&mut happened, &mut steers, &mut end_tasks).await;
    open.guard.send_replace(None);
    turn.finish(end, reply).await
}

/// The images among `attachments`. Other files are in the text already.
fn images(attachments: &[Value]) -> Vec<String> {
    let files = attachments.iter().filter(|a| a["type"] == "file");
    let images = files.filter_map(|a| a["path"].as_str()).filter(|path| {
        matches!(evaluate_claude_image_file(path), Some(ClaudeImageEvaluation::Image { .. }))
    });
    images.map(str::to_owned).collect()
}

/// Whether `line` of the history says that Claude read the message `text`.
fn has_read(line: &Value, text: &str) -> bool {
    let has = |value: &Value| value.as_str().is_some_and(|value| value.contains(text));
    match line["type"].as_str() {
        Some("user") => {
            let content = &line["message"]["content"];
            has(content) || content.as_array().into_iter().flatten().any(|b| has(&b["text"]))
        }
        Some("attachment") => {
            let prompt = &line["attachment"]["prompt"];
            has(prompt) || prompt.as_array().into_iter().flatten().any(|b| has(&b["text"]))
        }
        _ => false,
    }
}

impl Turn<'_> {
    async fn follow(
        &mut self,
        happened: &mut tokio::sync::mpsc::UnboundedReceiver<Happened>,
        steers: &mut tokio::sync::mpsc::UnboundedReceiver<Steer>,
        end_tasks: &mut tokio::sync::mpsc::UnboundedReceiver<tokio::sync::oneshot::Sender<bool>>,
    ) -> End {
        let mut ticks = interval(READ_EVERY);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let (open, cancel) = (self.open, self.links.cancel.clone());
        // It said that the reply is done, but for its background tasks.
        let mut replied = false;
        loop {
            tokio::select! {
                biased;
                () = open.ended() => return End::Failed(ENDED.to_owned()),
                () = cancel.cancelled() => return self.stop().await,
                Some(event) = happened.recv() => {
                    self.read().await;
                    match event {
                        Happened::Text { first, text } => self.streamed(first, &text).await,
                        Happened::Failed(error) => return End::Failed(error),
                        Happened::Message { text, .. } => self.queued.push(text),
                        Happened::Done { tasks } => {
                            // Claude goes on with these as soon as it has its answer.
                            let more = !self.queued.is_empty();
                            sleep(LAST_LINES).await;
                            self.read().await;
                            replied = true;
                            if tasks == 0 && !more {
                                return End::Done;
                            }
                        }
                    }
                }
                Some(steer) = steers.recv() => self.steer(steer).await,
                Some(answer) = end_tasks.recv() => {
                    let _ = answer.send(replied);
                    if replied {
                        return End::Done;
                    }
                }
                _ = ticks.tick() => self.read().await,
            }
            if self.stopped {
                return End::Stopped;
            }
        }
    }

    /// Stop the reply as a person does, and wait until Claude has.
    async fn stop(&mut self) -> End {
        self.open.press(ESCAPE);
        let _ = timeout(STOP_TIMEOUT, async {
            while !self.stopped {
                sleep(READ_EVERY).await;
                self.read().await;
            }
        })
        .await;
        End::Stopped
    }

    /// A message into the running reply, which may be in the terminal already.
    async fn steer(&mut self, steer: Steer) {
        let there = self.messages.take(self.session, &steer.text, None).is_some();
        let images = images(&steer.attachments);
        // Claude's hook puts it among the queued ones.
        let taken = there || self.open.write(self.session, &steer.text, &images).await.is_ok();
        let _ = steer.taken.send(taken);
    }

    /// Text that Claude is writing, but for what the history had first.
    async fn streamed(&mut self, first: bool, text: &str) {
        let known = self.finished.min(text.len());
        self.finished -= known;
        let text = text.get(known..).unwrap_or_default();
        if first {
            self.stream(json!({ "type": "message_start", "message": { "id": MESSAGE } })).await;
        }
        if !text.is_empty() {
            self.streamed += text.len();
            let delta = json!({ "type": "text_delta", "text": text });
            self.stream(json!({ "type": "content_block_delta", "index": 0, "delta": delta })).await;
        }
    }

    async fn stream(&mut self, event: Value) {
        self.frame(&json!({ "type": "stream_event", "event": event })).await;
    }

    /// Read what the history file has more.
    async fn read(&mut self) {
        let read = || -> std::io::Result<Vec<u8>> {
            let mut file = std::fs::File::open(&self.history.path)?;
            file.seek(SeekFrom::Start(self.history.at))?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(bytes)
        };
        // Not there before the session's first message.
        let Ok(bytes) = read() else { return };
        self.history.at += bytes.len() as u64;
        self.rest.extend(bytes);
        while let Some(end) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            if let Ok(line) = serde_json::from_slice::<Value>(&line) {
                self.line(line).await;
            }
        }
    }

    async fn line(&mut self, mut line: Value) {
        if line["isSidechain"] == true {
            return;
        }
        if let Some(at) = self.queued.iter().position(|text| has_read(&line, text)) {
            self.queued.remove(at);
        }
        match line["type"].as_str() {
            Some("assistant") => {
                let message = &mut line["message"];
                let id = message["id"].as_str().unwrap_or_default().to_owned();
                self.usage.insert(id, message["usage"].clone());
                let blocks = message["content"].as_array().into_iter().flatten();
                let texts = blocks.filter(|block| block["type"] == "text");
                let length: usize = texts.filter_map(|b| b["text"].as_str()).map(str::len).sum();
                let known = self.streamed.min(length);
                self.streamed -= known;
                self.finished += length - known;
                message["id"] = MESSAGE.into();
            }
            Some("user") if line["isMeta"] != true => {
                let content = &line["message"]["content"];
                let first = content[0]["text"].as_str().or(content.as_str()).unwrap_or_default();
                self.stopped |= first.starts_with(INTERRUPTED);
            }
            _ => return,
        }
        self.frame(&line).await;
    }

    /// Have the turn read a frame. It does not say when it is over: the hooks do.
    async fn frame(&mut self, frame: &Value) {
        let mut actions = self.turn.push(Json::parse(&frame.to_string()).unwrap_or(Json::Null));
        actions.extend(self.turn.process());
        for action in actions {
            match action {
                ClaudeTurnAction::Chunk(text) => self.writer.chunk(&text).await,
                ClaudeTurnAction::Tool { event, .. } => self.writer.tool(&event).await,
                ClaudeTurnAction::BackgroundTasks(summary) => {
                    let summary = serde_json::from_str(&summary).unwrap_or_default();
                    let _ = self.links.events.send(Event::BackgroundTasks(summary));
                }
                _ => {}
            }
        }
    }

    /// All answers' usage, as one `result` has it.
    fn result(&self) -> Value {
        let mut usage = serde_json::Map::new();
        for one in self.usage.values() {
            for (name, count) in one.as_object().into_iter().flatten() {
                if let Some(count) = count.as_u64() {
                    let sum = usage.get(name).and_then(Value::as_u64).unwrap_or_default() + count;
                    usage.insert(name.clone(), sum.into());
                }
            }
        }
        let turns = self.usage.len();
        json!({ "type": "result", "subtype": "success", "usage": usage, "num_turns": turns })
    }

    async fn finish(mut self, end: End, reply: Reply) -> Reply {
        if matches!(end, End::Done) && !self.usage.is_empty() {
            let result = self.result();
            self.frame(&result).await;
        }
        for action in self.turn.teardown() {
            if let ClaudeTurnAction::BackgroundTasks(summary) = action {
                let summary = serde_json::from_str(&summary).unwrap_or_default();
                let _ = self.links.events.send(Event::BackgroundTasks(summary));
            }
        }
        let error = match end {
            End::Done => {
                // An empty chunk ends a reply.
                self.writer.chunk("").await;
                None
            }
            End::Stopped => {
                self.writer.settle_stopped();
                // In the terminal, if not here.
                self.links.cancel.cancel();
                Some(ABORTED.to_owned())
            }
            End::Failed(error) => {
                self.writer.settle_stopped();
                Some(error)
            }
        };
        let usage = self.turn.token_usage().map(|usage| usage.stringify());
        Reply {
            error,
            text: self.turn.response(),
            usage: usage.and_then(|usage| serde_json::from_str(&usage).ok()),
            user_message_event_id: self.turn.user_message_event_id().map(str::to_owned),
            ..reply
        }
    }
}
