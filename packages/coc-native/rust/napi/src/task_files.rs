//! N-API bindings for `coc_native_core::task_files`: a repo's task plan files
//! and workspace file previews.
//!
//! A request coc answers with an HTTP status rejects with
//! `refused:<status>\n<message>`; a file system failure rejects with the
//! message Node's `fs` would have thrown.

use coc_native_core::notes_files::Failure;
use coc_native_core::task_files::preview::{
    MemberRoot, Preview, PreviewBody, PreviewTarget, PreviewWorkspace,
};
use napi::bindgen_prelude::Buffer;
use napi::{Error, Result};
use napi_derive::napi;

async fn run<T: Send + 'static>(
    work: impl FnOnce() -> std::result::Result<T, Failure> + Send + 'static,
) -> Result<T> {
    let result = napi::tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| Error::from_reason(e.to_string()))?;
    result.map_err(|failure| {
        Error::from_reason(match failure {
            Failure::Refused(r) => format!("refused:{}\n{}", r.status_code, r.error),
            Failure::Io(message) => message,
        })
    })
}

// ── Task files ──────────────────────────────────────────────────────────────

// ── File previews ───────────────────────────────────────────────────────────

/// A live member repo of a project.
#[napi(object)]
pub struct PreviewMember {
    pub workspace_id: String,
    pub root_path: String,
}

/// The workspace a preview is for, with what the caller looked up about it.
#[napi(object)]
pub struct PreviewRequest {
    pub data_dir: String,
    pub workspace_id: String,
    pub root_path: String,
    pub is_project: bool,
    /// A project's live members, in order.
    pub members: Vec<PreviewMember>,
    /// A sandbox's checkouts, in order.
    pub checkouts: Vec<String>,
    /// Folders outside the workspace that may be read.
    pub trusted_dirs: Vec<String>,
}

impl From<PreviewRequest> for PreviewWorkspace {
    fn from(r: PreviewRequest) -> Self {
        PreviewWorkspace {
            data_dir: r.data_dir,
            workspace_id: r.workspace_id,
            root_path: r.root_path,
            is_project: r.is_project,
            members: r
                .members
                .into_iter()
                .map(|m| MemberRoot { workspace_id: m.workspace_id, root_path: m.root_path })
                .collect(),
            checkouts: r.checkouts,
            trusted_dirs: r.trusted_dirs,
        }
    }
}

/// A path that may be read, as asked for and as it is on disk.
#[napi(object)]
pub struct PreviewFileTarget {
    /// The resolved path, links kept; what answers report.
    pub resolved_path: String,
    /// Its real path, checked to stay inside an allowed root.
    pub real_path: String,
    /// The workspace the file belongs to (a member, for project paths).
    pub resolved_workspace_id: String,
}

impl From<PreviewTarget> for PreviewFileTarget {
    fn from(t: PreviewTarget) -> Self {
        PreviewFileTarget {
            resolved_path: t.resolved_path,
            real_path: t.real_path,
            resolved_workspace_id: t.workspace_id,
        }
    }
}

#[napi(object)]
pub struct PreviewDirectoryEntry {
    pub name: String,
    pub is_directory: bool,
}

/// A preview; `type` says which of the optional fields are there.
#[napi(object)]
#[derive(Default)]
pub struct NativeFilePreview {
    /// `directory`, `image`, `image-too-large` or `file`.
    pub r#type: String,
    pub path: String,
    pub resolved_workspace_id: String,
    pub name: String,
    pub entries: Option<Vec<PreviewDirectoryEntry>>,
    pub total_entries: Option<u32>,
    pub mime_type: Option<String>,
    pub data: Option<Buffer>,
    pub size: Option<f64>,
    pub lines: Option<Vec<String>>,
    pub total_lines: Option<u32>,
    pub truncated: Option<bool>,
    pub language: Option<String>,
    pub mtime: Option<f64>,
    pub content: Option<String>,
}

fn native_preview(Preview { target, name, body }: Preview) -> NativeFilePreview {
    let base = NativeFilePreview {
        path: target.resolved_path,
        resolved_workspace_id: target.workspace_id,
        name,
        ..Default::default()
    };
    match body {
        PreviewBody::Directory { entries, total } => NativeFilePreview {
            r#type: "directory".to_owned(),
            truncated: Some(total > entries.len()),
            entries: Some(
                entries
                    .into_iter()
                    .map(|(name, is_directory)| PreviewDirectoryEntry { name, is_directory })
                    .collect(),
            ),
            total_entries: Some(total as u32),
            ..base
        },
        PreviewBody::Image { mime_type, data } => NativeFilePreview {
            r#type: "image".to_owned(),
            mime_type: Some(mime_type.to_owned()),
            size: Some(data.len() as f64),
            data: Some(data.into()),
            ..base
        },
        PreviewBody::ImageTooLarge { size } => NativeFilePreview {
            r#type: "image-too-large".to_owned(),
            size: Some(size as f64),
            ..base
        },
        PreviewBody::Text { lines, total_lines, truncated, language, mtime, content } => {
            NativeFilePreview {
                r#type: "file".to_owned(),
                lines: Some(lines),
                total_lines: Some(total_lines as u32),
                truncated: Some(truncated),
                language: Some(language),
                mtime: Some(mtime),
                content,
                ..base
            }
        }
    }
}

/// What a path names, without reading it.
#[napi(object)]
pub struct ResolvedWorkspaceFile {
    /// `file` or `directory`.
    #[napi(ts_type = "'file' | 'directory'")]
    pub r#type: String,
    pub path: String,
    pub resolved_workspace_id: String,
    pub file_name: String,
    pub size: f64,
}

/// Resolve a path and check that it may be read.
#[napi]
pub async fn preview_file_target(
    workspace: PreviewRequest,
    path: String,
) -> Result<PreviewFileTarget> {
    let workspace = PreviewWorkspace::from(workspace);
    run(move || workspace.target(&path)).await.map(Into::into)
}

/// A file's first `lines` lines (20 when absent or invalid, 0 for all, at
/// most 500), an image, or a folder's first entries.
#[napi]
pub async fn preview_workspace_file(
    workspace: PreviewRequest,
    path: String,
    lines: Option<f64>,
) -> Result<NativeFilePreview> {
    let workspace = PreviewWorkspace::from(workspace);
    run(move || workspace.preview(&path, lines)).await.map(native_preview)
}

#[napi]
pub async fn resolve_workspace_file(
    workspace: PreviewRequest,
    path: String,
) -> Result<ResolvedWorkspaceFile> {
    let workspace = PreviewWorkspace::from(workspace);
    let file = run(move || workspace.resolve(&path)).await?;
    Ok(ResolvedWorkspaceFile {
        r#type: if file.is_dir { "directory" } else { "file" }.to_owned(),
        path: file.target.resolved_path,
        resolved_workspace_id: file.target.workspace_id,
        file_name: file.name,
        size: file.size as f64,
    })
}

/// The real path of an HTML file that may be shown in a sandboxed frame.
#[napi]
pub async fn embeddable_html_file(
    workspace: PreviewRequest,
    path: String,
    home: String,
) -> Result<String> {
    let workspace = PreviewWorkspace::from(workspace);
    run(move || workspace.html(&path, &home)).await
}
