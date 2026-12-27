//! N-API binding for repo groups, the dashboard's projects
//! (`core::repo_groups`). `src/repo-groups.ts` wraps it.
//!
//! One operation on `group.json` crosses per call as JSON text and answers
//! `{"value": …}` or `{"error": {kind, message, code?, details?}}`, from
//! which the wrapper rebuilds the error the TypeScript threw. Calls are
//! synchronous: the files are small, and callers read them while building a
//! response.

use coc_native_core::ralph::json::Js;
use coc_native_core::repo_groups::lock::{lock, GroupLock};
use coc_native_core::repo_groups::{extensions, ops};
use napi::{Error, Result};
use napi_derive::napi;

fn parse(json: &str) -> Result<Js> {
    Js::parse(json).ok_or_else(|| Error::from_reason("invalid repo group JSON"))
}

/// Runs one group operation (`op` names it; see `repo_groups::ops::run`).
/// `now_iso` is the time a change is stamped with.
#[napi]
pub fn repo_group_run(data_dir: String, op_json: String, now_iso: String) -> Result<String> {
    let answer = match ops::run(&data_dir, &parse(&op_json)?, &now_iso) {
        Ok(Js::Undef) => return Ok("{}".into()),
        Ok(value) => Js::obj(vec![("value", value)]),
        Err(error) => Js::obj(vec![("error", error.to_js())]),
    };
    Ok(answer.to_pretty_json().unwrap_or_default())
}

/// The lock on every project's files in a data directory, which `coc-server`
/// takes too (`repo_groups::lock`).
#[napi]
pub struct RepoGroupLock(Option<GroupLock>);

#[napi]
impl RepoGroupLock {
    /// Frees the lock; again does nothing.
    #[napi]
    pub fn release(&mut self) {
        self.0 = None;
    }
}

/// Waits for the lock on the project files of `data_dir`.
#[napi]
pub async fn repo_group_lock(data_dir: String) -> Result<RepoGroupLock> {
    let held = napi::tokio::task::spawn_blocking(move || lock(&data_dir)).await;
    let held = held.map_err(|e| Error::from_reason(e.to_string()))?;
    let held = held.map_err(|e| Error::from_reason(e.to_js().prop("message").js_string()))?;
    Ok(RepoGroupLock(Some(held)))
}

/// Packs a project's own skills and MCP servers for another server's sandbox,
/// or keeps what another server sent (see `repo_groups::extensions::run`).
/// Whole skill folders move, so it runs on the blocking pool.
#[napi]
pub async fn project_extensions_run(data_dir: String, op_json: String) -> Result<String> {
    let op = parse(&op_json)?;
    crate::workspaces::blocking(move || extensions::run(&data_dir, &op)).await
}
