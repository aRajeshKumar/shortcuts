//! Replays `fixtures/store_replay/golden.json`: every database call the tests of
//! older releases' chat and queue store made, with its answer.
//!
//! Each file of those tests is one sequence of steps `[call, handle, args,
//! answer?]`, grouped by test. A handle is a number per open database or store.
//! `begin` and `end` enclose a transaction. A long repetition in a string is
//! stored as `\u0001<unit>\u0002<count>\u0001`.

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use coc_native_core::sqlite::process_reads::{self, ProcessFilter, RecentFilter};
use coc_native_core::sqlite::process_search::{self, SearchFilter};
use coc_native_core::sqlite::process_writes::{self, StreamingTurnInput};
use coc_native_core::sqlite::{Database, Error as SqliteError, Parameters, Row, Value as Cell};
use coc_native_core::store::process_index::{self, ReplyPreviews};
use coc_native_core::store::process_ops::{self, PendingMessageEdit};
use coc_native_core::store::tool_output::{self, CompactionBatch};
use coc_native_core::store::{
    conversation, domain, process, prompt_history, queue, queue_domain, relay, schema, task_group,
    task_group_domain, workspace,
};
use serde_json::{json, Map, Value};

type Answer = Result<Value, String>;

fn error(error: SqliteError) -> String {
    match (&error, error.extended_code()) {
        (_, Some(code)) => format!("[sqlite:{code}] {error}"),
        (SqliteError::SchemaTooOld(version), None) => {
            format!("[sqlite-schema:too-old:{version}] {error}")
        }
        (_, None) => error.to_string(),
    }
}

/// Writes out the stored repetitions, and integers as the numbers JavaScript has.
fn expand(value: &Value) -> Value {
    match value {
        Value::String(text) if text.contains('\u{1}') => {
            let mut out = String::new();
            for (index, part) in text.split('\u{1}').enumerate() {
                match part.split_once('\u{2}') {
                    Some((unit, count)) if index % 2 == 1 => {
                        out.push_str(&unit.repeat(count.parse().unwrap()));
                    }
                    _ => out.push_str(part),
                }
            }
            Value::String(out)
        }
        Value::Number(number) => json!(number.as_f64().unwrap()),
        Value::Array(items) => items.iter().map(expand).collect(),
        Value::Object(fields) => {
            Value::Object(fields.iter().map(|(key, value)| (key.clone(), expand(value))).collect())
        }
        other => other.clone(),
    }
}

/// A search answer with each hit's `rank` to 12 significant digits: the rank is
/// FTS5's bm25 score, a float whose last digit differs between machines (the
/// recording was made on Linux; an arm64 Mac answers -0.4768962465416814 for
/// its -0.4768962465416815). The order of the hits and everything else stay exact.
fn ranks_rounded(mut answer: Value) -> Value {
    if let Some(hits) = answer.get_mut("results").and_then(Value::as_array_mut) {
        for hit in hits {
            if let Some(rank) = hit.get("rank").and_then(Value::as_f64) {
                hit["rank"] = json!(format!("{rank:.11e}").parse::<f64>().unwrap());
            }
        }
    }
    answer
}

fn cell(value: &Value) -> Cell {
    match value {
        Value::Null => Cell::Null,
        Value::Number(number) => match number.as_f64().unwrap() {
            whole if whole.fract() == 0.0 => Cell::Integer(whole as i64),
            real => Cell::Real(real),
        },
        Value::String(text) => Cell::Text(text.clone()),
        other => panic!("no SQLite value: {other}"),
    }
}

fn row(row: Row) -> Value {
    let field = |value| match value {
        Cell::Null => Value::Null,
        Cell::Integer(value) => json!(value),
        Cell::Real(value) => json!(value),
        Cell::Text(value) => json!(value),
        Cell::Blob(value) => json!({ "bytes": value }),
    };
    Value::Object(row.into_iter().map(|(name, value)| (name, field(value))).collect())
}

fn rows(found: Vec<Row>) -> Value {
    found.into_iter().map(row).collect()
}

/// One call's arguments; a missing one is `null`.
struct Args<'a>(&'a [Value]);

impl Args<'_> {
    fn get(&self, index: usize) -> &Value {
        self.0.get(index).unwrap_or(&Value::Null)
    }
    fn text(&self, index: usize) -> &str {
        self.get(index).as_str().unwrap()
    }
    fn maybe(&self, index: usize) -> Option<&str> {
        self.get(index).as_str()
    }
    fn whole(&self, index: usize) -> i64 {
        self.count(index).unwrap()
    }
    fn count(&self, index: usize) -> Option<i64> {
        self.get(index).as_f64().map(|number| number as i64)
    }
    fn flag(&self, index: usize) -> bool {
        self.get(index).as_bool().unwrap_or(false)
    }
    fn texts(&self, index: usize) -> Vec<String> {
        strings(self.get(index)).unwrap_or_default()
    }
}

fn strings(value: &Value) -> Option<Vec<String>> {
    let items = value.as_array()?;
    Some(items.iter().map(|item| item.as_str().unwrap().to_owned()).collect())
}

fn field(value: &Value, name: &str) -> Option<String> {
    value[name].as_str().map(str::to_owned)
}

fn whole(value: &Value) -> Option<i64> {
    value.as_f64().map(|number| number as i64)
}

fn process_filter(value: &Value) -> ProcessFilter {
    ProcessFilter {
        workspace_id: field(value, "workspaceId"),
        also_workspaces: Vec::new(),
        parent_process_id: field(value, "parentProcessId"),
        statuses: strings(&value["statuses"]),
        process_type: field(value, "processType"),
        ids: strings(&value["ids"]),
        since: field(value, "since"),
        until: field(value, "until"),
        limit: whole(&value["limit"]),
        offset: whole(&value["offset"]),
        exclude_conversation: value["excludeConversation"].as_bool().unwrap_or(false),
        archived: value["archived"].as_bool(),
    }
}

fn recent_filter(value: &Value) -> RecentFilter {
    RecentFilter {
        workspace_id: field(value, "workspaceId"),
        since: field(value, "since"),
        until: field(value, "until"),
        exclude_process_id: field(value, "excludeProcessId"),
        limit: whole(&value["limit"]).unwrap_or(10).clamp(1, 100),
        offset: whole(&value["offset"]).unwrap_or(0).max(0),
        include_archived: value["includeArchived"].as_bool().unwrap_or(false),
    }
}

fn search_filter(value: &Value) -> SearchFilter {
    SearchFilter {
        workspace_id: field(value, "workspaceId"),
        statuses: strings(&value["statuses"]).unwrap_or_default(),
        process_type: field(value, "processType"),
        since: field(value, "since"),
        until: field(value, "until"),
        limit: whole(&value["limit"]).unwrap_or(50),
        offset: whole(&value["offset"]).unwrap_or(0),
        include_archived: value["includeArchived"].as_bool().unwrap_or(false),
        earlier_in: field(value, "earlierIn"),
    }
}

fn batch(batch: CompactionBatch) -> Value {
    json!({
        "scanned": batch.scanned, "rewritten": batch.rewritten, "lastId": batch.last_id,
        "bytesBefore": batch.bytes_before, "bytesAfter": batch.bytes_after,
    })
}

/// `null` for a call that answers nothing.
fn none(_: ()) -> Value {
    Value::Null
}

fn call(db: &Database, previews: &Arc<ReplyPreviews>, name: &str, args: &Args) -> Answer {
    let a = args;
    let parameters = || {
        let values: Vec<Cell> = a.get(1).as_array().into_iter().flatten().map(cell).collect();
        match strings(a.get(2)) {
            Some(names) => Parameters::Named(names.into_iter().zip(values).collect()),
            None if values.is_empty() => Parameters::None,
            None => Parameters::Positional(values),
        }
    };
    let answer = match name {
        "initializeProcessDatabase" => schema::initialize(db).map(none),
        "db.exec" => db.exec(a.text(0)).map(none),
        "db.pragma" => db.pragma(a.text(0)).map(rows),
        "db.close" => db.close().map(none),
        "db.searchConversations" => {
            process_search::search_conversations(db, a.text(0), &search_filter(a.get(1))).map(
                |page| {
                    let hits = page.results.into_iter().map(|hit| {
                        json!({
                            "processId": hit.process_id, "turnIndex": hit.turn_index,
                            "role": hit.role, "snippet": hit.snippet, "rank": hit.rank,
                            "processTitle": hit.process_title,
                            "promptPreview": hit.prompt_preview,
                            "processStatus": hit.process_status,
                            "processType": hit.process_type, "workspaceId": hit.workspace_id,
                            "startTime": hit.start_time, "timestamp": hit.timestamp,
                        })
                    });
                    json!({ "total": page.total, "results": hits.collect::<Value>() })
                },
            )
        }
        "db.getAllProcessesJson" => {
            process_reads::get_all_processes_json(db, &process_filter(a.get(0))).map(Value::from)
        }
        "db.getConversationTurnsJson" => {
            process_reads::get_conversation_turns_json(db, a.text(0)).map(Value::from)
        }
        "db.upsertStreamingTurn" | "upsertStreamingTurnJson" => {
            let timeline = a.text(3);
            let timeline = match name {
                "db.upsertStreamingTurn" => timeline.to_owned(),
                _ => domain::timeline_column(timeline).map_err(error)?,
            };
            let input = StreamingTurnInput {
                process_id: a.text(0).into(),
                content: a.text(1).into(),
                streaming: a.flag(2),
                timeline,
                timestamp: a.text(4).into(),
            };
            process_writes::upsert_streaming_turn(db, &input).map(none)
        }
        "sql.run" => db.prepare(a.text(0)).run(&parameters()).map(
            |done| json!({ "changes": done.changes, "lastInsertRowid": done.last_insert_rowid }),
        ),
        "sql.get" => {
            db.prepare(a.text(0)).get(&parameters()).map(|found| found.map_or(Value::Null, row))
        }
        "sql.all" => db.prepare(a.text(0)).all(&parameters()).map(rows),

        "getProcessRow" => {
            process::get_process_row(db, a.text(0)).map(|found| found.map_or(Value::Null, row))
        }
        "getProcessHistory" => process::get_process_history(
            db,
            a.text(0),
            a.maybe(1),
            a.whole(2),
            a.count(3),
            a.flag(4),
        )
        .map(|page| {
            page.map_or(Value::Null, |page| {
                json!({
                    "process": row(page.process), "turns": rows(page.turns),
                    "totalTurns": page.total_turns, "hasMore": page.has_more,
                })
            })
        }),
        "getSdkSessionIds" => process::get_sdk_session_ids(db, a.text(0)).map(Value::from),
        "getPendingAskUserCounts" => {
            process::get_pending_ask_user_counts(db, &a.texts(0)).map(|counts| {
                counts
                    .into_iter()
                    .map(|(id, count)| json!({ "processId": id, "count": count }))
                    .collect()
            })
        }
        "countProcesses" => {
            process::count_processes(db, &process_filter(a.get(0))).map(Value::from)
        }
        "getProcessIds" => process::get_process_ids(db, &process_filter(a.get(0))).map(Value::from),
        // One write stops after a time limit, so a slow machine needs several.
        "clearProcessesWithIds" => {
            let filter = process_filter(a.get(0));
            let write = || match process::clear_processes_with_ids(db, &filter) {
                Ok(ids) if ids.is_empty() => None,
                ids => Some(ids),
            };
            std::iter::from_fn(write).collect::<Result<Vec<_>, _>>().map(|ids| json!(ids.concat()))
        }
        "deleteProcess" => process::delete_process(db, a.text(0)).map(|n| json!(n)),
        "setProcessPinned" => {
            process::set_process_pinned(db, a.text(0), a.maybe(1)).map(|n| json!(n))
        }
        "setPinOrder" => {
            let entries: Vec<_> = a
                .get(1)
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| (field(entry, "id").unwrap(), field(entry, "pinnedAt").unwrap()))
                .collect();
            process::set_pin_order(db, a.text(0), &entries).map(Value::from)
        }
        "setProcessesArchived" => {
            process::set_processes_archived(db, &a.texts(0), a.flag(1)).map(|n| json!(n))
        }
        "setTurnDeleted" => {
            process::set_turn_deleted(db, a.text(0), a.whole(1), a.maybe(2)).map(|n| json!(n))
        }
        "hardDeleteTurn" => process::hard_delete_turn(db, a.text(0), a.whole(1)).map(|n| json!(n)),
        "setTurnPinned" => {
            process::set_turn_pinned(db, a.text(0), a.whole(1), a.maybe(2)).map(|n| json!(n))
        }
        "setTurnArchived" => {
            process::set_turn_archived(db, a.text(0), a.whole(1), a.flag(2)).map(|n| json!(n))
        }
        "updateTurnContent" => {
            process::update_turn_content(db, a.text(0), a.whole(1), a.text(2)).map(|n| json!(n))
        }
        "updateUserTurnField" => {
            process::update_user_turn_field(db, a.text(0), a.whole(1), a.text(2), a.text(3))
                .map(|n| json!(n))
        }
        "getSeenMap" => process::get_seen_map(db, a.text(0)).map(|seen| {
            seen.into_iter().map(|(id, at)| json!({ "processId": id, "seenAt": at })).collect()
        }),
        "markSeen" => {
            let entries: Vec<_> = a
                .get(0)
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| (field(entry, "processId").unwrap(), field(entry, "seenAt")))
                .collect();
            process::mark_seen(db, &entries).map(none)
        }
        "getUnseenCount" => process::get_unseen_count(db, a.text(0)).map(|n| json!(n)),

        "claimTurnIndex" => {
            conversation::claim_turn_index(db, a.text(0), a.flag(1)).map(|n| json!(n))
        }
        "touchProcess" => {
            conversation::touch_process(db, a.text(0), a.text(1), a.maybe(2)).map(|n| json!(n))
        }

        "removeWorkspace" => workspace::remove_workspace(db, a.text(0)).map(|n| json!(n)),
        "clearWorkspaces" => workspace::clear_workspaces(db).map(|n| json!(n)),
        "renameWorkspaceId" => {
            workspace::rename_workspace_id(db, a.text(0), a.text(1)).map(Value::from)
        }
        "storageCounts" => workspace::storage_counts(db).map(
            |(processes, workspaces)| json!({ "processes": processes, "workspaces": workspaces }),
        ),

        "recentUserPrompts" => {
            prompt_history::recent_user_prompts(db, a.text(0), a.whole(1)).map(Value::from)
        }
        "promptCompletion" => {
            let shortest = a.get(1).as_f64().unwrap();
            prompt_history::best_completion(db, a.text(0), shortest).map(|found| {
                found.map_or(Value::Null, |c| json!({ "text": c.text, "source": c.source }))
            })
        }
        "promptAutocompleteContextJson" => {
            let options = a.get(1);
            let options = prompt_history::AutocompleteOptions {
                workspace_id: field(options, "workspaceId"),
                process_id: field(options, "processId"),
                limit: options["limit"].as_f64(),
                include_global_history: options["includeGlobalHistory"].as_bool().unwrap_or(false),
            };
            prompt_history::autocomplete_context(db, a.text(0), &options)
                .map(|context| context.to_json().into())
        }

        "getProcessOwnerRow" => {
            relay::get_process_owner_row(db, a.text(0)).map(|found| found.map_or(Value::Null, row))
        }
        "hasRelayRequestAdmission" => {
            relay::has_relay_request_admission(db, a.text(0), a.text(1)).map(Value::from)
        }
        "hasRelayReceiptTurn" => {
            relay::has_relay_receipt_turn(db, a.text(0), a.text(1)).map(Value::from)
        }
        "getRelayRequestProjection" => {
            relay::get_relay_request_projection(db, a.text(0), a.text(1)).map(|found| {
                let failure = found.failure.map(|failure| {
                    json!({
                        "interrupted": failure.interrupted, "content": failure.content,
                        "interruptionReason": failure.interruption_reason,
                    })
                });
                json!({
                    "found": found.found, "pending": found.pending, "closed": found.closed,
                    "answer": found.answer, "failure": failure,
                })
            })
        }

        "compactTurnToolOutput" => {
            tool_output::compact_turn_batch(db, a.whole(0), a.whole(1)).map(batch)
        }
        "compactProcessResults" => {
            tool_output::compact_result_batch(db, a.whole(0), a.whole(1)).map(batch)
        }

        "getProcessJsonAsync" => process_ops::get_process_json(db, a.text(0)).map(Value::from),
        "getProcessHeadJson" => {
            process_ops::get_process_head_json(db, a.text(0), a.flag(1)).map(Value::from)
        }
        "getProcessBySdkSessionIdJson" => {
            process_ops::get_process_by_sdk_session_id_json(db, a.text(0)).map(Value::from)
        }
        "getProcessHistoryJsonAsync" => process_ops::get_process_history_json(
            db,
            a.text(0),
            a.maybe(1),
            a.whole(2),
            a.count(3),
            a.flag(4),
        )
        .map(Value::from),
        "getTurnsJson" => process_ops::get_turns_json(db, a.text(0)).map(Value::from),
        "getPinnedTurnsJson" => process_ops::get_pinned_turns_json(db, a.text(0)).map(Value::from),
        "getConversationTurnsJsonAsync" => {
            process_ops::get_conversation_turns_json(db, a.text(0)).map(Value::from)
        }
        "truncateConversationJson" => {
            process_ops::truncate_conversation_json(db, a.text(0), a.whole(1)).map(Value::from)
        }
        "appendPendingMessageJson" => {
            let edit = PendingMessageEdit::Append(a.text(1));
            process_ops::edit_pending_messages(db, a.text(0), edit).map(Value::from)
        }
        "removePendingMessageJson" => {
            let edit = PendingMessageEdit::Remove(a.text(1));
            process_ops::edit_pending_messages(db, a.text(0), edit).map(Value::from)
        }
        "getProcessSummariesJson" => {
            let last_output: HashMap<String, String> = a
                .get(1)
                .as_object()
                .into_iter()
                .flatten()
                .map(|(id, text)| (id.clone(), text.as_str().unwrap().to_owned()))
                .collect();
            process_index::summaries_json(db, previews, &process_filter(a.get(0)), &last_output)
                .map(Value::from)
        }
        "listRecentProcessesJson" => {
            process_index::recent_json(db, &recent_filter(a.get(0))).map(Value::from)
        }
        "getPinnedProcessesJson" => process_index::pinned_json(db, a.text(0)).map(Value::from),
        "processHeadsJson" => {
            process_index::heads_json(db, a.text(0), &a.texts(1)).map(Value::from)
        }
        "nextTurnIndex" => process_index::next_turn_index(db, a.text(0)).map(|n| json!(n)),
        "getAllProcessesJsonAsync" => {
            process_ops::get_all_processes_json(db, &process_filter(a.get(0)), a.flag(1))
                .map(Value::from)
        }
        "insertProcessJson" => process_ops::insert_process_json(db, a.text(0), a.text(1)).map(none),
        "insertTurnJson" => process_ops::insert_turn_json(db, a.text(0), a.text(1)).map(none),
        "updateProcessJson" => match a.maybe(3) {
            Some(from) => {
                process_ops::change_process_json(db, a.text(0), a.text(1), &a.texts(2), from)
            }
            None => process_ops::update_process_json(db, a.text(0), a.text(1), &a.texts(2)),
        }
        .map(Value::from),
        "getWorkspacesJson" => process_ops::get_workspaces_json(db).map(Value::from),
        "registerWorkspaceJson" => process_ops::register_workspace_json(db, a.text(0)).map(none),
        "updateWorkspaceJson" => {
            process_ops::update_workspace_json(db, a.text(0), a.text(1), &a.texts(2))
                .map(Value::from)
        }
        "forkProcessJson" => {
            let options = process_ops::ForkOptions {
                workspace_id: field(a.get(3), "workspaceId"),
                working_directory: field(a.get(3), "workingDirectory"),
                keep_title: a.get(3)["keepTitle"].as_bool().unwrap_or(false),
            };
            process_ops::fork_process(db, a.text(0), a.text(1), a.count(2), &options, a.text(4))
                .map(Value::from)
        }
        "resetConversation" => {
            let start = a.get(1).is_object().then(|| process_ops::ResetStart {
                provider: field(a.get(1), "provider").unwrap(),
                model: field(a.get(1), "model"),
                reasoning_effort: field(a.get(1), "reasoningEffort"),
            });
            process_ops::reset_conversation(db, a.text(0), start.as_ref()).map(Value::from)
        }
        "repairInjectedPromptPreviews" => {
            process_ops::repair_injected_prompt_previews(db).map(|n| json!(n))
        }

        "queue.upsertQueueTaskJson" => {
            queue_domain::upsert_queue_task_json(db, a.text(0), a.get(1).as_f64()).map(none)
        }
        "queue.upsertQueueItemJson" => {
            queue_domain::upsert_queue_item_json(db, a.text(0), a.text(1), a.get(2).as_f64())
                .map(none)
        }
        "queue.removeQueueTask" => queue::remove_queue_task(db, a.text(0)).map(|n| json!(n)),
        "queue.getQueueTasksJson" => {
            queue_domain::get_queue_tasks_json(db, a.maybe(0), &a.texts(1)).map(Value::from)
        }
        "queue.getQueueItemsJson" => {
            queue_domain::get_queue_items_json(db, a.maybe(0), &a.texts(1)).map(Value::from)
        }
        "queue.clearQueueTasks" => queue::clear_queue_tasks(db, a.maybe(0)).map(|n| json!(n)),
        "queue.getQueueRepoStateJson" => {
            queue_domain::get_queue_repo_state_json(db, a.text(0)).map(Value::from)
        }
        "queue.getAllQueueRepoStatesJson" => {
            queue_domain::get_all_queue_repo_states_json(db).map(Value::from)
        }
        "queue.setQueueRepoState" => {
            queue::set_queue_repo_state(db, a.text(0), a.flag(1), a.maybe(2)).map(none)
        }
        "queue.setQueueControlState" => {
            let state = a.get(1);
            let state = queue::QueueControlState {
                queue_paused: state["queuePaused"].as_bool().unwrap(),
                queue_paused_until: cell(&state["queuePausedUntil"]),
                autopilot_paused: state["autopilotPaused"].as_bool().unwrap(),
                autopilot_paused_until: cell(&state["autopilotPausedUntil"]),
                task_delay_minutes: cell(&state["taskDelayMinutes"]),
                autopilot_task_delay_minutes: cell(&state["autopilotTaskDelayMinutes"]),
            };
            queue::set_queue_control_state(db, a.text(0), &state).map(none)
        }
        "queue.removeQueueRepoState" => {
            queue::remove_queue_repo_state(db, a.text(0)).map(|n| json!(n))
        }

        "groups.upsertGroupJson" => {
            task_group_domain::upsert_group_json(db, a.text(0)).map(Value::from)
        }
        "groups.linkChild" => {
            let link = task_group::ChildLink {
                role: field(a.get(2), "role").unwrap(),
                task_id: field(a.get(2), "taskId"),
                process_id: field(a.get(2), "processId"),
                item_key: field(a.get(2), "itemKey"),
                member_index: whole(&a.get(2)["memberIndex"]),
                linked_at: field(a.get(2), "linkedAt").unwrap_or_else(task_group_domain::now_iso),
            };
            task_group::link_child(db, a.text(0), a.text(1), &link).map(none)
        }
        other => panic!("unknown call {other}"),
    };
    answer.map_err(error)
}

type Handle = (Database, Arc<ReplyPreviews>);

/// The temporary folder in a recorded text; written with `/` on every system.
const FOLDER: &str = "<TMP>";

struct Replay<'a> {
    folder: &'a str,
    handles: HashMap<i64, Handle>,
    failures: Vec<String>,
}

fn drop_nulls(value: Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .filter(|(_, value)| !value.is_null())
                .map(|(key, value)| (key, drop_nulls(value)))
                .collect::<Map<_, _>>(),
        ),
        Value::Array(items) => items.into_iter().map(drop_nulls).collect(),
        other => other,
    }
}

impl Replay<'_> {
    /// Runs steps up to the `end` of the enclosing transaction; answers the
    /// error it ended with.
    fn run<'s>(
        &mut self,
        steps: &mut impl Iterator<Item = (&'s str, &'s Value)>,
    ) -> Option<String> {
        while let Some((test, step)) = steps.next() {
            let (name, me) = (step[0].as_str().unwrap(), step[1].as_i64().unwrap());
            let expected = expand(&step[3]);
            let failed = expected["error"].as_str().map(str::to_owned);
            if name == "end" {
                return failed;
            }
            if name == "begin" {
                let database = self.handles[&me].0.clone();
                // A failing transaction rolls back when its body answers an error.
                let _ = database.transaction_with(|| self.run(steps).map_or(Ok(()), Err));
                continue;
            }
            let args = expand(&step[2]);
            let args = args.as_array().unwrap();
            if let Some(kind) = name.strip_prefix("new ") {
                let handle = match kind {
                    "NativeDatabase" => {
                        let file = args[0].as_str().unwrap().replace(FOLDER, self.folder);
                        fs::create_dir_all(Path::new(&file).parent().unwrap()).unwrap();
                        let readonly = args.get(1).is_some_and(|o| o["readonly"] == json!(true));
                        Database::open(file, readonly).unwrap()
                    }
                    _ => self.handles[&(args[0]["$ref"].as_f64().unwrap() as i64)].0.clone(),
                };
                self.handles.insert(me, (handle, Arc::default()));
                continue;
            }
            let args: Vec<Value> = args
                .iter()
                .map(|arg| match arg.as_str() {
                    Some(text) => text.replace(FOLDER, self.folder).into(),
                    None => arg.clone(),
                })
                .collect();
            let (handle, args) = match name {
                "initializeProcessDatabase" => (args[0]["$ref"].as_f64().unwrap() as i64, &[][..]),
                _ => (me, &args[..]),
            };
            let (database, previews) = &self.handles[&handle];
            let answer = match call(database, previews, name, &Args(args)) {
                Ok(value) => expand(&drop_nulls(value)),
                Err(message) => json!({ "error": message }),
            };
            let (answer, expected) = match name {
                "db.searchConversations" => {
                    (ranks_rounded(answer), ranks_rounded(expected.clone()))
                }
                _ => (answer, expected.clone()),
            };
            if answer != drop_nulls(expected.clone()) {
                self.failures.push(format!("{test}: {name}\n  was {answer}\n  not {expected}"));
            }
        }
        None
    }
}

/// Replays one file's steps with its databases in `folder`; answers the
/// differences.
fn replay(file: &str, tests: &Value, folder: &Path) -> Vec<String> {
    let folder = folder.to_str().unwrap().replace('\\', "/");
    let mut replay = Replay { folder: &folder, handles: HashMap::new(), failures: Vec::new() };
    let mut steps = tests.as_array().unwrap().iter().flat_map(|test| {
        let steps = test[1].as_array().unwrap().iter();
        steps.map(|step| (test[0].as_str().unwrap(), step))
    });
    replay.run(&mut steps);
    replay.failures.into_iter().map(|failure| format!("{file} > {failure}")).collect()
}

#[test]
fn answers_what_the_typescript_store_was_told() {
    let golden: Value =
        serde_json::from_str(include_str!("fixtures/store_replay/golden.json")).unwrap();
    let folder = tempfile::tempdir().unwrap();
    let files: Vec<_> = golden.as_object().unwrap().iter().enumerate().collect();
    // About 500 databases are made, which is mostly waiting for the disk.
    let failures: Vec<String> = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..8)
            .map(|thread| {
                let (files, folder) = (&files, folder.path());
                scope.spawn(move || {
                    let mine = files.iter().skip(thread).step_by(8);
                    mine.flat_map(|(index, (file, tests))| {
                        replay(file, tests, &folder.join(index.to_string()))
                    })
                    .collect::<Vec<_>>()
                })
            })
            .collect();
        threads.into_iter().flat_map(|thread| thread.join().unwrap()).collect()
    });
    let shown: Vec<String> =
        failures.iter().take(20).map(|text| text.chars().take(1500).collect()).collect();
    assert!(failures.is_empty(), "{} differ:\n{}", failures.len(), shown.join("\n"));
}

#[test]
fn streaming_writes_at_once_leave_one_turn() {
    let folder = tempfile::tempdir().unwrap();
    let db = Database::open(folder.path().join("chats.db"), false).unwrap();
    schema::initialize(&db).unwrap();
    let chat = json!({
        "id": "chat", "type": "ai", "promptPreview": "hi", "fullPrompt": "hi",
        "status": "running", "startTime": "2026-01-01T00:00:00.000Z",
    });
    process_ops::insert_process_json(&db, &chat.to_string(), "[]").unwrap();
    std::thread::scope(|scope| {
        for index in 0..20 {
            let db = &db;
            scope.spawn(move || {
                let input = StreamingTurnInput {
                    process_id: "chat".into(),
                    content: format!("content-{index}"),
                    streaming: true,
                    timeline: domain::timeline_column("[]").unwrap(),
                    timestamp: "2026-01-01T00:00:01.000Z".into(),
                };
                process_writes::upsert_streaming_turn(db, &input).unwrap();
            });
        }
    });
    let turns: Value =
        serde_json::from_str(&process_ops::get_turns_json(&db, "chat").unwrap()).unwrap();
    let turns = turns.as_array().unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0]["streaming"], json!(true));
    assert!(turns[0]["content"].as_str().unwrap().starts_with("content-"));
}
