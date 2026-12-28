//! The Git tab's reads (`coc_native_core::server_git::git_reads`) and the one cache
//! they share in this process. Git runs on the repository's own route, off the
//! JavaScript thread.

use std::sync::LazyLock;

use coc_native_core::server_git::git_reads::ReadCache;
use napi_derive::napi;

static CACHE: LazyLock<ReadCache> = LazyLock::new(ReadCache::default);

/// Forgets what was read of one workspace, or of all of them.
#[napi]
pub fn server_git_forget_reads(workspace_id: Option<String>) {
    match workspace_id {
        Some(workspace) => CACHE.invalidate(&workspace),
        None => CACHE.clear(),
    }
}
