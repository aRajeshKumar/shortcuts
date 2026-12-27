//! N-API binding for language-server definitions (`core::language_servers`):
//! built-in presets, the definition schema, file-pattern matching, server
//! selection, project roots, workspace search paths and language detection.
//! `src/language-servers.ts` wraps it.
//!
//! Synchronous: every call is pure logic over a few small strings, except
//! root and detection probes, which are a bounded handful of `stat`s and
//! directory reads the TypeScript also ran on the calling thread.
//! Definitions cross as JSON text so key order and free-form values survive.

use coc_native_core::language_servers as ls;
use napi_derive::napi;

/// One inherited environment variable, in key order.
#[napi(object)]
pub struct LanguageServerEnvEntry {
    pub key: String,
    pub value: Option<String>,
}

/// The `PATH` variable a server environment sets.
#[napi(object)]
pub struct LanguageServerPathEntry {
    pub key: String,
    pub value: String,
}

/// True when the workspace-relative path matches the glob pattern.
#[napi]
pub fn matches_language_server_pattern(pattern: String, file_path: String) -> bool {
    ls::matches_pattern(&pattern, &file_path)
}

/// Built-in definitions as a JSON array, in preset order.
#[napi]
pub fn language_server_built_in_definitions() -> String {
    ls::built_in_definitions_json().to_owned()
}

/// The `PATH` entry a server environment sets, or undefined when the
/// workspace adds no folders.
#[napi]
pub fn language_server_path_entry(
    search_paths: Vec<String>,
    win32: bool,
    env: Vec<LanguageServerEnvEntry>,
    home_dir: String,
) -> Option<LanguageServerPathEntry> {
    let env: Vec<(String, Option<String>)> = env.into_iter().map(|e| (e.key, e.value)).collect();
    ls::language_server_path_entry(&search_paths, win32, &env, &home_dir)
        .map(|entry| LanguageServerPathEntry { key: entry.key, value: entry.value })
}
