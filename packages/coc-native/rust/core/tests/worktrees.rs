//! The worktrees CoC makes for isolated runs, with real git in throwaway repos.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use coc_native_core::forge_git::repo::RepoGit;
use coc_native_core::ralph::json::Js;
use coc_native_core::sqlite::Database;
use coc_native_core::store::schema;
use coc_native_core::worktrees::Worktrees;
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::chat_database;

fn git(dir: &Path, args: &[&str]) -> String {
    let done = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8(done.stdout).unwrap().trim_end().to_owned()
}

fn new_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    for (key, value) in [
        ("user.email", "test@example.test"),
        ("user.name", "Test"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
    ] {
        git(dir, &["config", key, value]);
    }
    commit(dir, "README.md");
}

/// Commits a new file and answers the commit.
fn commit(dir: &Path, name: &str) -> String {
    fs::write(dir.join(name), "hello\n").unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", name]);
    git(dir, &["rev-parse", "HEAD"])
}

struct Made {
    dir: TempDir,
    database: Database,
    worktrees: Worktrees,
}

impl Made {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        new_repo(&dir.path().join("app"));
        let database = chat_database::open();
        schema::initialize(&database).unwrap();
        let data = dir.path().join("data");
        let worktrees = Worktrees::new(database.clone(), data.to_str().unwrap()).unwrap();
        Self { dir, database, worktrees }
    }

    fn source(&self) -> PathBuf {
        self.dir.path().join("app")
    }

    fn repo(&self) -> RepoGit<'static> {
        RepoGit::open(self.source().to_str().unwrap(), None)
    }

    fn create_in(&self, repo: &RepoGit, input: Value) -> Result<Value, String> {
        let input = Js::parse(&input.to_string()).unwrap();
        match self.worktrees.create(repo, &input) {
            Ok(made) => Ok(value(&made)["worktree"].take()),
            Err(error) => Err(error.message),
        }
    }

    fn create(&self, input: Value) -> Result<Value, String> {
        self.create_in(&self.repo(), input)
    }

    fn remove(&self, id: &str) -> Result<Value, String> {
        match self.worktrees.remove("ws-a", id, Some(&self.repo())) {
            Ok(removed) => Ok(value(&removed)),
            Err(error) => Err(error.message),
        }
    }

    /// `id status` of each record of a workspace.
    fn listed(&self, workspace: &str) -> Vec<String> {
        let records = self.worktrees.list(workspace).unwrap();
        let text = |record: &Js, key| record.prop(key).js_string();
        records.iter().map(|r| format!("{} {}", text(r, "id"), text(r, "status"))).collect()
    }
}

fn value(js: &Js) -> Value {
    serde_json::from_str(&js.stringify().unwrap()).unwrap()
}

fn path(worktree: &Value) -> PathBuf {
    worktree["path"].as_str().unwrap().into()
}

#[test]
fn a_worktree_is_a_checkout_of_its_own_on_its_own_branch() {
    let made = Made::new();
    let head = git(&made.source(), &["rev-parse", "HEAD"]);
    let branch = git(&made.source(), &["rev-parse", "--abbrev-ref", "HEAD"]);
    let input = json!({ "workspaceId": "ws-a", "runId": "run-1", "slug": "My Work Item!" });
    let worktree = made.create(input).unwrap();

    assert_eq!(worktree["baseSha"], head);
    assert_eq!(worktree.get("baseRef"), None);
    assert_eq!((&worktree["status"], &worktree["sourceDirty"]), (&json!("active"), &json!(false)));
    let of_its_own = worktree["branch"].as_str().unwrap();
    let hex = of_its_own.strip_prefix("coc/my-work-item-").unwrap();
    assert!(hex.len() == 8 && hex.bytes().all(|b| b.is_ascii_hexdigit()), "{of_its_own}");
    let place = ["data", "repos", "ws-a", "git-worktrees", "run-1"];
    let place = place.iter().fold(made.dir.path().to_owned(), |dir, part| dir.join(part));
    assert_eq!(path(&worktree), place);
    assert!(place.join("README.md").is_file());
    assert_eq!(git(&place, &["rev-parse", "--abbrev-ref", "HEAD"]), of_its_own);

    // The source is as it was.
    assert_eq!(git(&made.source(), &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&made.source(), &["rev-parse", "--abbrev-ref", "HEAD"]), branch);
    assert_eq!(git(&made.source(), &["status", "--porcelain"]), "");
}

#[test]
fn a_worktree_starts_at_a_branch_a_commit_or_a_tag() {
    let made = Made::new();
    let first = git(&made.source(), &["rev-parse", "HEAD"]);
    git(&made.source(), &["branch", "feature-base"]);
    git(&made.source(), &["tag", "-a", "v1", "-m", "one"]);
    commit(&made.source(), "second.txt");
    for (at, base) in ["feature-base", first.as_str(), " v1 "].iter().enumerate() {
        let run = format!("run-{at}");
        let input = json!({ "workspaceId": "ws-a", "runId": run, "baseRef": base });
        let worktree = made.create(input).unwrap();
        assert_eq!(worktree["baseSha"], first, "{base}");
        assert_eq!(worktree["baseRef"], base.trim());
        assert!(!path(&worktree).join("second.txt").exists());
    }
}

#[test]
fn a_refused_worktree_leaves_nothing_behind() {
    let made = Made::new();
    let bad = json!({ "workspaceId": "ws-a", "runId": "bad", "baseRef": "no-such-ref" });
    let refused = made.create(bad).unwrap_err();
    assert!(refused.contains("does not resolve"), "{refused}");
    let plain = made.dir.path().join("plain");
    fs::create_dir(&plain).unwrap();
    let plain = RepoGit::open(plain.to_str().unwrap(), None);
    let input = json!({ "workspaceId": "ws-a", "runId": "plain" });
    let refused = made.create_in(&plain, input).unwrap_err();
    assert!(refused.contains("Not a Git repository"), "{refused}");

    assert!(made.listed("ws-a").is_empty());
    assert!(!made.dir.path().join("data").exists());
    assert_eq!(git(&made.source(), &["worktree", "list"]).lines().count(), 1);
}

#[test]
fn uncommitted_changes_stay_in_the_source_with_a_warning() {
    let made = Made::new();
    fs::write(made.source().join("dirty.txt"), "uncommitted\n").unwrap();
    let worktree = made.create(json!({ "workspaceId": "ws-a", "runId": "run-1" })).unwrap();
    assert_eq!(worktree["sourceDirty"], true);
    let warning = worktree["sourceDirtyWarning"].as_str().unwrap();
    assert!(warning.contains("uncommitted changes"), "{warning}");
    assert!(path(&worktree).is_dir() && !path(&worktree).join("dirty.txt").exists());
    assert!(git(&made.source(), &["status", "--porcelain"]).contains("dirty.txt"));
}

#[test]
fn records_belong_to_a_workspace_and_come_newest_first_after_a_restart() {
    let mut made = Made::new();
    for (workspace, run) in [("ws-a", "a-first"), ("ws-b", "other"), ("ws-a", "b-second")] {
        made.create(json!({ "workspaceId": workspace, "runId": run })).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let data = made.dir.path().join("data");
    made.worktrees = Worktrees::new(made.database.clone(), data.to_str().unwrap()).unwrap();
    assert_eq!(made.listed("ws-a"), ["b-second active", "a-first active"]);
    assert_eq!(made.listed("ws-b"), ["other active"]);
}

#[test]
fn removing_keeps_the_branch_and_never_loses_changes() {
    let made = Made::new();
    let worktree = made.create(json!({ "workspaceId": "ws-a", "runId": "run-1" })).unwrap();
    let scratch = path(&worktree).join("scratch.txt");
    fs::write(&scratch, "wip\n").unwrap();
    assert!(made.remove("run-1").is_err());
    assert!(scratch.is_file());
    assert_eq!(made.listed("ws-a"), ["run-1 active"]);

    fs::remove_file(&scratch).unwrap();
    let removed = made.remove("run-1").unwrap();
    assert_eq!(removed["alreadyCleaned"], false);
    assert!(removed["worktree"]["cleanedAt"].as_str() >= worktree["createdAt"].as_str());
    assert!(!path(&worktree).exists());
    let branch = worktree["branch"].as_str().unwrap();
    assert!(git(&made.source(), &["branch", "--list", branch]).contains(branch));
    assert_eq!(made.listed("ws-a"), ["run-1 cleaned"]);

    assert_eq!(made.remove("run-1").unwrap()["alreadyCleaned"], true);
    let unknown = made.remove("nope").unwrap_err();
    assert!(unknown.contains("not found"), "{unknown}");
}

#[test]
fn a_worktree_is_made_even_when_its_submodule_cannot_be_fetched() {
    let made = Made::new();
    let library = made.dir.path().join("lib");
    new_repo(&library);
    let url = library.to_str().unwrap();
    let source = made.source();
    let allow = "protocol.file.allow=always";
    git(&source, &["-c", allow, "submodule", "add", "-q", url, "vendor/lib"]);
    git(&source, &["commit", "-q", "-m", "add lib"]);
    // Git takes no submodule from a folder by itself, so this one fails.
    let input = Js::parse(&json!({ "workspaceId": "ws-a", "runId": "run-1" }).to_string()).unwrap();
    let answer = value(&made.worktrees.create(&made.repo(), &input).ok().unwrap());
    assert!(answer["submoduleError"].as_str().unwrap().contains("submodule"), "{answer}");
    assert_eq!(answer["worktree"]["status"], "active");
    assert!(path(&answer["worktree"]).join("README.md").is_file());
}
