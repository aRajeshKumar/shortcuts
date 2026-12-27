//! N-API binding for requests made in Teams chats
//! (`core::messaging::teams_reactions`, `teams_own_commands`,
//! `teams_history`). `src/teams-requests.ts` wraps it. Every call is
//! synchronous; Teams messages and events cross as JSON text.

use coc_native_core::messaging::teams::AnswerError;
use coc_native_core::messaging::teams_own_commands::{self, Reader, ReplyTo};
use coc_native_core::messaging::teams_reactions::{self, ReactionAdmission};
use coc_native_core::preferences::Val;
use napi::{Env, Error, Result, Status};
use napi_derive::napi;

fn failure(message: &str) -> Error {
    Error::new(Status::GenericFailure, message.to_owned())
}

fn parse(text: &str) -> Result<Val> {
    Val::parse(text).ok_or_else(|| failure("Invalid Teams message data."))
}

/// Whether CoC reads commands and reactions in this conversation.
#[napi]
pub fn is_teams_command_chat(conversation_id: String) -> bool {
    teams_reactions::is_command_chat(&conversation_id)
}

/// Whether the id can name a message in a request path.
#[napi]
pub fn is_teams_source_message_id(id: String) -> bool {
    teams_reactions::is_source_message_id(&id)
}

#[napi(object)]
pub struct NativeTeamsRobotUser {
    pub mri: String,
    pub added_at: f64,
}

/// Either `ignored` is set, or `event_at` and `users` are.
#[napi(object)]
pub struct NativeTeamsRobotReaction {
    pub ignored: Option<String>,
    pub event_at: f64,
    pub users: Vec<NativeTeamsRobotUser>,
}

/// Reads who has the Robot reaction from `{eventTime, emotions}`.
#[napi]
pub fn read_teams_robot_reaction(
    conversation_id: String,
    message_id: String,
    event: String,
) -> Result<NativeTeamsRobotReaction> {
    let event = parse(&event)?;
    let read = teams_reactions::read_reactions(
        &conversation_id,
        &message_id,
        event.get("eventTime"),
        event.get("emotions"),
    );
    Ok(match read {
        Ok(evidence) => NativeTeamsRobotReaction {
            ignored: None,
            event_at: evidence.event_at as f64,
            users: evidence
                .robot_users
                .into_iter()
                .map(|(mri, added)| NativeTeamsRobotUser { mri, added_at: added as f64 })
                .collect(),
        },
        Err(ignored) => NativeTeamsRobotReaction {
            ignored: Some(ignored.name().into()),
            event_at: 0.0,
            users: Vec::new(),
        },
    })
}

/// Exactly one field is set.
#[napi(object)]
pub struct NativeTeamsReactionDecision {
    pub request_id: Option<String>,
    pub refused: Option<String>,
}

/// Admits the account's own Robot reactions, each addition once.
#[napi]
pub struct NativeTeamsReactionAdmission {
    admission: ReactionAdmission,
}

#[napi]
impl NativeTeamsReactionAdmission {
    #[napi(constructor)]
    pub fn new(tenant_id: String, user_id: String, started_at: f64) -> Result<Self> {
        ReactionAdmission::new(&tenant_id, &user_id, started_at)
            .map(|admission| Self { admission })
            .ok_or_else(|| failure("Invalid Teams reaction admission session."))
    }

    #[napi]
    pub fn admit(&mut self, evidence: String, now: f64) -> Result<NativeTeamsReactionDecision> {
        Ok(match self.admission.admit(&parse(&evidence)?, now) {
            Ok(id) => NativeTeamsReactionDecision { request_id: Some(id), refused: None },
            Err(why) => {
                NativeTeamsReactionDecision { request_id: None, refused: Some(why.name().into()) }
            }
        })
    }
}

/// The signed-in account, and the chat a message was read from.
#[napi(object)]
pub struct NativeTeamsChatReader {
    pub tenant_id: String,
    pub user_id: String,
    pub chat_id: String,
    pub chat_kind: String,
}

/// Why a message can't be the user's own command, or `null`.
#[napi]
pub fn teams_own_command_refusal(
    reader: NativeTeamsChatReader,
    message: String,
) -> Result<Option<String>> {
    let reader = Reader {
        tenant_id: &reader.tenant_id,
        user_id: &reader.user_id,
        chat_id: &reader.chat_id,
        chat_kind: &reader.chat_kind,
    };
    Ok(teams_own_commands::refusal(&reader, &parse(&message)?).map(str::to_owned))
}

/// What a message asks CoC, read from its HTML when it has any, or `null`.
#[napi]
pub fn teams_own_command_prompt(text: String, html: Option<String>) -> Option<String> {
    teams_own_commands::command_prompt(&text, html.as_deref())
}

/// The message a reply answers.
#[napi(object)]
pub struct NativeTeamsReplyTarget {
    pub quote: bool,
    pub message_id: String,
    pub root_message_id: Option<String>,
    pub text: String,
}

/// An answer as bounded Teams HTML replies. Throws `TypeError` for a message
/// that can't be replied to.
#[napi]
pub fn teams_own_command_reply_parts(
    env: Env,
    target: NativeTeamsReplyTarget,
    request_id: String,
    answer: String,
) -> Result<Vec<String>> {
    let target = ReplyTo {
        quote: target.quote,
        message_id: &target.message_id,
        root_message_id: target.root_message_id.as_deref(),
        text: &target.text,
    };
    teams_own_commands::reply_parts(&target, &request_id, &answer).or_else(|error| {
        match error {
            AnswerError::Range(message) => env.throw_range_error(message, None)?,
            AnswerError::Type(message) => env.throw_type_error(message, None)?,
        }
        Err(Error::from_status(Status::PendingException))
    })
}
