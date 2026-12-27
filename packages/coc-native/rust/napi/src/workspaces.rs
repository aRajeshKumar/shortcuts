//! N-API binding for the My Work notes (`core::workspaces`).
//! `src/my-work.ts` wraps it.
//!
//! Operations cross as JSON text and answer `{"value": …}` or
//! `{"error": {kind, message, code?, status?}}`, from which the wrapper
//! rebuilds the error the TypeScript threw. What the TypeScript did with
//! promises runs on the blocking pool.

use coc_native_core::ralph::json::Js;
use coc_native_core::workspaces::Outcome;
use napi::{Error, Result};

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
