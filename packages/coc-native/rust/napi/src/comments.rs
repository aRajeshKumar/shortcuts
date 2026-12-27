//! N-API binding for the keys of coc's stored comments (`core::comments::stored`).

use coc_native_core::comments::stored;
use napi_derive::napi;

/// Whether a workspace id is letters, digits, `-` and `_` only.
#[napi]
pub fn is_valid_workspace_id(id: String) -> bool {
    stored::is_valid_workspace_id(&id)
}

/// The target key of a diff's comments.
#[napi]
pub fn diff_comment_key(
    repository_id: String,
    old_ref: String,
    new_ref: String,
    file_path: String,
) -> String {
    stored::diff_storage_key(&repository_id, &old_ref, &new_ref, &file_path)
}
