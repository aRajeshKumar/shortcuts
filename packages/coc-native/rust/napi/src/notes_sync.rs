//! N-API bindings for the notes sync engine's native kernels.
//!
//! The planners and text helpers are synchronous: pure CPU over inputs
//! TypeScript already holds. Marker files, tree reads, the merge write-back,
//! git and whole syncs ([`SyncRun`]) run on a blocking worker. Failures reject with the core's text
//! (Node-style `fs` messages, `git <args> failed: <stderr>`).

use coc_native_core::notes_sync::git::{
    run_request, MirrorRunner, SyncGitRequest, SyncGitResponse,
};
use coc_native_core::notes_sync::reconcile::{self, ResolutionStrategy, ResolvedFile};
use coc_native_core::notes_sync::{
    self as core, MergeEntry, MergeOutcome, MergePlan, MirrorOp, MirrorOptions, NameFolding,
    TreeEntry,
};
use napi::bindgen_prelude::{Buffer, Error, Result, Status};
use napi_derive::napi;

use crate::forge_git_repo::with_repo;

fn failure(message: impl ToString) -> Error {
    Error::new(Status::GenericFailure, message.to_string())
}

/// How one volume compares names.
#[napi(object)]
#[derive(Clone, Copy)]
pub struct SyncNameFolding {
    /// `Note.md` and `note.md` are the same entry (Windows, default macOS).
    pub case_insensitive: bool,
    /// NFC and NFD spellings are the same entry (macOS).
    pub normalize_unicode: bool,
}

impl From<SyncNameFolding> for NameFolding {
    fn from(f: SyncNameFolding) -> Self {
        NameFolding { case_insensitive: f.case_insensitive, normalize_unicode: f.normalize_unicode }
    }
}

/// One directory entry of a snapshot, in readdir order.
#[napi(object)]
pub struct SyncTreeEntry {
    pub name: String,
    /// The `Dirent`'s directory bit.
    pub is_dir: bool,
    /// `fs.stat` size, absent when the stat failed or was not taken.
    pub size: Option<f64>,
    /// `fs.stat` mtime in ms, absent when the stat failed or was not taken.
    pub mtime_ms: Option<f64>,
    /// A directory's entries; absent when unreadable or not descended into.
    pub children: Option<Vec<SyncTreeEntry>>,
}

fn to_core(entries: Vec<SyncTreeEntry>) -> Vec<TreeEntry> {
    entries
        .into_iter()
        .map(|e| TreeEntry {
            name: e.name,
            is_dir: e.is_dir,
            size: e.size,
            mtime_ms: e.mtime_ms,
            children: e.children.map(to_core),
        })
        .collect()
}

/// What to mirror, and how.
#[napi(object)]
pub struct SyncMirrorPlanInput {
    /// The source root's entries; absent when it does not exist.
    pub src: Option<Vec<SyncTreeEntry>>,
    /// The destination root's entries; absent when it does not exist.
    pub dest: Option<Vec<SyncTreeEntry>>,
    /// Basenames never copied nor deleted, compared exactly at every depth.
    pub ignore: Vec<String>,
    /// Whether destination entries the source lacks are deleted.
    pub mirror_deletes: bool,
    /// Destination-only entries with an mtime at or after this are kept.
    pub preserve_newer_than_ms: Option<f64>,
    pub src_names: SyncNameFolding,
    pub dest_names: SyncNameFolding,
}

/// One step of a mirror plan. Paths are root-relative, `/`-separated, and
/// empty for the root.
#[napi(object)]
pub struct SyncMirrorOp {
    /// `mkdir` (recursive), `remove`, or `copy`.
    pub kind: String,
    /// The destination path.
    pub path: String,
    /// `copy`: the source path.
    pub src: Option<String>,
    /// `remove`: a directory, removed recursively; otherwise unlinked.
    pub recursive: Option<bool>,
    /// `copy`: sizes matched, mtimes did not — compare bytes first, and only
    /// realign the mtime when they are identical.
    pub compare: Option<bool>,
}

/// Plan a mirror copy of one tree over another: the old `copyDirContents`
/// decisions, in the order it made them.
#[napi]
pub fn plan_sync_mirror(input: SyncMirrorPlanInput) -> Vec<SyncMirrorOp> {
    let src = input.src.map(to_core);
    let options = MirrorOptions {
        ignore: input.ignore,
        mirror_deletes: input.mirror_deletes,
        preserve_newer_than_ms: input.preserve_newer_than_ms,
        src_names: input.src_names.into(),
        dest_names: input.dest_names.into(),
    };
    core::plan_mirror(src.as_deref(), input.dest.map(to_core), &options)
        .into_iter()
        .map(|op| match op {
            MirrorOp::Mkdir { path } => SyncMirrorOp {
                kind: "mkdir".into(),
                path,
                src: None,
                recursive: None,
                compare: None,
            },
            MirrorOp::Remove { path, recursive } => SyncMirrorOp {
                kind: "remove".into(),
                path,
                src: None,
                recursive: Some(recursive),
                compare: None,
            },
            MirrorOp::Copy { src, dest, compare } => SyncMirrorOp {
                kind: "copy".into(),
                path: dest,
                src: Some(src),
                recursive: None,
                compare: Some(compare),
            },
        })
        .collect()
}

/// One file of a tree, by repo-relative POSIX path.
#[napi(object)]
pub struct SyncTreeFile {
    pub path: String,
    pub bytes: Buffer,
}

/// The union merge's decision for one path.
#[napi(object)]
pub struct SyncMergeEntry {
    pub path: String,
    /// `identical`, `addedFromLocal`, `keptFromRemote`, `combined` or
    /// `keptBothBinary`.
    pub outcome: String,
    /// `keptBothBinary` only: where the local version is parked.
    pub local_variant_path: Option<String>,
}

/// How many paths landed in each outcome.
#[napi(object)]
pub struct SyncMergeCounts {
    pub identical: u32,
    pub added_from_local: u32,
    pub kept_from_remote: u32,
    pub combined: u32,
    pub kept_both_binary: u32,
}

/// Every path's decision, in JavaScript sort order, plus the report lists.
#[napi(object)]
pub struct SyncMergePlan {
    pub entries: Vec<SyncMergeEntry>,
    pub counts: SyncMergeCounts,
    /// Paths for the conflict resolver.
    pub combined: Vec<String>,
    /// Paths where both binaries were kept.
    pub flagged: Vec<String>,
}

/// Decide the reconcile's union merge of two trees. Paths are unique per side.
#[napi]
pub fn plan_sync_union_merge(local: Vec<SyncTreeFile>, remote: Vec<SyncTreeFile>) -> SyncMergePlan {
    fn refs(files: &[SyncTreeFile]) -> Vec<(String, &[u8])> {
        files.iter().map(|f| (f.path.clone(), f.bytes.as_ref())).collect()
    }
    let plan = core::plan_union_merge(&refs(&local), &refs(&remote));
    let count = |outcome| plan.count(outcome) as u32;
    SyncMergePlan {
        counts: SyncMergeCounts {
            identical: count(MergeOutcome::Identical),
            added_from_local: count(MergeOutcome::AddedFromLocal),
            kept_from_remote: count(MergeOutcome::KeptFromRemote),
            combined: count(MergeOutcome::Combined),
            kept_both_binary: count(MergeOutcome::KeptBothBinary),
        },
        entries: plan
            .entries
            .into_iter()
            .map(|e| SyncMergeEntry {
                path: e.path,
                outcome: e.outcome.as_str().to_owned(),
                local_variant_path: e.local_variant_path,
            })
            .collect(),
        combined: plan.combined,
        flagged: plan.flagged,
    }
}

// ── Reconcile: markers ──────────────────────────────────────────────────────

/// One conflicted note and how it was resolved: `ai`, `simple` or
/// `keptRemoteFallback`.
#[napi(object)]
pub struct SyncResolvedFile {
    pub path: String,
    pub strategy: String,
}

fn resolved_files(files: Vec<SyncResolvedFile>) -> Result<Vec<ResolvedFile>> {
    files
        .into_iter()
        .map(|f| {
            let strategy = ResolutionStrategy::parse(&f.strategy)
                .ok_or_else(|| failure(format!("unknown resolution strategy: {}", f.strategy)))?;
            Ok(ResolvedFile { path: f.path, strategy })
        })
        .collect()
}

// ── Reconcile: decisions and texts ──────────────────────────────────────────

fn merge_plan(plan: SyncMergePlan) -> Result<MergePlan> {
    let entries = plan
        .entries
        .into_iter()
        .map(|e| {
            let outcome = MergeOutcome::ALL
                .into_iter()
                .find(|o| o.as_str() == e.outcome)
                .ok_or_else(|| failure(format!("unknown merge outcome: {}", e.outcome)))?;
            Ok(MergeEntry { path: e.path, outcome, local_variant_path: e.local_variant_path })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(MergePlan { entries, combined: plan.combined, flagged: plan.flagged })
}

/// The message for the reconcile's squashed commit.
#[napi]
pub fn sync_reconcile_commit_message(
    local_count: f64,
    remote_count: f64,
    plan: SyncMergePlan,
) -> Result<String> {
    Ok(reconcile::reconcile_commit_message(local_count, remote_count, &merge_plan(plan)?))
}

/// The steady-state resolution commit's message.
#[napi]
pub fn sync_resolution_commit_message(files: Vec<SyncResolvedFile>) -> Result<String> {
    Ok(reconcile::resolution_commit_message(&resolved_files(files)?))
}

/// How a strategy reads in the commit body and the UI.
#[napi]
pub fn sync_resolution_strategy_label(strategy: String) -> Result<String> {
    let parsed = ResolutionStrategy::parse(&strategy)
        .ok_or_else(|| failure(format!("unknown resolution strategy: {strategy}")))?;
    Ok(parsed.label().to_owned())
}

// ── Reconcile: trees ────────────────────────────────────────────────────────

// ── Conflicts ───────────────────────────────────────────────────────────────

// ── Git ─────────────────────────────────────────────────────────────────────

/// One sync git operation. `op` names it (`isUsable`, `ensureRemote`,
/// `clone`, `hasRemoteCommits`, `hasRemoteChanges`, `stageAll`, `commit`,
/// `pull`, `push`, `pushTag`, `tag`, `headSha`, `fetchHeadSha`, `readTree`,
/// `defaultBranch`, `setHeadToBranch`, `resetMixed`, `conflictedFiles`,
/// `add`, `checkoutTheirs`); the other fields are its arguments.
#[napi(object)]
pub struct SyncGitOp {
    pub op: String,
    pub remote: Option<String>,
    pub message: Option<String>,
    pub name: Option<String>,
    pub rev: Option<String>,
    pub branch: Option<String>,
    pub file: Option<String>,
    pub ignore: Option<Vec<String>>,
}

/// What a sync git operation answered; only its field is set.
#[napi(object)]
pub struct SyncGitAnswer {
    pub flag: Option<bool>,
    pub text: Option<String>,
    /// `ensureRemote`: `unchanged`, `updated` or `added`.
    pub remote_change: Option<String>,
    pub files: Option<Vec<String>>,
    pub tree: Option<Vec<SyncTreeFile>>,
}

fn sync_git_request(op: SyncGitOp) -> Result<SyncGitRequest> {
    fn need(value: Option<String>, field: &str, op: &str) -> Result<String> {
        value.ok_or_else(|| failure(format!("sync git {op}: missing {field}")))
    }
    let name = op.op.as_str();
    Ok(match name {
        "isUsable" => SyncGitRequest::IsUsable,
        "ensureRemote" => SyncGitRequest::EnsureRemote { remote: need(op.remote, "remote", name)? },
        "clone" => SyncGitRequest::Clone { remote: need(op.remote, "remote", name)? },
        "hasRemoteCommits" => SyncGitRequest::HasRemoteCommits,
        "hasRemoteChanges" => SyncGitRequest::HasRemoteChanges,
        "stageAll" => SyncGitRequest::StageAll { ignore: op.ignore.unwrap_or_default() },
        "commit" => SyncGitRequest::Commit { message: need(op.message, "message", name)? },
        "pull" => SyncGitRequest::Pull,
        "push" => SyncGitRequest::Push,
        "pushTag" => SyncGitRequest::PushTag { tag: need(op.name, "name", name)? },
        "tag" => SyncGitRequest::Tag {
            name: need(op.name, "name", name)?,
            rev: need(op.rev, "rev", name)?,
        },
        "headSha" => SyncGitRequest::HeadSha,
        "fetchHeadSha" => SyncGitRequest::FetchHeadSha,
        "readTree" => SyncGitRequest::ReadTree {
            rev: need(op.rev, "rev", name)?,
            ignore: op.ignore.unwrap_or_default(),
        },
        "defaultBranch" => SyncGitRequest::DefaultBranch,
        "setHeadToBranch" => {
            SyncGitRequest::SetHeadToBranch { branch: need(op.branch, "branch", name)? }
        }
        "resetMixed" => SyncGitRequest::ResetMixed { rev: need(op.rev, "rev", name)? },
        "conflictedFiles" => SyncGitRequest::ConflictedFiles,
        "add" => SyncGitRequest::Add { file: need(op.file, "file", name)? },
        "checkoutTheirs" => SyncGitRequest::CheckoutTheirs { file: need(op.file, "file", name)? },
        other => return Err(failure(format!("unknown sync git op: {other}"))),
    })
}

fn answer(response: SyncGitResponse) -> SyncGitAnswer {
    let mut out =
        SyncGitAnswer { flag: None, text: None, remote_change: None, files: None, tree: None };
    match response {
        SyncGitResponse::Done => {}
        SyncGitResponse::Flag(flag) => out.flag = Some(flag),
        SyncGitResponse::Text(text) => out.text = text,
        SyncGitResponse::Remote(change) => out.remote_change = Some(change.as_str().to_owned()),
        SyncGitResponse::Files(files) => out.files = Some(files),
        SyncGitResponse::Tree(tree) => {
            out.tree = Some(
                tree.into_iter()
                    .map(|(path, bytes)| SyncTreeFile { path, bytes: bytes.into() })
                    .collect(),
            )
        }
    }
    out
}

/// Run one sync git operation in the mirror at `dir`.
#[napi]
pub async fn sync_git_run(dir: String, op: SyncGitOp) -> Result<SyncGitAnswer> {
    let request = sync_git_request(op)?;
    with_repo(dir, move |repo| {
        run_request(&mut MirrorRunner::new(repo), &request).map(answer).map_err(failure)
    })
    .await
}

// ── A whole sync ────────────────────────────────────────────────────────────
