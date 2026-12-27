//! N-API binding for the preference files and rules (`core::preferences`).
//!
//! Values cross as JSON text: the wrapper sends `JSON.stringify` of what the
//! caller passed and `JSON.parse`s what comes back, so `undefined` slots and
//! V8's key order behave as they did in TypeScript. File paths are built by
//! the wrapper.

use coc_native_core::preferences::{self, ToolPolicy, Val};
use napi::{Error, Result};
use napi_derive::napi;

/// The LLM tool registry lists and notes-root limit validation filters with.
#[napi(object)]
pub struct PreferencesToolPolicy {
    pub removed_llm_tools: Vec<String>,
    pub non_gateable_llm_tools: Vec<String>,
    pub default_approval_required_llm_tools: Vec<String>,
    pub max_additional_notes_roots: u32,
}

fn policy(p: &PreferencesToolPolicy) -> ToolPolicy {
    ToolPolicy {
        removed_llm_tools: p.removed_llm_tools.clone(),
        non_gateable_llm_tools: p.non_gateable_llm_tools.clone(),
        default_approval_required_llm_tools: p.default_approval_required_llm_tools.clone(),
        max_additional_notes_roots: p.max_additional_notes_roots as usize,
    }
}

/// JSON text from the wrapper; `undefined` arrives as `null`.
fn parse(text: &str) -> Result<Val> {
    Val::parse(text).ok_or_else(|| Error::from_reason("preferences: invalid JSON from the wrapper"))
}

fn text(v: &Val) -> String {
    v.stringify().unwrap_or_else(|| "null".to_owned())
}

/// `{ global? }` from the global preferences file, `{}` when missing or bad.
#[napi]
pub fn read_preferences_file(file_path: String) -> String {
    text(&preferences::read_preferences(&file_path))
}

/// Writes the data as given, pretty-printed, through a temp file.
#[napi]
pub fn write_preferences_file(file_path: String, data_json: String) -> Result<()> {
    preferences::write_preferences(&file_path, &parse(&data_json)?).map_err(Error::from_reason)
}

/// A repo's validated preferences, `{}` when missing or bad.
#[napi]
pub fn read_repo_preferences_file(file_path: String, policy_in: PreferencesToolPolicy) -> String {
    text(&preferences::read_repo_preferences(&file_path, &policy(&policy_in)))
}

/// Validates and writes a repo's preferences; returns what was written.
#[napi]
pub fn write_repo_preferences_file(
    file_path: String,
    data_json: String,
    policy_in: PreferencesToolPolicy,
) -> Result<String> {
    preferences::write_repo_preferences(&file_path, &parse(&data_json)?, &policy(&policy_in))
        .map(|v| text(&v))
        .map_err(Error::from_reason)
}
