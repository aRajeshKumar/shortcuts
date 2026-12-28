//! A Codex thread's fixed settings and a turn's input, decided before the
//! thread starts.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;

use crate::image_file::is_supported_codex_image_path;
use crate::ralph::json::Js;

/// Codex always runs with no approvals, a full-access sandbox and network:
/// ask mode is enforced by CoC's read-only system message, and a
/// `workspace-write` sandbox fails to start on some hosts, which also breaks
/// skill file reads.
pub const APPROVAL_POLICY: &str = "never";
/// See [`APPROVAL_POLICY`].
pub const SANDBOX_MODE: &str = "danger-full-access";

/// A canonical path as Node's `realpathSync` prints it: no `\\?\` prefix.
pub(super) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

/// A turn's input: the prompt with the system message in front, and the
/// attached images Codex can read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnInput {
    pub text: String,
    pub image_paths: Vec<String>,
}

/// Codex has no system-prompt option, so the system message (either mode)
/// goes in front of the prompt. File attachments that are not supported
/// images are dropped.
pub fn turn_input(prompt: &str, system_message: Option<&str>, file_paths: &[String]) -> TurnInput {
    let text = match system_message.filter(|content| !content.is_empty()) {
        Some(content) => format!("[System instructions]:\n{content}\n\n{prompt}"),
        None => prompt.to_owned(),
    };
    let image_paths =
        file_paths.iter().filter(|path| is_supported_codex_image_path(path)).cloned().collect();
    TurnInput { text, image_paths }
}

/// Codex features a text-only request turns off: its tools, integrations and hooks.
const TEXT_ONLY_DISABLED_FEATURES: [&str; 14] = [
    "shell_tool",
    "unified_exec",
    "apps",
    "plugins",
    "multi_agent",
    "view_image",
    "image_generation",
    "tool_suggest",
    "skill_search",
    "hooks",
    "browser_use",
    "computer_use",
    "goals",
    "sleep_tool",
];

/// Thread config of a text-only request: no instructions or MCP servers beyond
/// the prompt. Codex always keeps its script and patch tools; the read-only
/// sandbox stops them from changing anything. Codex merges this over the user's
/// `config.toml` (`config_toml`, empty when there is none), so each MCP server
/// configured there has to be turned off by name.
pub fn text_only_config(config_toml: &str) -> Js {
    let mut servers = Js::obj(Vec::new());
    for name in configured_mcp_servers(config_toml) {
        servers.set(name, Js::obj(vec![("enabled", Js::Bool(false))]));
    }
    let features = TEXT_ONLY_DISABLED_FEATURES.map(|name| (name, Js::Bool(false)));
    Js::obj(vec![
        ("web_search", Js::str("disabled")),
        ("project_doc_max_bytes", Js::Num(0.0)),
        ("developer_instructions", Js::str("")),
        ("notify", Js::Arr(Vec::new())),
        ("include_permissions_instructions", Js::Bool(false)),
        ("include_apps_instructions", Js::Bool(false)),
        ("include_environment_context", Js::Bool(false)),
        ("include_collaboration_mode_instructions", Js::Bool(false)),
        ("skills", Js::obj(vec![("include_instructions", Js::Bool(false))])),
        ("agents", Js::obj(vec![("enabled", Js::Bool(false))])),
        ("features", Js::obj(features.into())),
        ("mcp_servers", servers),
    ])
}

/// Thread config of a request that only reads files, over the user's
/// `config.toml` as with [`text_only_config`]: it keeps the shell, which its
/// read-only sandbox holds to that, and has no other way out.
pub fn read_only_config(config_toml: &str) -> Js {
    let mut config = text_only_config(config_toml);
    let mut features = config.prop("features");
    for shell in ["shell_tool", "unified_exec"] {
        features.set(shell, Js::Bool(true));
    }
    config.set("features", features);
    config.set("include_permissions_instructions", Js::Bool(true));
    config.set("include_environment_context", Js::Bool(true));
    config
}

/// Names of the `[mcp_servers.<name>]` tables in a Codex `config.toml`.
fn configured_mcp_servers(toml: &str) -> impl Iterator<Item = &str> {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?m)^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))"#)
            .expect("a valid pattern")
    });
    HEADER.captures_iter(toml).filter_map(|header| {
        header.get(1).or_else(|| header.get(2)).or_else(|| header.get(3)).map(|name| name.as_str())
    })
}

#[cfg(test)]
mod tests;
