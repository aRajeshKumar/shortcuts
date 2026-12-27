//! N-API bindings for forge's skills and discovery code (core `forge_skills`).

use coc_native_core::forge_skills;
use coc_native_core::forge_skills::bundled;

use napi_derive::napi;

/// Trimmed body of a `## Section: <name>` block; `null` when absent.
#[napi]
pub fn forge_skills_extract_section(content: String, section_name: String) -> Option<String> {
    forge_skills::extract_skill_section(&content, &section_name)
}

// ---------------------------------------------------------------------------
// IO: resolver, sources, scanner, installer, bundled skills, discovery.
// Structured values cross as JSON text. `cwd` and `home` are Node's
// `process.cwd()` and `os.homedir()`.
// ---------------------------------------------------------------------------

/// The bundled skills registry as JSON text (`{ name, description, relativePath }[]`).
#[napi]
pub fn forge_skills_bundled_registry() -> String {
    serde_json::json!(bundled::BUNDLED_SKILLS_REGISTRY).to_string()
}

/// `parseSkillVersionFromFile(path)`. Synchronous.
#[napi]
pub fn forge_skills_version_from_file(skill_md_path: String) -> Option<String> {
    bundled::version_from_file(&skill_md_path)
}
