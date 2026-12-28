//! The tasks that wait for a chat's current one (`upNext`). The rules are
//! core's `processes::up_next`; here they are kept with the chat, under its
//! lock, and started: a task leaves the list and becomes a message of its chat
//! in one step, so it runs once, whatever is restarted.
//!
//! [`ChatDelivery::go_on`] is called whenever a chat may have become idle:
//! after each of its tasks, after what a person does to it, and at the start.

use coc_native_core::attachments::remove_temp;
use coc_native_core::chat_tools::thread_resolve::ThreadResolveRequests;
use coc_native_core::dreams::{iso_from_millis, now_millis};
use coc_native_core::processes::relay_sender::is_orchestrator;
use coc_native_core::processes::up_next::{self, LastMessage, Step};
use coc_native_core::processes::waiting_message::{self, prompt, turn_receipt, Kind, Note};
use coc_native_core::ralph::json::Js;
use coc_native_core::sandboxes::chats::goes_on_by_itself;
use coc_native_core::sqlite::{Database, Error};
use coc_native_core::store::documents::Documents;
use coc_native_core::store::process::chats_with_up_next;
use coc_native_core::store::process_ops::update_process_json;
use coc_native_core::store::relay::{last_user_message, relay_turn_index};
use serde_json::json;

use super::steer::tell_joined;
use super::{
    head, is_busy, no_chat, tell_changed, waiting_messages, workspace, ChatDelivery, Message,
    COLLECTION, KEEP_MS,
};
use crate::rpc::Upstream;

/// A task that is not in the list any more.
const GONE: &str = "The task does not wait any more.";
const NO_LIST: &str = "A project chat has no list of tasks.";
/// A turn that ends, or an agent that can't be told anything while it works.
const NOT_TAKEN: &str = "The chat can't take the task into its running turn now. It still waits.";

/// What a person does to the list.
#[derive(Clone, Debug)]
pub enum Change {
    Remove(String),
    Edit {
        id: String,
        text: String,
    },
    /// Before another task, or to the end.
    Move {
        id: String,
        before: Option<String>,
    },
}

fn write(database: &Database, chat: &str, list: Js) -> Result<(), Error> {
    let list = if list.truthy() { list } else { Js::Null };
    let change = Js::obj(vec![(up_next::FIELD, list)]).to_json();
    update_process_json(database, chat, &change, &[up_next::FIELD.to_owned()]).map(drop)
}

/// Whether `chat` works, is about to, or waits for an answer.
fn is_working(database: &Database, chat: &Js) -> Result<bool, Error> {
    Ok(!waiting_messages(chat).is_empty() || goes_on_by_itself(chat) || is_busy(database, chat)?)
}

/// Take the next step of the list of `chat`; `now` starts the first task
/// whatever holds the list. Answers what the chat is to be told.
fn advance(database: &Database, chat: &Js, now: bool) -> Result<Vec<Js>, Error> {
    if !chat.prop(up_next::FIELD).truthy() || is_working(database, chat)? {
        return Ok(Vec::new());
    }
    let id = chat.prop("id").js_string();
    let mut list = up_next::list(chat);
    let last = last_user_message(database, &id)?;
    let last = last.as_ref().map_or(LastMessage::default(), |(index, receipt)| LastMessage {
        index: *index,
        receipt: receipt.as_deref(),
    });
    let step = up_next::step(&list, &chat.prop("status").js_string(), last);
    let step = if now && !up_next::tasks(&list).is_empty() { Step::Start } else { step };
    let at = iso_from_millis(now_millis());
    match step {
        Step::Start => {
            while let Some((rest, mut message)) = up_next::start(&list) {
                list = rest;
                // One that a running turn took just before the server ended.
                if relay_turn_index(database, &id, &turn_receipt(&message))?.is_some() {
                    continue;
                }
                message.set("createdAt", Js::str(at));
                write(database, &id, list)?;
                // It asked for that when it knew of no more work.
                ThreadResolveRequests::new(database.clone())?.cancel(&id)?;
                return Ok(vec![message]);
            }
            write(database, &id, Js::Null)?;
        }
        Step::Ask => {
            let receipt = format!("{}{}", up_next::ASK_PREFIX, uuid::Uuid::new_v4());
            let source =
                Js::obj(vec![("source", Js::str("wakeup")), ("wakeupId", Js::str(&*receipt))]);
            let note = Note {
                receipt: &receipt,
                text: up_next::ASK,
                model: None,
                source,
                kind: Kind::Timer,
            };
            let message = waiting_message::waiting(chat, &note, &at);
            write(database, &id, up_next::asked(&list, &receipt))?;
            return Ok(vec![message]);
        }
        Step::Hold(hold) if up_next::hold(&list) != Some(hold) => {
            write(database, &id, up_next::held(&list, hold))?;
        }
        Step::Clear => write(database, &id, Js::Null)?,
        Step::Hold(_) | Step::Keep => {}
    }
    Ok(Vec::new())
}

/// Note that the user stopped `chat`, whose stop is stored.
pub(crate) fn stopped(database: &Database, chat: &str) -> Result<(), Error> {
    let Some(chat) = head(database, chat)? else { return Ok(()) };
    let list = up_next::list(&chat);
    if !up_next::tasks(&list).is_empty() {
        let held = up_next::held(&list, up_next::Hold::Stopped);
        write(database, &chat.prop("id").js_string(), held)?;
    }
    Ok(())
}

/// The agent of `chat` closes its current task.
pub(crate) fn close(database: &Database, chat: &str, done: bool) -> Result<(), Error> {
    let Some(now) = head(database, chat)? else { return Ok(()) };
    let last = last_user_message(database, chat)?;
    let last = LastMessage { index: last.map_or(0, |(index, _)| index), receipt: None };
    write(database, chat, up_next::close(&up_next::list(&now), done, last))
}

impl ChatDelivery {
    /// Put a message of an agent, with its `files`, at the end of its chat's
    /// list. Answers whether it still waits; the inner error is why the chat
    /// does not get it.
    pub async fn add_task(
        &self,
        node: &Upstream,
        message: &Message<'_>,
        files: Js,
    ) -> Result<Result<bool, String>, String> {
        let note = message.note.clone();
        let (receipt, text, model) =
            (note.receipt.to_owned(), note.text.to_owned(), note.model.map(str::to_owned));
        let (source, kind) = (note.source, note.kind);
        let make = move |chat: &Js, at: &str| {
            let note =
                Note { receipt: &receipt, text: &text, model: model.as_deref(), source, kind };
            let mut task = waiting_message::waiting(chat, &note, at);
            waiting_message::add_files(&mut task, &files);
            task
        };
        self.list(node, message.chat, message.note.receipt, make).await
    }

    /// Put the task that `make` makes, whose id is `receipt`, at the end of the
    /// list of `chat`, once. Answers as [`Self::add_task`].
    pub(super) async fn list(
        &self,
        node: &Upstream,
        chat: &str,
        receipt: &str,
        make: impl FnOnce(&Js, &str) -> Js + Send + 'static,
    ) -> Result<Result<bool, String>, String> {
        let refused = {
            let _held = self.locks.hold(chat).await;
            // Every change of the queues is stored once this answers.
            self.stored_queues(node, chat).await?;
            let (chat, receipt) = (chat.to_owned(), receipt.to_owned());
            let stored = self.chats.transaction(move |database| {
                let Some(now) = head(database, &chat)? else { return Ok(Some(no_chat(&chat))) };
                if is_orchestrator(&now) {
                    return Ok(Some(NO_LIST.to_owned()));
                }
                let receipts = Documents::new(database.clone(), COLLECTION)?;
                let at = now_millis();
                receipts.delete_older_than(at - KEEP_MS)?;
                if receipts.get(&workspace(&now), &receipt)?.is_some() {
                    return Ok(None);
                }
                let task = make(&now, &iso_from_millis(at));
                let list = up_next::add(&up_next::list(&now), task, is_working(database, &now)?);
                write(database, &chat, list)?;
                receipts.put(
                    &workspace(&now),
                    &receipt,
                    &json!({ "chatId": chat }).to_string(),
                    at,
                )?;
                Ok(None)
            });
            stored.await?
        };
        if let Some(why) = refused {
            return Ok(Err(why));
        }
        tell_changed(node, chat).await;
        self.go_on(node, chat, false).await;
        let (chat, receipt) = (chat.to_owned(), receipt.to_owned());
        let waits = self.chats.transaction(move |database| {
            let now = head(database, &chat)?.unwrap_or(Js::Undef);
            Ok(up_next::take(&up_next::list(&now), &receipt).is_some())
        });
        Ok(Ok(waits.await?))
    }

    async fn stored_queues(&self, node: &Upstream, chat: &str) -> Result<(), String> {
        let id = chat.to_owned();
        let now = self.chats.transaction(move |database| head(database, &id)).await?;
        if let Some(now) = now {
            self.queue_of(node, &workspace(&now)).await?;
        }
        Ok(())
    }

    /// Start the next task of `chat`, or ask its agent about the current one,
    /// if the chat has a list and nothing to do. `now` starts the next one
    /// whatever holds the list. A failure is only logged: the list stays.
    pub async fn go_on(&self, node: &Upstream, chat: &str, now: bool) {
        if let Err(error) = self.try_go_on(node, chat, now).await {
            eprintln!("[coc-server] the tasks that wait in chat {chat} do not go on: {error}");
        }
    }

    async fn try_go_on(&self, node: &Upstream, chat: &str, now: bool) -> Result<(), String> {
        let id = chat.to_owned();
        let has_list = self.chats.transaction(move |database| {
            Ok(head(database, &id)?.is_some_and(|chat| chat.prop(up_next::FIELD).truthy()))
        });
        if !has_list.await? {
            return Ok(());
        }
        self.stored_queues(node, chat).await?;
        self.put_in(node, chat, now, move |database, chat| advance(database, chat, now)).await
    }

    /// [`Self::go_on`] for every chat, after a restart.
    pub async fn go_on_all(&self, node: &Upstream) {
        match self.chats.transaction(chats_with_up_next).await {
            Ok(chats) => {
                for chat in chats {
                    self.go_on(node, &chat, false).await;
                }
            }
            Err(error) => {
                eprintln!("[coc-server] cannot read the tasks that wait in chats: {error}")
            }
        }
    }

    /// Change the list of `chat` as its user says; the inner error is why not.
    pub async fn change_up_next(
        &self,
        node: &Upstream,
        chat: &str,
        change: Change,
    ) -> Result<Result<(), String>, String> {
        let changed = {
            let _held = self.locks.hold(chat).await;
            let id = chat.to_owned();
            let changed = self.chats.transaction(move |database| {
                let list = up_next::list(&head(database, &id)?.unwrap_or(Js::Undef));
                let (list, removed) = match change {
                    Change::Remove(task) => match up_next::take(&list, &task) {
                        Some((list, removed)) => (Some(list), removed),
                        None => (None, Js::Undef),
                    },
                    Change::Edit { id, text } => (up_next::edited(&list, &id, &text), Js::Undef),
                    Change::Move { id, before } => {
                        (up_next::moved(&list, &id, before.as_deref()), Js::Undef)
                    }
                };
                let Some(list) = list else { return Ok(None) };
                write(database, &id, list)?;
                Ok(Some(removed))
            });
            changed.await?
        };
        let Some(removed) = changed else { return Ok(Err(GONE.to_owned())) };
        if let Js::Str(dir) = removed.prop("imageTempDir") {
            let _ = tokio::task::spawn_blocking(move || remove_temp(&dir)).await;
        }
        tell_changed(node, chat).await;
        // Without tasks nothing holds the list.
        self.go_on(node, chat, false).await;
        Ok(Ok(()))
    }

    /// Give the task `id` of `chat` to the turn that runs; the inner error is
    /// why it still waits.
    pub async fn steer_up_next(
        &self,
        node: &Upstream,
        chat: &str,
        id: &str,
    ) -> Result<Result<(), String>, String> {
        let _held = self.locks.hold(chat).await;
        let read = {
            let chat = chat.to_owned();
            self.chats.transaction(move |database| head(database, &chat))
        };
        let chat_now = read.await?.unwrap_or(Js::Undef);
        let Some((_, mut task)) = up_next::take(&up_next::list(&chat_now), id) else {
            return Ok(Err(GONE.to_owned()));
        };
        let Some(turns) = self.turns_of(chat) else { return Ok(Err(NOT_TAKEN.to_owned())) };
        task.set("relayRequestId", Js::str(id));
        let text = prompt(&task).js_string();
        let Some(joined) = self.steer(turns, &chat_now, &task, id, &text).await? else {
            return Ok(Err(NOT_TAKEN.to_owned()));
        };
        let (own, task) = (chat.to_owned(), id.to_owned());
        let taken = self.chats.transaction(move |database| {
            let list = up_next::list(&head(database, &own)?.unwrap_or(Js::Undef));
            match up_next::take(&list, &task) {
                Some((list, _)) => write(database, &own, list),
                None => Ok(()),
            }
        });
        taken.await?;
        tell_changed(node, chat).await;
        tell_joined(node, chat, &joined, "immediate", Some(id)).await;
        Ok(Ok(()))
    }
}
