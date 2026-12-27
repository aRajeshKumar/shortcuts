//! N-API binding for what the Teams and WhatsApp bridges save and remember
//! (`core::messaging`): selections, bindings, request receipts, the notice
//! ledger, the Teams connection history and waiting images.
//! `src/messaging-state.ts` wraps it. Every call is synchronous.

use coc_native_core::messaging::attempts::TeamsAttempts;
use coc_native_core::messaging::job_ledger;
use coc_native_core::messaging::pending_images::{self, Added, Context, Refusal, Target};
use coc_native_core::messaging::whatsapp_state::{self};
use napi::{Error, Result, Status};
use napi_derive::napi;

use crate::sqlite::{to_napi_error, NativeDatabaseHandle};

fn failure(message: String) -> Error {
    Error::new(Status::GenericFailure, message)
}

// ── WhatsApp ────────────────────────────────────────────────────────────────

/// A workspace's WhatsApp request receipts as JSON text, checked.
#[napi]
pub fn read_whats_app_receipts(file: String, workspace_id: String) -> Result<String> {
    whatsapp_state::read_receipts(&file, &workspace_id).map_err(failure)
}

// ── Teams ───────────────────────────────────────────────────────────────────

/// The Teams connection history over a shared `NativeDatabaseHandle`. Times
/// are epoch milliseconds.
#[napi]
pub struct NativeTeamsAttempts {
    attempts: TeamsAttempts,
}

#[napi]
impl NativeTeamsAttempts {
    #[napi(constructor)]
    pub fn new(database: &NativeDatabaseHandle, now: f64) -> Result<Self> {
        let attempts =
            TeamsAttempts::open(database.database.clone(), now as i64).map_err(to_napi_error)?;
        Ok(Self { attempts })
    }

    /// The attempts as JSON text, newest first.
    #[napi]
    pub fn list(&mut self, now: f64) -> Result<String> {
        self.attempts.list(now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn start(&mut self, now: f64) -> Result<String> {
        self.attempts.start(now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn phase(&mut self, id: String, stage: String, now: f64) -> Result<()> {
        self.attempts.phase(&id, &stage, now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn finish(
        &mut self,
        id: String,
        result: String,
        category: Option<String>,
        now: f64,
    ) -> Result<()> {
        self.attempts.finish(&id, &result, category.as_deref(), now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn poll(&mut self, id: String, succeeded: bool, now: f64) -> Result<()> {
        self.attempts.poll(&id, succeeded, now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn send(&mut self, id: String, accepted: bool, now: f64) -> Result<()> {
        self.attempts.send(&id, accepted, now as i64).map_err(to_napi_error)
    }

    #[napi]
    pub fn event(
        &mut self,
        id: String,
        event: String,
        reason: Option<String>,
        now: f64,
    ) -> Result<()> {
        self.attempts.event(&id, &event, reason.as_deref(), now as i64).map_err(to_napi_error)
    }
}

// ── Notices ─────────────────────────────────────────────────────────────────

/// A workspace's notice ledger as JSON text, checked; imports the Teams rows
/// of `archived_file` when there is no `file` yet.
#[napi]
pub fn read_job_notice_ledger(
    file: String,
    archived_file: String,
    workspace_id: String,
) -> Result<String> {
    job_ledger::read_ledger(&file, &archived_file, &workspace_id).map_err(failure)
}

/// Indexes of the ledger rows that stay when one is added at `now`.
#[napi]
pub fn job_notices_to_keep(created: Vec<f64>, now: f64) -> Vec<u32> {
    job_ledger::jobs_to_keep(&created, now).into_iter().map(|index| index as u32).collect()
}

/// How a Teams desktop result part names its receipt.
#[napi]
pub fn desktop_result_label(receipt: String) -> String {
    job_ledger::result_label(&receipt)
}

// ── Waiting images ──────────────────────────────────────────────────────────

/// Whose images they are.
#[napi(object)]
pub struct NativePendingImageContext {
    pub platform: String,
    pub conversation_id: String,
    pub thread_id: Option<String>,
    pub sender_id: String,
}

impl From<NativePendingImageContext> for Context {
    fn from(context: NativePendingImageContext) -> Self {
        Self {
            platform: context.platform,
            conversation_id: context.conversation_id,
            thread_id: context.thread_id,
            sender_id: context.sender_id,
        }
    }
}

/// The repo and chat the images are for.
#[napi(object)]
pub struct NativePendingImageTarget {
    pub workspace_id: String,
    pub chat_id: Option<String>,
}

impl From<NativePendingImageTarget> for Target {
    fn from(target: NativePendingImageTarget) -> Self {
        Self { workspace_id: target.workspace_id, chat_id: target.chat_id }
    }
}

/// What an operation did. `refusal` is the code of a refused one; `ended`
/// lists the batches whose images are no longer needed, refused or not.
#[napi(object)]
pub struct NativePendingImageOutcome {
    pub refusal: Option<String>,
    pub batch: Option<u32>,
    pub count: u32,
    pub ended: Vec<u32>,
}

/// The limits and texts of waiting images.
#[napi(object)]
pub struct NativePendingImageRules {
    pub max_images: u32,
    pub ttl_ms: f64,
    pub max_contexts: u32,
    pub refusals: Vec<NativePendingImageRefusal>,
}

#[napi(object)]
pub struct NativePendingImageRefusal {
    pub code: String,
    pub message: String,
}

#[napi]
pub fn pending_image_rules() -> NativePendingImageRules {
    NativePendingImageRules {
        max_images: pending_images::MAX_IMAGES as u32,
        ttl_ms: pending_images::TTL_MS,
        max_contexts: pending_images::MAX_CONTEXTS as u32,
        refusals: Refusal::ALL
            .into_iter()
            .map(|refusal| NativePendingImageRefusal {
                code: refusal.code().into(),
                message: refusal.message(),
            })
            .collect(),
    }
}

/// One connection's batches of images waiting for instructions.
#[napi]
#[derive(Default)]
pub struct NativePendingImages {
    pending: pending_images::PendingImages,
}

#[napi]
impl NativePendingImages {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// `batch` is the batch the images join; without one the message is a
    /// duplicate.
    #[napi]
    pub fn add(
        &mut self,
        context: NativePendingImageContext,
        target: NativePendingImageTarget,
        message_id: String,
        images: u32,
        now: f64,
    ) -> NativePendingImageOutcome {
        let added =
            self.pending.add(&context.into(), &target.into(), &message_id, images as usize, now);
        self.outcome(added.map(|added| match added {
            Added::Duplicate => (None, 0),
            Added::Batch(number) => (Some(number), 0),
        }))
    }

    /// `count` is 1 when the sender has a batch.
    #[napi]
    pub fn has(&mut self, context: NativePendingImageContext) -> NativePendingImageOutcome {
        let has = self.pending.has(&context.into());
        self.outcome(has.map(|has| (None, u32::from(has))))
    }

    #[napi]
    pub fn count(
        &mut self,
        context: NativePendingImageContext,
        target: NativePendingImageTarget,
        now: f64,
    ) -> NativePendingImageOutcome {
        let count = self.pending.count(&context.into(), &target.into(), now);
        self.outcome(count.map(|count| (None, count as u32)))
    }

    #[napi]
    pub fn take(
        &mut self,
        context: NativePendingImageContext,
        target: NativePendingImageTarget,
        now: f64,
    ) -> NativePendingImageOutcome {
        let taken = self.pending.take(&context.into(), &target.into(), now);
        self.outcome(taken.map(|batch| (batch, 0)))
    }

    #[napi]
    pub fn discard(&mut self, context: NativePendingImageContext) -> NativePendingImageOutcome {
        let discarded = self.pending.discard(&context.into());
        self.outcome(discarded.map(|()| (None, 0)))
    }

    #[napi]
    pub fn discard_conversation(
        &mut self,
        platform: String,
        conversation_id: String,
        thread_id: Option<String>,
    ) -> NativePendingImageOutcome {
        let discarded =
            self.pending.discard_conversation(&platform, &conversation_id, thread_id.as_deref());
        self.outcome(discarded.map(|()| (None, 0)))
    }

    #[napi]
    pub fn dispose(&mut self) {
        self.pending.dispose();
    }

    fn outcome(
        &mut self,
        result: std::result::Result<(Option<u32>, u32), Refusal>,
    ) -> NativePendingImageOutcome {
        let ended = self.pending.take_ended();
        match result {
            Ok((batch, count)) => NativePendingImageOutcome { refusal: None, batch, count, ended },
            Err(refusal) => NativePendingImageOutcome {
                refusal: Some(refusal.code().into()),
                batch: None,
                count: 0,
                ended,
            },
        }
    }
}
