//! N-API binding for the LLM tool registry (`core::llm_tool_registry`): the
//! toggleable tool table, its feature groups, the off/approval list rules and
//! the settings page's parameter summaries. Tables cross as JSON text so key
//! order survives. `src/llm-tool-registry.ts` wraps it.

use coc_native_core::llm_tool_registry::{self as registry};
use napi_derive::napi;

/// The tool-name groups of the registry.
#[napi(object)]
pub struct LlmToolGroups {
    pub canvas: Vec<String>,
    pub canvas_extension: Vec<String>,
    pub kusto: Vec<String>,
    pub system_one: Vec<String>,
    pub tool_scripting: Vec<String>,
    pub query_pull_request: Vec<String>,
    pub chat_pad: Vec<String>,
    pub non_gateable: Vec<String>,
    pub default_approval_required: Vec<String>,
    pub default_disabled: Vec<String>,
    pub removed: Vec<String>,
}

fn owned(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// `JSON.stringify` of the full tool table, in display order.
#[napi]
pub fn llm_tool_registry_json() -> String {
    registry::registry_json()
}

/// The tool-name groups.
#[napi]
pub fn llm_tool_groups() -> LlmToolGroups {
    LlmToolGroups {
        canvas: owned(registry::CANVAS_TOOLS),
        canvas_extension: owned(registry::CANVAS_EXTENSION_TOOLS),
        kusto: owned(registry::KUSTO_TOOLS),
        system_one: owned(registry::SYSTEM_ONE_TOOLS),
        tool_scripting: owned(registry::TOOL_SCRIPTING_TOOLS),
        query_pull_request: owned(registry::QUERY_PULL_REQUEST_TOOLS),
        chat_pad: owned(registry::CHAT_PAD_TOOLS),
        non_gateable: owned(registry::NON_GATEABLE_TOOLS),
        default_approval_required: owned(registry::DEFAULT_APPROVAL_REQUIRED_TOOLS),
        default_disabled: registry::default_disabled(),
        removed: owned(registry::REMOVED_TOOLS),
    }
}

/// Whether `run_tool_script` may call the tool.
#[napi]
pub fn is_scriptable_llm_tool(tool_name: String) -> bool {
    registry::is_scriptable(&tool_name)
}

/// Whether the tool no longer exists.
#[napi]
pub fn is_removed_llm_tool_name(tool_name: String) -> bool {
    registry::is_removed(&tool_name)
}

/// Whether a repo may mark the tool "require approval".
#[napi]
pub fn is_llm_tool_approval_gateable(tool_name: String) -> bool {
    registry::is_approval_gateable(&tool_name)
}

/// `toolNames` without removed tools.
#[napi]
pub fn filter_removed_llm_tool_names(tool_names: Vec<String>) -> Vec<String> {
    registry::filter_removed(&tool_names)
}

/// An approval-required list without non-gateable, removed or repeated names.
#[napi]
pub fn filter_approval_required_llm_tool_names(tool_names: Vec<String>) -> Vec<String> {
    registry::filter_approval_required(&tool_names)
}
