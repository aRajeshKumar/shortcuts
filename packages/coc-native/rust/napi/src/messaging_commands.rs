//! N-API binding for the replies to chat commands and the job notices of the
//! Teams and WhatsApp bridges (`core::messaging`). `src/messaging-commands.ts`
//! wraps it and applies each bridge's text styling to the segments.

use coc_native_core::messaging::control::{self, Claim};
use coc_native_core::messaging::topics::{self};
use napi::bindgen_prelude::Either;
use napi::{Error, Result, Status};
use napi_derive::napi;

#[napi(object)]
pub struct NativeChatWorkspace {
    pub id: String,
    pub name: Option<String>,
    pub root_path: Option<String>,
}

/// Index of the workspace a `select repo` argument names.
#[napi]
pub fn find_chat_workspace(workspaces: Vec<NativeChatWorkspace>, arg: String) -> Option<u32> {
    let workspaces: Vec<_> = workspaces.into_iter().map(|ws| (ws.id, ws.name)).collect();
    topics::find_workspace(&workspaces, &arg).map(|index| index as u32)
}

/// A bridge's fixed identity in `metadata.botControl`.
#[napi(object)]
pub struct NativeBotController {
    pub source: String,
    pub key: String,
    pub label: String,
}

impl From<control::Controller> for NativeBotController {
    fn from(controller: control::Controller) -> Self {
        Self {
            source: controller.source.into(),
            key: controller.key.into(),
            label: controller.label.into(),
        }
    }
}

/// The controller of a bridge.
#[napi]
pub fn bot_controller(source: String) -> Result<NativeBotController> {
    let controller = control::controller(&source);
    let unknown = || Error::new(Status::InvalidArg, "Unknown bot control source".to_owned());
    Ok(controller.ok_or_else(unknown)?.into())
}

/// Saved control metadata; values that are not strings are absent.
#[napi(object)]
pub struct NativeBotControlClaim {
    pub keys: Vec<String>,
    pub state: Option<String>,
    pub source: Option<String>,
    pub controller_key: Option<String>,
    pub controller_label: Option<String>,
    pub has_thread_url: bool,
    pub thread_url: Option<String>,
}

/// The controller a claim names, or why it is invalid.
#[napi]
pub fn validate_bot_control_claim(
    claim: NativeBotControlClaim,
) -> Either<String, NativeBotController> {
    let claim = Claim {
        keys: claim.keys,
        state: claim.state,
        source: claim.source,
        controller_key: claim.controller_key,
        controller_label: claim.controller_label,
        has_thread_url: claim.has_thread_url,
        thread_url: claim.thread_url,
    };
    match control::validate(&claim) {
        Ok(controller) => Either::B(controller.into()),
        Err(message) => Either::A(message.into()),
    }
}
