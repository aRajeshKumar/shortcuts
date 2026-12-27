//! The skills a chat's agent gets: which folders they are read from, and which
//! names are off. [`for_chat`] is for whatever prepares a turn.
//!
//! The rules are ExtensionService's, in `services::skills`.

use serde::{Deserialize, Serialize};

pub use crate::services::skills::for_chat;

/// The chat whose skills are picked. Each may be empty: a chat in no repo, one
/// without a folder, one that has no id yet.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    /// Its repo, project or sandbox workspace.
    pub repo_id: String,
    /// Where its agent runs.
    pub folder: String,
    pub chat_id: String,
}

/// What a provider is told.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    /// The folders to read skills from, first to win a name first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skill_directories: Vec<String>,
    /// The names that are off.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub disabled_skills: Vec<String>,
}
