//! N-API binding for coc's `server/git` helpers (`core::server_git`).
//!
//! Values cross as JSON text: the wrapper sends `JSON.stringify` of what the
//! caller passed (error objects as the probes `src/server-git.ts` builds) and
//! `JSON.parse`s what comes back. File paths are built by the wrapper.

use std::path::Path;

use coc_native_core::preferences::Val;
use coc_native_core::ralph::json::Js;
use coc_native_core::server_git::{auto_pull_state, git_rules};
use napi::{Error, Result, Status};
use napi_derive::napi;

fn parse(text: &str) -> Result<Val> {
    Val::parse(text).ok_or_else(|| Error::from_reason("server-git: invalid JSON from the wrapper"))
}

#[napi]
pub fn server_git_write_auto_pull_state(file: String, state_json: String) -> Result<()> {
    auto_pull_state::write_auto_pull_state(Path::new(&file), &parse(&state_json)?);
    Ok(())
}

/// Runs one rule (`op` names it; see `server_git::git_rules::run`).
#[napi]
pub fn git_rule_run(op_json: String) -> Result<String> {
    let op = Js::parse(&op_json).ok_or_else(|| Error::new(Status::InvalidArg, "invalid JSON"))?;
    let answer = git_rules::run(&op).map_err(Error::from_reason)?;
    Ok(answer.stringify().unwrap_or_else(|| "null".into()))
}
