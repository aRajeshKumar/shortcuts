//! N-API binding for the Ralph loop's pure logic (`core::ralph`):
//! progress journal grammar, prompts, result parsers and the iteration /
//! final-check decisions. `src/ralph.ts` wraps it.
//!
//! Structured inputs and results cross as JSON text so key order and the
//! `undefined` markers survive. `jsonError` is the host's `JSON.parse`
//! message for agent JSON serde rejected (the wording is the engine's).

use coc_native_core::ralph::{final_check, iteration, progress};
use napi::bindgen_prelude::Function;
use napi::{Error, Result};
use napi_derive::napi;

fn input<T: coc_native_core::ralph::FromInputJson>(json: &str) -> Result<T> {
    T::from_input_json(json).map_err(Error::from_reason)
}

/// Runs `run` with a `JSON.parse` message callback backed by `json_error`.
fn with_json_error<T>(
    json_error: Function<'_, String, String>,
    run: impl FnOnce(&mut dyn FnMut(&str) -> String) -> T,
) -> Result<T> {
    let mut failure: Option<Error> = None;
    let mut callback = |raw: &str| match json_error.call(raw.to_owned()) {
        Ok(message) => message,
        Err(err) => {
            failure.get_or_insert(err);
            String::new()
        }
    };
    let value = run(&mut callback);
    match failure {
        Some(err) => Err(err),
        None => Ok(value),
    }
}

/// `parseProgressSections`: JSON array of `{ iteration, signal, timestamp, body }`.
#[napi]
pub fn ralph_parse_progress_sections(progress_md: String) -> String {
    let sections: Vec<_> =
        progress::parse_progress_sections(&progress_md).iter().map(|s| s.to_js()).collect();
    coc_native_core::ralph::json::Js::Arr(sections).to_json()
}

/// `decideRalphIterationActions` without `adapterContext`, as JSON.
#[napi]
pub fn ralph_decide_iteration_actions(
    input_json: String,
    json_error: Function<'_, String, String>,
) -> Result<String> {
    let decision_input: iteration::IterationDecisionInput = input(&input_json)?;
    with_json_error(json_error, |cb| {
        iteration::decide_ralph_iteration_actions(&decision_input, cb).to_json()
    })
}

/// `decideRalphFinalCheckActions` without `adapterContext`, as JSON; `nowIso` is required.
#[napi]
pub fn ralph_decide_final_check_actions(
    input_json: String,
    json_error: Function<'_, String, String>,
) -> Result<String> {
    let decision_input: final_check::FinalCheckDecisionInput = input(&input_json)?;
    with_json_error(json_error, |cb| {
        final_check::decide_ralph_final_check_actions(&decision_input, cb).to_json()
    })
}
