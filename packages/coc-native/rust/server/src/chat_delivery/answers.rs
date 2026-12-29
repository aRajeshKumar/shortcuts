//! Posted-card answers use the same steering receipt and delivered prefix as
//! ordinary turns. A stored attempt is reconciled against the transcript after
//! a restart, before any queued answer task can claim it.

use coc_api_core::ask_user::{delivery_window, split_answers};
use coc_native_core::ralph::json::Js;
use coc_native_core::sqlite::{Database, Error};
use coc_native_core::store::process_ops::get_process_json;

use super::{head, ChatDelivery};
use crate::running_work::update;
use crate::turn_after::was_steered_already;
use crate::turn_prompt::{answers_text, GIVEN, GIVEN_TO};

const ATTEMPT: &str = "steeringAttempt";

/// Reconcile the durable receipt before selecting a delivery window. The
/// attempt names the window after its task's prefix; later answers stay outside it.
pub fn reconcile(record: &mut Js, turns: &Js) {
    let attempt = record.prop(ATTEMPT);
    let settled_reply = match turns {
        Js::Arr(turns) => turns.iter().any(|turn| match turn.prop("timeline") {
            Js::Arr(items) => items.iter().any(|item| {
                item.prop("type") == Js::str("steering")
                    && item.prop("steeringId") == attempt.prop("id")
                    && !item.prop("timelineIndex").is_nullish()
            }),
            _ => false,
        }),
        _ => false,
    };
    let accepted = was_steered_already(turns, &attempt) || settled_reply;
    settle_record(record, &attempt, accepted);
}

fn settle_record(record: &mut Js, attempt: &Js, accepted: bool) {
    if let (Js::Num(start), Js::Num(end)) = (attempt.prop("start"), attempt.prop("end")) {
        let (mut start, mut end) = (start as usize, end as usize);
        // used_answers can consume the owning task's prefix without the chat
        // lock. Its suffix still carries the attempt, now at index zero.
        if start > 0 && record.prop(GIVEN).is_nullish() {
            end = end.saturating_sub(start);
            start = 0;
        }
        remove_joined(record, start, end, accepted);
    }
    record.remove(ATTEMPT);
}

/// Called in a database transaction: finish against what remains now, never
/// against the record from before the provider took the answer.
pub(crate) fn finish_attempt(
    database: &Database,
    chat: &str,
    receipt: &str,
    accepted: bool,
) -> Result<(), Error> {
    let Some(chat_now) = head(database, chat)? else { return Ok(()) };
    let mut record = chat_now.prop("pendingAskUserAnswer");
    let attempt = record.prop(ATTEMPT);
    if attempt.prop("id") != Js::str(receipt) {
        return Ok(());
    }
    settle_record(&mut record, &attempt, accepted);
    update(database, chat, vec![("pendingAskUserAnswer", record)])
}

fn remove_joined(record: &mut Js, start: usize, end: usize, accepted: bool) {
    let Js::Arr(mut entries) = record.prop("answers") else { return };
    let given = match record.prop(GIVEN) {
        Js::Num(n) => (n as usize).min(entries.len()),
        _ => 0,
    };
    if start != given || end < start || end > entries.len() {
        return;
    }
    let (remove_start, remove_end) = split_answers(entries.len(), given, start, end, accepted);
    entries.drain(remove_start..remove_end);
    if entries.is_empty() {
        *record = Js::Undef;
    } else {
        record.set("answers", Js::Arr(entries));
    }
}

impl ChatDelivery {
    pub(crate) async fn try_answers_held(&self, chat: &str) {
        if let Err(error) = self.join_answers_held(chat).await {
            eprintln!("[coc-server] stored answers in chat {chat} did not join: {error}");
        }
    }

    /// Try the stored answers without starting a turn.
    pub async fn join_answers(&self, chat: &str) -> Result<(), String> {
        let _held = self.locks.hold(chat).await;
        self.join_answers_held(chat).await
    }

    /// The caller holds this chat's delivery lock. Failure to accept leaves the
    /// answers for their queued task, without blocking unrelated messages.
    pub(crate) async fn join_answers_held(&self, chat: &str) -> Result<(), String> {
        let Some(turns) = self.turns_of(chat) else { return Ok(()) };
        let Some(_) = turns.joinable(chat) else { return Ok(()) };
        let receipt = format!("answer-{}", uuid::Uuid::new_v4());
        let (own, attempt_id) = (chat.to_owned(), receipt.clone());
        let compacts = self.work_of(chat).compacts;
        let prepared = self
            .chats
            .transaction(move |database| {
                let Some(mut chat_now) = head(database, &own)? else { return Ok(None) };
                let mut record = chat_now.prop("pendingAskUserAnswer");
                if record.prop(ATTEMPT).truthy() {
                    let Some(text) = get_process_json(database, &own)? else { return Ok(None) };
                    let full = Js::parse(&text)
                        .ok_or_else(|| Error::InvalidColumn("chat record".into()))?;
                    reconcile(&mut record, &full.prop("conversationTurns"));
                    update(database, &own, vec![("pendingAskUserAnswer", record.clone())])?;
                    chat_now.set("pendingAskUserAnswer", record.clone());
                }
                let Js::Arr(entries) = record.prop("answers") else { return Ok(None) };
                let given = match record.prop(GIVEN) {
                    Js::Num(n) => Some(n as usize),
                    _ => None,
                };
                let (start, end) = delivery_window(entries.len(), given, false);
                let running = record.prop("canJoin") == Js::Bool(true)
                    && chat_now.prop("status") == Js::str("running")
                    && !super::person::compacting(&chat_now)
                    && !compacts;
                if !running || start == end {
                    return Ok(None);
                }
                let mut offered = record.clone();
                offered.set("answers", Js::Arr(entries[start..end].to_vec()));
                offered.remove(GIVEN);
                offered.remove(GIVEN_TO);
                record.set(
                    ATTEMPT,
                    Js::obj(vec![
                        ("id", Js::str(&attempt_id)),
                        ("start", Js::Num(start as f64)),
                        ("end", Js::Num(end as f64)),
                    ]),
                );
                update(database, &own, vec![("pendingAskUserAnswer", record)])?;
                Ok(Some((chat_now, offered)))
            })
            .await?;
        let Some((chat_now, offered)) = prepared else { return Ok(()) };
        let text = answers_text(offered)?;
        let waiting = Js::obj(vec![
            ("id", Js::str(&receipt)),
            ("relayRequestId", Js::str(&receipt)),
            ("content", Js::str(&text)),
        ]);
        let taken = self.steer(turns, &chat_now, &waiting, &receipt, &text).await?;
        let (own, attempt_id, accepted) = (chat.to_owned(), receipt.clone(), taken.is_some());
        self.chats
            .transaction(move |database| finish_attempt(database, &own, &attempt_id, accepted))
            .await?;
        if let (Some(node), Some(joined)) = (self.node.get(), taken) {
            super::tell_changed(node, chat).await;
            super::steer::tell_joined(node, chat, &joined, "immediate", Some(&receipt)).await;
        }
        Ok(())
    }
}
