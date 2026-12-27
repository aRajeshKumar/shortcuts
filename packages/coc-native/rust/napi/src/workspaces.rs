//! N-API binding for the My Work notes (`core::workspaces`).
//! `src/my-work.ts` wraps it.
//!
//! Operations cross as JSON text and answer `{"value": …}` or
//! `{"error": {kind, message, code?, status?}}`, from which the wrapper
//! rebuilds the error the TypeScript threw. What the TypeScript did with
//! promises runs on the blocking pool.

use coc_native_core::ralph::json::Js;
use coc_native_core::workspaces::{ensure_root, my_work, Outcome};
use napi::{Error, Result};
use napi_derive::napi;

pub(crate) fn parse(json: &str) -> Result<Js> {
    Js::parse(json).ok_or_else(|| Error::from_reason("invalid workspace operation JSON"))
}

pub(crate) fn answer(outcome: Outcome) -> String {
    let answer = match outcome {
        Ok(value) => Js::obj(vec![("value", value)]),
        Err(error) => Js::obj(vec![("error", error.to_js())]),
    };
    answer.stringify().unwrap_or_default()
}

pub(crate) async fn blocking(work: impl FnOnce() -> Outcome + Send + 'static) -> Result<String> {
    napi::tokio::task::spawn_blocking(move || answer(work()))
        .await
        .map_err(|error| Error::from_reason(error.to_string()))
}

/// Runs one operation on My Work note text (see `my_work::run`).
#[napi]
pub fn my_work_text_run(op_json: String) -> Result<String> {
    Ok(answer(my_work::run(&parse(&op_json)?)))
}

/// Runs one operation on the My Work notes in `notes_dir` (see
/// `my_work::run_on_disk`).
#[napi]
pub async fn my_work_notes_run(notes_dir: String, op_json: String) -> Result<String> {
    let op = parse(&op_json)?;
    blocking(move || my_work::run_on_disk(&notes_dir, &op)).await
}

/// Creates a virtual workspace's root, seeding the My Work notes on first use
/// when asked; answers whether it seeded.
#[napi]
pub fn workspace_ensure_root(root: String, seed_my_work: bool) -> String {
    answer(ensure_root(&root, seed_my_work).map(Js::Bool))
}
