//! N-API bindings for coc's canvas-extension storage and planning
//! (`coc_native_core::canvas_extensions`).
//!
//! Package records cross as JSON text so the stored key order survives.
//! Generated-package calls are synchronous like their TypeScript callers;
//! the folder scans that were asynchronous (discovery, session owners) run on
//! a worker. Thrown errors carry their JavaScript class and Node `code` in a
//! `[canvasext:<Class>:<code>] ` prefix that `src/canvas-extensions.ts` turns
//! back into the error the TypeScript threw.

use coc_native_core::canvas_extensions::generated::{self};
use coc_native_core::canvas_extensions::paths::{process_cwd, Flavor};
use coc_native_core::canvas_extensions::session_workspace::session_workspace_path;
use coc_native_core::canvas_extensions::{Failure, Owner};
use coc_native_core::transcripts::json::Json;
use napi::{Error, Result, Status};
use napi_derive::napi;

pub(crate) fn thrown(failure: Failure) -> Error {
    let code = failure.code.map(|c| format!(":{c}")).unwrap_or_default();
    Error::new(
        Status::GenericFailure,
        format!("[canvasext:{}{code}] {}", failure.class, failure.message),
    )
}

pub(crate) fn owner(workspace_id: String, process_id: String) -> Owner {
    Owner { workspace_id, process_id }
}

/// `sessionWorkspacePath(dataDir, owner)`.
#[napi]
pub fn canvas_ext_session_workspace_path(
    data_dir: String,
    workspace_id: String,
    process_id: String,
) -> Result<String> {
    session_workspace_path(
        Flavor::host(),
        &process_cwd(),
        &data_dir,
        &owner(workspace_id, process_id),
    )
    .map_err(thrown)
}

/// `generatedOwnerRoot`.
#[napi]
pub fn canvas_ext_generated_owner_root(
    data_dir: String,
    workspace_id: String,
    process_id: String,
) -> Result<String> {
    generated::generated_owner_root(
        Flavor::host(),
        &process_cwd(),
        &data_dir,
        &owner(workspace_id, process_id),
    )
    .map_err(thrown)
}

/// `listGeneratedPackages` as a JSON array.
#[napi]
pub fn canvas_ext_list_generated_packages(
    data_dir: String,
    workspace_id: String,
    process_id: String,
) -> Result<String> {
    generated::list_generated_packages(&data_dir, &owner(workspace_id, process_id))
        .map(|items| Json::Arr(items).stringify())
        .map_err(thrown)
}
