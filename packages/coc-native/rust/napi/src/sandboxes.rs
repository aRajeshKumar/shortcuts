//! N-API binding for sandboxes and project threads (`core::sandboxes`).
//! Operations cross like LLM tool calls (see `llm_tools`), with the same host
//! function and answer envelope. `src/sandboxes.ts` wraps it.

use coc_native_core::sandboxes;
use napi::bindgen_prelude::{Env, FnArgs, Function, Promise, PromiseRaw, Result};
use napi_derive::napi;

use crate::llm_tools::{async_host, envelope, json, SyncHost};

/// Run one sandbox operation; the host function may answer later.
#[napi(
    ts_args_type = "op: string, argsJson: string, contextJson: string, host: (request: string) => Promise<string>",
    ts_return_type = "Promise<string>"
)]
pub fn run_sandbox_op<'env>(
    env: &'env Env,
    op: String,
    args_json: String,
    context_json: String,
    host: Function<'_, String, Promise<String>>,
) -> Result<PromiseRaw<'env, String>> {
    let (args, ctx) = (json(&args_json)?, json(&context_json)?);
    let host = async_host(host)?;
    env.spawn_future(async move { Ok(envelope(sandboxes::run(&op, &args, &ctx, &host).await)) })
}

/// Run one sandbox operation to its end on the calling thread; every host
/// operation answers at once.
#[napi(
    ts_args_type = "op: string, argsJson: string, contextJson: string, host: (request: string) => string"
)]
pub fn run_sandbox_op_sync(
    op: String,
    args_json: String,
    context_json: String,
    host: Function<'_, FnArgs<(String,)>, String>,
) -> Result<String> {
    let (args, ctx) = (json(&args_json)?, json(&context_json)?);
    sandboxes::run_ready(&op, &args, &ctx, &SyncHost(host))
        .map(envelope)
        .ok_or_else(|| napi::Error::from_reason(format!("sandbox operation {op} had to wait")))
}
