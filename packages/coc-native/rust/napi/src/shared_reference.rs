use coc_native_core::shared_reference as core;
use napi::bindgen_prelude::Utf16String;
use napi_derive::napi;

#[napi]
pub fn reference_helper_constants() -> String {
    core::constants().to_string()
}

#[napi(object)]
#[allow(dead_code)]
pub struct DashboardChatReference {
    pub server_identity: Utf16String,
    pub workspace_id: Utf16String,
    pub process_id: Utf16String,
    pub artifact_path: Option<Utf16String>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct CanvasReferenceOwner {
    pub server_identity: String,
    pub workspace_id: String,
    pub process_id: String,
}

#[napi(object)]
#[allow(dead_code)]
pub struct CanvasReference {
    pub canvas_id: String,
    pub artifact: bool,
    pub owner: Option<CanvasReferenceOwner>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct RalphContext {
    pub original_goal: String,
    pub max_iterations: Option<f64>,
    pub current_iteration: Option<f64>,
    pub session_id: Option<String>,
    pub loop_index: Option<f64>,
    #[napi(ts_type = "'grilling' | 'executing' | 'complete'")]
    pub phase: Option<String>,
    #[napi(
        ts_type = "{iteration:number;answeredAt:string;answers:Array<{question:string;answer:string|string[]}>;note?:string}"
    )]
    pub human_input: Option<serde_json::Value>,
    #[napi(
        ts_type = "{kind:'goal-gap-check';checkIndex:number;sourceIteration:number;loopIndex:number}"
    )]
    pub final_check: Option<serde_json::Value>,
    #[napi(ts_type = "{kind:'submit-pr';submitIndex:number}")]
    pub submit: Option<serde_json::Value>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct ThreadResultReport {
    pub title: String,
    pub initial: Option<bool>,
    #[napi(ts_type = "'completed' | 'failed' | 'cancelled' | 'waiting' | 'running'")]
    pub outcome: String,
    pub summary: String,
    pub reason: Option<String>,
    pub ask_batch_id: Option<String>,
    #[napi(
        ts_type = "{serverIdentity?:string;workspaceId:string;processId?:string;threadId:string;server?:string}"
    )]
    pub thread: serde_json::Value,
    pub branch: Option<String>,
    #[napi(ts_type = "Array<{name:string;url:string;state?:string;known?:boolean}>")]
    pub pull_requests: Option<serde_json::Value>,
    pub links: Vec<String>,
}

#[napi(object)]
#[allow(dead_code)]
pub struct ThreadResultBatch {
    pub title: String,
    pub summary: String,
    #[napi(ts_type = "Array<ThreadResultReport & {receipt:string}>")]
    pub results: Vec<serde_json::Value>,
}
