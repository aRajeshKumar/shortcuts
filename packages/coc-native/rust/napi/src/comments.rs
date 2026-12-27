//! N-API binding for coc's comment logic (`core::comments`).
//!
//! Values cross as JSON text: the wrapper sends `JSON.stringify` of what the
//! caller passed and `JSON.parse`s what comes back.

use coc_native_core::comments::items::{self, PathFlavour};
use coc_native_core::comments::stored::{self};
use coc_native_core::comments::JsJson;
use napi::{Error, Result};
use napi_derive::napi;

fn parse(text: &str) -> Result<JsJson> {
    JsJson::parse(text).map_err(|_| Error::from_reason("comments: invalid JSON from the wrapper"))
}

/// The queue input of a resolve chat; attached files resolve with
/// `path.win32` when `win32`, else `path.posix`, against `cwd` for a
/// relative root.
#[napi]
pub fn comment_resolution_task_input_json(
    run_json: String,
    win32: bool,
    cwd: String,
) -> Result<String> {
    let flavour = if win32 { PathFlavour::Win32 } else { PathFlavour::Posix };
    Ok(items::resolution_task_input(&parse(&run_json)?, flavour, &cwd).stringify())
}

/// Whether a workspace id is letters, digits, `-` and `_` only.
#[napi]
pub fn is_valid_workspace_id(id: String) -> bool {
    stored::is_valid_workspace_id(&id)
}

/// The target key of a diff's comments.
#[napi]
pub fn diff_comment_key(
    repository_id: String,
    old_ref: String,
    new_ref: String,
    file_path: String,
) -> String {
    stored::diff_storage_key(&repository_id, &old_ref, &new_ref, &file_path)
}
