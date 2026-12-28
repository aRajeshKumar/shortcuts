//! Repo instructions (`.github/coc/instructions*.md`).

use super::{node_fs, node_path};
use crate::forge_utils::js_trim;

/// Combined instructions are cut at this many bytes (50 KB).
pub const MAX_INSTRUCTION_SIZE: usize = 50 * 1024;
/// Folder of a repository that holds the instruction files.
pub const INSTRUCTION_DIR: &str = ".github/coc";

fn instruction_file(mode: &str) -> Option<&'static str> {
    Some(match mode {
        "base" => "instructions.md",
        "ask" => "instructions-ask.md",
        "plan" => "instructions-plan.md",
        "autopilot" => "instructions-autopilot.md",
        _ => return None,
    })
}

/// `loadInstructions(rootDir, mode, { scope })`: `base` then the mode's file,
/// trimmed, joined by a blank line and wrapped in `<custom_instruction>`.
/// `scope` is `base`, `mode` or `both` (default). Over
/// [`MAX_INSTRUCTION_SIZE`] UTF-8 bytes, the text is cut to that many UTF-16
/// units.
pub fn load_instructions(root_dir: &str, mode: &str, scope: Option<&str>) -> Option<String> {
    let scope = scope.unwrap_or("both");
    let keys: Vec<&str> = match scope {
        "base" => vec!["base"],
        "mode" => vec![mode],
        _ => vec!["base", mode],
    };
    let mut parts: Vec<String> = Vec::new();
    for key in keys {
        // As before: `both` with mode `base` reads nothing.
        if scope == "both" && key == mode && key == "base" {
            continue;
        }
        let Some(file) = instruction_file(key) else {
            continue;
        };
        let path = node_path::join(&[root_dir, INSTRUCTION_DIR, file]);
        if !node_fs::exists(&path) {
            continue;
        }
        if let Ok(content) = node_fs::read_text(&path) {
            let trimmed = js_trim(&content);
            if !trimmed.is_empty() {
                parts.push(trimmed.to_owned());
            }
        }
    }
    if parts.is_empty() {
        return None;
    }
    let combined = parts.join("\n\n");
    if combined.len() > MAX_INSTRUCTION_SIZE {
        let units: Vec<u16> = combined.encode_utf16().take(MAX_INSTRUCTION_SIZE).collect();
        let cut = String::from_utf16_lossy(&units);
        return Some(format!("<custom_instruction>\n{cut}\n</custom_instruction>"));
    }
    Some(format!("<custom_instruction>\n{combined}\n</custom_instruction>"))
}
