//! Hands the finished runs of project threads, in sandboxes or project folders,
//! to the chats that started them.
//!
//! What the chat reads, when results are held and posted together, and their
//! receipts are core's `sandboxes::run_reports`. This reads the chat and puts the
//! results into it through [`ChatDelivery`]. Sandbox reports retry from their
//! link ledger; in-place project reports stay in a local ledger until delivered.
//!
//! A result that joins a running turn goes in with [`ChatDelivery::join`],
//! which knows the turn; one that no turn takes waits in the chat as usual.

use std::sync::{Arc, OnceLock};

use coc_native_core::dreams::now_millis;
use coc_native_core::llm_tools::{Host, HostFuture, ToolError, ToolResult};
use coc_native_core::processes::waiting_message::{Kind, Note};
use coc_native_core::ralph::json::Js;
use coc_native_core::sandboxes::run_reports::{self, Reporter};
use coc_native_core::sqlite::Error;
use coc_native_core::store::documents::Documents;
use coc_native_core::store::process_ops::get_process_head_json;
use coc_native_core::store::queue::get_open_task_row;
use coc_native_core::store::relay::user_turns;

use crate::chat_database::ChatDatabase;
use crate::chat_delivery::{ChatDelivery, Joining, Message, CANCELLED, STOPPED};
use crate::internal::{ChannelError, ErrorCode};
use crate::rpc::Upstream;

const LOCAL_REPORTS: &str = "local-project-thread-reports";
const RETRY_EVERY: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Clone)]
pub struct ThreadResults(Arc<Inner>);

struct Inner {
    chats: ChatDatabase,
    delivery: ChatDelivery,
    reporter: Reporter,
    node: OnceLock<Upstream>,
    offering: tokio::sync::Mutex<()>,
}

fn failed(error: ToolError) -> ChannelError {
    ChannelError::new(ErrorCode::Internal, error.message)
}

impl ThreadResults {
    pub fn new(chats: ChatDatabase, delivery: ChatDelivery) -> Self {
        let (reporter, node) = (Reporter::default(), OnceLock::new());
        Self(Arc::new(Inner {
            chats,
            delivery,
            reporter,
            node,
            offering: tokio::sync::Mutex::new(()),
        }))
    }

    /// The server has started.
    pub fn start(&self, node: Upstream) {
        if self.0.node.set(node).is_err() {
            return;
        }
        let results = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(RETRY_EVERY).await;
                if let Err(error) = results.retry_local().await {
                    eprintln!(
                        "[coc-server] retrying local project thread results failed: {}",
                        error.message
                    );
                }
            }
        });
    }

    /// The outcome of offering the finished run `report` to the chat that
    /// started its thread. `context` is the live `batching` and `nowMs`.
    pub async fn offer(&self, report: &Js, context: &Js) -> Result<Js, ChannelError> {
        self.0.reporter.report(report, context, &self.host()?).await.map_err(failed)
    }

    /// Persist an in-place project thread's result before offering it. It stays
    /// until delivered, so a failed offer or server restart tries it again.
    pub async fn offer_local(&self, report: &Js) -> Result<Js, ChannelError> {
        let project = report.prop("projectId").js_string();
        let id = run_reports::receipt(report);
        let text = report.stringify().ok_or_else(|| {
            ChannelError::new(ErrorCode::Internal, "the local thread report is empty")
        })?;
        let documents = self.documents()?;
        documents
            .put(&project, &id, &text, now_millis())
            .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
        self.offer_saved(&documents, &project, &id).await
    }

    /// Every run of this round was offered; `context` also lists the
    /// `running` chats, as pairs of their project and id.
    pub async fn end_round(&self, context: &Js) -> Result<(), ChannelError> {
        self.0.reporter.end_pass(context, &self.host()?).await.map_err(failed)
    }

    /// The threads whose results are held for `chat`.
    pub fn held_titles(&self, project: &str, chat: &str) -> Vec<String> {
        self.0.reporter.held_titles(project, chat)
    }

    /// The results held for `chat`, which reads them now.
    pub fn take(&self, project: &str, chat: &str) -> Vec<Js> {
        self.0.reporter.take(project, chat)
    }

    fn host(&self) -> Result<Chats<'_>, ChannelError> {
        let starting = || ChannelError::new(ErrorCode::Unavailable, "still starting");
        let node = self.0.node.get().ok_or_else(starting)?;
        Ok(Chats { chats: &self.0.chats, delivery: &self.0.delivery, node })
    }

    fn documents(&self) -> Result<Documents, ChannelError> {
        let database = self.0.chats.get().ok_or_else(|| {
            ChannelError::new(ErrorCode::Unavailable, "the chat database is not open")
        })?;
        Documents::new(database, LOCAL_REPORTS)
            .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))
    }

    async fn offer_saved(
        &self,
        documents: &Documents,
        project: &str,
        id: &str,
    ) -> Result<Js, ChannelError> {
        let _offering = self.0.offering.lock().await;
        let text = documents
            .get(project, id)
            .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
        let Some(text) = text else { return Ok(Js::obj(vec![("state", Js::str("reported"))])) };
        let Some(report) = Js::parse(&text) else {
            eprintln!("[coc-server] dropping unreadable local project thread result {id}");
            documents
                .delete(project, id)
                .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
            return Ok(Js::obj(vec![("state", Js::str("failed"))]));
        };
        let context = Js::obj(vec![
            ("nowMs", Js::Num(now_millis() as f64)),
            ("batching", Js::obj(vec![("enabled", Js::Bool(false))])),
        ]);
        let outcome = self.offer(&report, &context).await?;
        let state = outcome.prop("state");
        if state == Js::str("reported") || state == Js::str("failed") {
            if state == Js::str("failed") {
                eprintln!(
                    "[coc-server] dropping undeliverable local project thread result {id}: {}",
                    outcome.prop("reason").js_string()
                );
            }
            documents
                .delete(project, id)
                .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
        }
        Ok(outcome)
    }

    async fn retry_local(&self) -> Result<(), ChannelError> {
        let documents = self.documents()?;
        let projects = documents
            .list_workspace_ids()
            .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
        for project in projects {
            let records = documents
                .list(&project)
                .map_err(|error| ChannelError::new(ErrorCode::Internal, error.to_string()))?;
            for (id, _) in records {
                if let Err(error) = self.offer_saved(&documents, &project, &id).await {
                    eprintln!(
                        "[coc-server] local project thread result {id} still waits: {}",
                        error.message
                    );
                }
            }
        }
        Ok(())
    }
}

/// The chats as the reporter reads and writes them.
struct Chats<'a> {
    chats: &'a ChatDatabase,
    delivery: &'a ChatDelivery,
    node: &'a Upstream,
}

fn state(state: &str, reason: Option<&str>) -> Js {
    Js::obj(vec![("state", Js::str(state)), ("reason", Js::opt_str(reason))])
}

/// A result as a message to `chat`. The agent reads it as it reads a reply.
fn message<'a>(chat: &'a str, receipt: &'a str, text: &'a str) -> Message<'a> {
    let note = Note { receipt, text, model: None, source: Js::Undef, kind: Kind::Reply };
    Message { chat, note, name: None }
}

impl Chats<'_> {
    async fn parent(&self, chat: &str) -> Result<Js, String> {
        let id = chat.to_owned();
        let read = self.chats.transaction(move |database| {
            let head = get_process_head_json(database, &id, true)?;
            let Some(head) = head.as_deref().and_then(Js::parse) else { return Ok(None) };
            let turns = user_turns(database, &id, run_reports::receipt_prefix())?;
            Ok::<_, Error>(Some(run_reports::parent(&head, turns)))
        });
        let Some(parent) = read.await? else { return Ok(Js::Undef) };
        // A restart may have cut off the queue's part: the result is in the
        // chat, so the reporter counts it as delivered.
        for receipt in run_reports::waiting(&parent) {
            self.delivery.hand_on(self.node, &message(chat, &receipt, "")).await?;
        }
        Ok(parent)
    }

    async fn active_task(&self, chat: &str) -> Result<Js, String> {
        let id = chat.to_owned();
        let row = self.chats.transaction(move |database| get_open_task_row(database, &id)).await?;
        let text = |value| match value {
            Some(coc_native_core::sqlite::Value::Text(text)) => Js::Str(text),
            _ => Js::Undef,
        };
        Ok(row.map_or(Js::Undef, |mut row| {
            Js::obj(vec![
                ("status", text(row.remove("status"))),
                ("relayRequestId", text(row.remove("relay_request_id"))),
            ])
        }))
    }

    async fn deliver(
        &self,
        project: &str,
        chat: &str,
        receipt: &str,
        content: &str,
        steer: bool,
    ) -> Result<Js, String> {
        if steer {
            let joining =
                Joining { chat, workspace: project, receipt, text: content, from: Js::Undef };
            if self.delivery.join(self.node, &joining).await? {
                return Ok(state("delivered", None));
            }
        }
        let sent = self.delivery.hand_over(self.node, &message(chat, receipt, content)).await?;
        Ok(match sent {
            // Somebody took it out of the chat, so it did arrive.
            Ok(()) => state("delivered", None),
            Err(why) if why == CANCELLED => state("delivered", None),
            Err(why) if why == STOPPED => state("stopped", Some(&why)),
            Err(why) => state("rejected", Some(&why)),
        })
    }

    async fn run(&self, op: &str, args: Vec<Js>) -> Result<Js, String> {
        let text = |at: usize| args.get(at).map(Js::js_string).unwrap_or_default();
        match op {
            "parent" => self.parent(&text(1)).await,
            "activeTask" => self.active_task(&text(0)).await,
            "notice" => {
                let there = self.delivery.post(self.node, &text(1), &text(2), &text(3)).await?;
                Ok(state(if there { "delivered" } else { "deferred" }, None))
            }
            "deliver" => {
                let steer = args.get(4).is_some_and(Js::truthy);
                self.deliver(&text(0), &text(1), &text(2), &text(3), steer).await
            }
            other => Err(format!("unknown operation {other}")),
        }
    }
}

impl Host for Chats<'_> {
    fn call<'a>(&'a self, op: &'a str, args: Vec<Js>) -> HostFuture<'a> {
        Box::pin(async move { self.run(op, args).await.map_err(ToolError::new) as ToolResult })
    }
}
