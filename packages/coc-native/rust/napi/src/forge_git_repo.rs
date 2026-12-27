//! forge's repository git runner, routed reads, PR git operations, worktree
//! argument plans and the git ops store (`coc_native_core::forge_git::{repo,
//! pull_request, ops_store}`). Each call resolves the repository's route
//! (host or WSL distro) and `safe.directory` entry, then runs on a blocking
//! worker.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use coc_native_core::forge_git::repo::{ExecOptions, RepoGit};
use coc_native_core::forge_git::safe_directory;
use napi::bindgen_prelude::{Env, Error, PromiseRaw, Result, Status};
use napi_derive::napi;

fn failure(message: impl ToString) -> Error {
    Error::new(Status::GenericFailure, message.to_string())
}

type Pairs = Vec<(String, String)>;

fn pairs(env: Option<Vec<Vec<String>>>) -> Pairs {
    env.unwrap_or_default()
        .into_iter()
        .filter_map(|pair| match pair.as_slice() {
            [key, value] => Some((key.clone(), value.clone())),
            _ => None,
        })
        .collect()
}

/// Resolve the route and `safe.directory` entry, then run `job` with the
/// repository on a blocking worker.
pub(crate) async fn with_repo<T: Send + 'static>(
    repo_root: String,
    job: impl FnOnce(&RepoGit) -> Result<T> + Send + 'static,
) -> Result<T> {
    let safe_directory = safe_directory::entry_for(&repo_root).await;
    napi::tokio::task::spawn_blocking(move || {
        let repo = RepoGit::open(repo_root, safe_directory);
        job(&repo)
    })
    .await
    .map_err(failure)?
}

/// Cancels one `forgeGitExec` (its `AbortSignal`).
#[napi]
pub struct ForgeGitCancellation {
    pub(crate) flag: Arc<AtomicBool>,
}

#[napi]
impl ForgeGitCancellation {
    #[napi(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        ForgeGitCancellation { flag: Arc::new(AtomicBool::new(false)) }
    }

    #[napi]
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::Release);
    }
}

/// `execGitAsync`'s options, already defaulted by the wrapper.
#[napi(object)]
pub struct ForgeGitExecOptions {
    pub timeout: u32,
    /// Bytes of output kept; absent means 50 MiB on the host, 1 MiB on WSL.
    pub max_buffer: Option<u32>,
    pub cwd: Option<String>,
    /// `[key, value]` pairs in the caller's order.
    pub env: Option<Vec<Vec<String>>>,
    /// Add the repository's `safe.directory` entry first.
    pub safe_directory: bool,
    /// Translate path-shaped arguments into a WSL distro's namespace.
    pub translate_args: bool,
}

/// Run `git <args>` for `repoRoot` (host or WSL) and resolve with stdout,
/// one trailing line ending removed; rejects `git <args> failed: <stderr>`.
#[napi(ts_return_type = "Promise<string>")]
pub fn forge_git_exec<'env>(
    env: &'env Env,
    repo_root: String,
    args: Vec<String>,
    options: ForgeGitExecOptions,
    cancellation: Option<&ForgeGitCancellation>,
) -> Result<PromiseRaw<'env, String>> {
    let exec = ExecOptions {
        timeout_ms: u64::from(options.timeout),
        max_buffer: options.max_buffer.map(|bytes| bytes as usize),
        cwd: options.cwd,
        env: pairs(options.env),
        safe_directory: options.safe_directory,
        translate_args: options.translate_args,
        cancellation: cancellation.map(|c| c.flag.clone()).into_iter().collect(),
        running: None,
    };
    env.spawn_future(async move {
        with_repo(repo_root, move |repo| repo.exec(&args, &exec).map_err(failure)).await
    })
}
