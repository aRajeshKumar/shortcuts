//! N-API bindings for CoC's plugin store logic (core `plugins`): manifest and
//! marketplace reads, GitHub tarball extraction, specs, source links, and
//! reading `state.json`. The store that changes it is `plugin_store.rs`.
//! Structured values cross as JSON text; fallible calls answer
//! `{ ok } | { error: { kind, message } }`. `src/plugins.ts` wraps them.

use coc_native_core::plugins::{manifest, result_json, spec, state, tar, Json, PluginError};
use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Error, Result};
use napi_derive::napi;

use crate::task::Blocking;

fn parse(text: &str) -> Result<Json> {
    Json::parse(text).ok_or_else(|| Error::from_reason("plugins: invalid JSON argument"))
}

fn ok(value: Json) -> String {
    result_json(Ok(value))
}

fn err(error: PluginError) -> String {
    result_json(Err(error))
}

fn other(message: String) -> String {
    err(PluginError::other(message))
}

#[napi(ts_return_type = "Promise<string>")]
pub fn plugins_read_marketplace(root: String) -> AsyncTask<Blocking<String>> {
    AsyncTask::new(Blocking::new(move || Ok(result_json(manifest::read_marketplace(&root)))))
}

#[napi(ts_return_type = "Promise<string>")]
pub fn plugins_read_manifest(
    dir: String,
    fallback_name: Option<String>,
) -> AsyncTask<Blocking<String>> {
    AsyncTask::new(Blocking::new(move || {
        Ok(result_json(manifest::read_plugin_manifest(&dir, fallback_name.as_deref())))
    }))
}

/// `{ ok: { files, skipped } } | { error }` as JSON text.
#[napi(ts_return_type = "Promise<string>")]
pub fn plugins_extract_tarball(
    gz: Buffer,
    dest_dir: String,
    subdir: Option<String>,
    cwd: String,
) -> AsyncTask<Blocking<String>> {
    let bytes = gz.to_vec();
    AsyncTask::new(Blocking::new(move || {
        Ok(match tar::extract_github_tarball(&bytes, &dest_dir, subdir.as_deref(), &cwd) {
            Ok(r) => ok(Json::Obj(vec![
                ("files".into(), Json::Num(f64::from(r.files))),
                ("skipped".into(), Json::Arr(r.skipped.into_iter().map(Json::Str).collect())),
            ])),
            Err(message) => other(message),
        })
    }))
}

#[napi]
pub fn plugins_data_dir(root: String, id: String) -> String {
    spec::data_dir(&root, &id)
}

/// The normalized state as JSON text.
#[napi(ts_return_type = "Promise<string>")]
pub fn plugins_read_state(root: String) -> AsyncTask<Blocking<String>> {
    AsyncTask::new(Blocking::new(move || Ok(state::read_state(&root).stringify())))
}

#[napi]
pub fn plugins_is_enabled(
    enablement_json: String,
    id: String,
    project_id: Option<String>,
    chat_id: Option<String>,
) -> Result<bool> {
    Ok(state::is_enabled(&parse(&enablement_json)?, &id, project_id.as_deref(), chat_id.as_deref()))
}
