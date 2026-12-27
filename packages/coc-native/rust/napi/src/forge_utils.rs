use coc_native_core::forge_utils::{final_reply, preview, version};
use napi::bindgen_prelude::Utf16String;
use napi_derive::napi;
use serde_json::Value;

/// -1, 0 or 1; null when either side is not a `major[.minor[.patch]]` version.
#[napi]
pub fn forge_compare_versions(a: String, b: String) -> Option<i32> {
    version::compare_versions(&a, &b)
}

#[napi]
pub fn forge_message_preview(content: Option<Utf16String>, max_length: u32) -> Option<Utf16String> {
    preview::compute_message_preview(content.as_deref().unwrap_or_default(), max_length as usize)
        .map(Into::into)
}

#[napi]
pub fn forge_reply_preview(content: Option<Utf16String>) -> Option<Utf16String> {
    preview::compute_reply_preview(content.as_deref().unwrap_or_default()).map(Into::into)
}

/// Final text of the latest request; null when `turns` has no response to it.
#[napi]
pub fn forge_final_reply_text(turns: Vec<Value>) -> Option<String> {
    final_reply::final_reply_text(&turns)
}

#[napi]
pub fn forge_latest_note_text(turns: Vec<Value>) -> String {
    final_reply::latest_note_text(&turns)
}
