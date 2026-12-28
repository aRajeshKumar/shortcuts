//! What a turn used: tokens and their cost.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentCostSource {
    Native,
    Estimated,
    Mixed,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenCostBreakdown {
    pub input_usd: f64,
    pub cached_input_usd: f64,
    pub cache_write_usd: f64,
    pub output_usd: f64,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
/// Aggregated token usage data from provider events.
///
/// Accumulated from provider usage events:
/// - Copilot: `assistant.usage` per turn, `session.usage_info` for the quota.
/// - Codex: `turn.completed.usage` per turn. Codex reports no context window, so
///   `token_limit` and `current_tokens` come from the model registry and the
///   thread's `token_count` event.
/// - Claude: `result.usage`, with the context window when it is known.
pub struct TokenUsage {
    /// Total input tokens consumed across all turns
    pub input_tokens: f64,
    /// Total output tokens generated across all turns
    pub output_tokens: f64,
    /// Total cache-read tokens across all turns
    pub cache_read_tokens: f64,
    /// Total cache-write tokens across all turns
    pub cache_write_tokens: f64,
    /// Sum of inputTokens + outputTokens
    pub total_tokens: f64,
    /// Provider-reported non-USD billing units, such as Copilot premium request units
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    /// Provider-native USD cost, such as Claude total_cost_usd
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_usd_cost: Option<f64>,
    /// Estimated USD token cost derived from published Copilot per-token pricing
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_usd_cost: Option<f64>,
    /// Native-first USD cost selected for display: actualUsdCost when present, else estimatedUsdCost
    #[serde(skip_serializing_if = "Option::is_none")]
    pub displayed_usd_cost: Option<f64>,
    /// Source used for displayedUsdCost
    #[serde(skip_serializing_if = "Option::is_none")]
    pub displayed_usd_cost_source: Option<AgentCostSource>,
    /// Estimated USD token cost by billing category
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_breakdown: Option<TokenCostBreakdown>,
    /// Pricing table source for estimatedUsdCost
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pricing_source: Option<String>,
    /// True when one or more models did not have a matching pricing table entry
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pricing_unavailable: Option<bool>,
    /// Cumulative duration in ms across all turns (if reported by the SDK)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    /// Number of assistant.usage events received (one per turn)
    pub turn_count: f64,
    /// Session-level token limit (last seen from session.usage_info)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_limit: Option<f64>,
    /// Session-level current token count (last seen from session.usage_info)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_tokens: Option<f64>,
    /// Tokens consumed by the system prompt (from session.usage_info breakdown)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_tokens: Option<f64>,
    /// Tokens consumed by tool definitions (from session.usage_info breakdown)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_definitions_tokens: Option<f64>,
    /// Tokens consumed by conversation history (from session.usage_info breakdown)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_tokens: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialTokenUsage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_usd_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_usd_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub displayed_usd_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub displayed_usd_cost_source: Option<AgentCostSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_breakdown: Option<TokenCostBreakdown>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pricing_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pricing_unavailable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_count: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_limit: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_definitions_tokens: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_tokens: Option<f64>,
}
