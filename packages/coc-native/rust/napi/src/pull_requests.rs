//! Shapes the TypeScript packages share; `native-bindings.ts` declares them.

use napi_derive::napi;
use serde_json::Value;

#[napi(object)]
// Input schema for generated contracts; runtime values use the tagged transport.
#[allow(dead_code)]
pub struct ToolCallLike {
    pub id: String,
    pub tool_name: Option<String>,
    pub name: Option<String>,
    #[napi(ts_type = "unknown")]
    pub args: Option<Value>,
    #[napi(ts_type = "unknown")]
    pub result: Option<Value>,
    pub status: Option<String>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct PullRequestDetectionOptions {
    pub remote_url: Option<napi::bindgen_prelude::Either<String, napi::bindgen_prelude::Null>>,
}

/// Browser/server PR objects accepted by created-time ordering. JavaScript
/// Date/Number primitives project these into the native ordering facts.
#[napi(object)]
#[allow(dead_code)]
pub struct PullRequestSortable {
    #[napi(ts_type = "string | Date | null")]
    pub created_at: Option<Value>,
    pub number: Option<f64>,
    #[napi(ts_type = "number | string")]
    pub id: Option<Value>,
}
