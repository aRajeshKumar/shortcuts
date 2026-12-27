//! N-API bindings for the server's own Chromium and for the routing of
//! messages between servers. `src/server-browser.ts` and
//! `src/peer-channel.ts` wrap them. Values cross as JSON text.

use coc_native_core::ralph::json::Js;
use coc_native_core::server_browser;
use napi::{Error, Result, Status};
use napi_derive::napi;

fn answer(op_json: &str, run: fn(&Js) -> std::result::Result<Js, String>) -> Result<String> {
    let op = Js::parse_with_undefined(op_json)
        .ok_or_else(|| Error::new(Status::InvalidArg, "invalid operation JSON"))?;
    let value = run(&op).map_err(Error::from_reason)?;
    Ok(value.stringify().unwrap_or_else(|| "null".into()))
}

/// Runs one operation (`op` names it; see `server_browser::run`).
#[napi]
pub fn server_browser_run(op_json: String) -> Result<String> {
    answer(&op_json, server_browser::run)
}
