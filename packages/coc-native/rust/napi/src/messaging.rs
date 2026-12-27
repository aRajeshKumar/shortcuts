//! N-API binding for the message text of the Teams and WhatsApp relays
//! (`core::messaging`). `src/messaging.ts` wraps it and rebuilds the reply
//! union.

use coc_native_core::messaging::relay::{self, Failure};
use coc_native_core::messaging::teams::{self, AnswerError, AnswerLabels, Question};
use coc_native_core::messaging::{self, whatsapp};
use napi::{Env, Error, Result, Status};
use napi_derive::napi;

/// Escape Markdown punctuation in plain text sent as Markdown.
#[napi]
pub fn escape_teams_markdown(text: String) -> String {
    teams::escape_markdown(&text)
}

/// A Markdown code span whose fence is longer than any backtick run in `text`.
#[napi]
pub fn teams_code_span(text: String) -> String {
    teams::code_span(&text)
}

/// Escape every HTML special character.
#[napi]
pub fn escape_teams_html(text: String) -> String {
    teams::escape(&text)
}

/// Safe Teams HTML for a Markdown (or, with `html`, ready HTML) message, with
/// the attribution in its first text block.
#[napi]
pub fn format_teams_outbound(text: String, html: bool) -> String {
    teams::format_outbound(&text, html)
}

/// A relayed question's parts.
#[napi(object)]
pub struct NativeTeamsQuestion {
    pub progress: Option<String>,
    pub question: String,
    pub options: Vec<String>,
    pub draft: Option<String>,
    pub hint: String,
}

impl From<NativeTeamsQuestion> for Question {
    fn from(q: NativeTeamsQuestion) -> Self {
        Self {
            progress: q.progress,
            question: q.question,
            options: q.options,
            draft: q.draft,
            hint: q.hint,
        }
    }
}

/// A relayed question as one Teams HTML post.
#[napi]
pub fn format_teams_question(question: NativeTeamsQuestion) -> String {
    teams::format_question(&question.into())
}

/// A relayed question as bounded Teams HTML posts, the hint in the last one.
#[napi]
pub fn format_teams_question_chunks(question: NativeTeamsQuestion) -> Vec<String> {
    teams::format_question_chunks(&question.into())
}

/// How an answer's parts are labeled and bounded.
#[napi(object)]
pub struct NativeTeamsAnswerLabels {
    pub request: String,
    pub context: Option<String>,
    pub reserved_context: Option<String>,
    pub legacy_attribution: bool,
    pub max_bytes: f64,
}

/// An answer as ordered Teams HTML replies. Throws `RangeError` for a bad
/// limit and `TypeError` for a request label that is not an identifier.
#[napi]
pub fn format_teams_answer_chunks(
    env: Env,
    answer: String,
    labels: NativeTeamsAnswerLabels,
) -> Result<Vec<String>> {
    let labels = AnswerLabels {
        request: &labels.request,
        context: labels.context.as_deref(),
        reserved_context: labels.reserved_context.as_deref(),
        legacy_attribution: labels.legacy_attribution,
        max_bytes: labels.max_bytes,
    };
    teams::format_answer_chunks(&answer, &labels).or_else(|error| {
        match error {
            AnswerError::Range(message) => env.throw_range_error(message, None)?,
            AnswerError::Type(message) => env.throw_type_error(message, None)?,
        }
        Err(Error::from_status(Status::PendingException))
    })
}

/// A Markdown answer for WhatsApp: tables become labeled lines.
#[napi]
pub fn format_whats_app_answer(text: String) -> String {
    whatsapp::format_answer(&text)
}

/// A desktop result split into WhatsApp messages, each headed by its receipt.
#[napi]
pub fn format_whats_app_result_chunks(text: String, receipt: String) -> Vec<String> {
    whatsapp::format_result_chunks(&text, &receipt)
}

/// Markdown without its top-level quotations.
#[napi]
pub fn without_markdown_blockquotes(text: String) -> String {
    messaging::without_blockquotes(&text)
}

/// Failure evidence of one relayed request.
#[napi(object)]
pub struct NativeRelayedRequestFailure {
    pub interruption_reason: Option<String>,
    pub content: Option<String>,
    pub process_error: Option<String>,
    pub closed: bool,
}

/// The failure text safe to send to a chat: one of `safeTexts`, a provider
/// limit with its reset time, or the fixed text. Never the raw error.
#[napi]
pub fn relay_failure_message(
    failure: NativeRelayedRequestFailure,
    safe_texts: Vec<String>,
) -> String {
    let failure = Failure {
        interruption_reason: failure.interruption_reason.as_deref(),
        content: failure.content.as_deref(),
        process_error: failure.process_error.as_deref(),
        closed: failure.closed,
    };
    relay::failure_text(&failure, &safe_texts)
}
