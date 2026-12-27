//! The mirror's git operations of the notes sync, with real git: a bare
//! `remote`, a `source` that pushes to it, and the `mirror` under test.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use coc_native_core::forge_git::repo::RepoGit;
use coc_native_core::notes_sync::git::{MirrorRunner, RemoteChange, SyncGit};
use tempfile::TempDir;

fn git(dir: &Path, args: &[&str]) -> String {
    let done = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8(done.stdout).unwrap().trim_end().to_owned()
}

fn identity(dir: &Path) {
    for (key, value) in [
        ("user.email", "sync-test@example.test"),
        ("user.name", "Sync Test"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
    ] {
        git(dir, &["config", key, value]);
    }
}

fn commit(dir: &Path, files: &[(&str, &[u8])], message: &str) -> String {
    for (name, content) in files {
        let file = dir.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", message]);
    git(dir, &["rev-parse", "HEAD"])
}

fn push(dir: &Path, files: &[(&str, &[u8])], message: &str) -> String {
    let made = commit(dir, files, message);
    git(dir, &["push", "-q", "origin", "HEAD"]);
    made
}

struct World(TempDir);

impl World {
    fn new() -> Self {
        let world = Self(tempfile::tempdir().unwrap());
        git(world.0.path(), &["init", "-q", "--bare", "--initial-branch=main", "remote.git"]);
        world
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }

    fn remote(&self) -> String {
        self.path("remote.git").to_str().unwrap().to_owned()
    }

    fn clone(&self, name: &str) -> PathBuf {
        git(self.0.path(), &["clone", "-q", &self.remote(), name]);
        let dir = self.path(name);
        identity(&dir);
        dir
    }

    /// A repo that is no clone of the remote.
    fn plain(&self, name: &str) -> PathBuf {
        git(self.0.path(), &["init", "-q", "--initial-branch=main", name]);
        let dir = self.path(name);
        identity(&dir);
        dir
    }

    /// A mirror whose `note.md` changed on both sides since the last sync.
    fn diverged(&self) -> PathBuf {
        let source = self.clone("source");
        push(&source, &[("note.md", b"base\n"), ("same.md", b"same\n")], "first");
        let mirror = self.clone("mirror");
        push(&source, &[("note.md", b"theirs\n")], "theirs");
        commit(&mirror, &[("note.md", b"ours\n")], "ours");
        mirror
    }
}

fn with<T>(dir: &Path, work: impl FnOnce(&mut SyncGit<'_, MirrorRunner<'_>>) -> T) -> T {
    let repo = RepoGit::open(dir.to_str().unwrap(), None);
    let mut runner = MirrorRunner::new(&repo);
    work(&mut SyncGit::new(&mut runner))
}

fn read(dir: &Path, name: &str) -> String {
    fs::read_to_string(dir.join(name)).unwrap()
}

#[test]
fn a_tree_is_read_byte_for_byte_at_any_commit() {
    let world = World::new();
    let source = world.clone("source");
    // The mirror writes what it reads back to disk: bytes that are no text and
    // blank lines at the end must stay.
    let image: &[u8] = &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0xff, 0xfe, 0x00, 0x1a];
    let first = push(&source, &[("logo.png", image), ("a note.md", b"# note\n\n\n")], "first");
    push(&source, &[("a note.md", b"second\n"), ("a/b/deep.md", b"deep\n")], "second");
    let locks: &[(&str, &[u8])] = &[(".lock", b"1"), ("sub/.lock", b"2")];
    push(&source, locks, "locks");
    let tree = |rev: &str| {
        let mut tree = with(&source, |git| git.read_tree(rev, &[".lock".into()])).unwrap();
        tree.sort();
        tree
    };
    let file = |name: &str, bytes: &[u8]| (name.to_owned(), bytes.to_vec());
    assert_eq!(tree(&first), [file("a note.md", b"# note\n\n\n"), file("logo.png", image)]);
    assert_eq!(
        tree("HEAD"),
        [file("a note.md", b"second\n"), file("a/b/deep.md", b"deep\n"), file("logo.png", image)]
    );
}

#[test]
fn a_pull_says_whether_it_left_a_conflict() {
    let world = World::new();
    let mirror = world.diverged();
    with(&mirror, |git| {
        assert_eq!(git.pull(), Ok(true));
        assert!(read(&mirror, "note.md").contains("<<<<<<<"));
        // A tick that starts in the middle of that merge says the same.
        assert!(mirror.join(".git/MERGE_HEAD").exists());
        assert_eq!(git.pull(), Ok(true));
        assert_eq!(git.conflicted_files().unwrap(), ["note.md"]);

        git.checkout_theirs("note.md").unwrap();
        assert_eq!(read(&mirror, "note.md"), "theirs\n");
        assert!(git.conflicted_files().unwrap().is_empty());
    });
}

#[test]
fn a_pull_without_a_conflict_brings_the_other_side() {
    let world = World::new();
    let source = world.clone("source");
    let early = world.clone("early");
    assert_eq!(with(&early, |git| git.pull()), Ok(false), "an empty remote has nothing to pull");
    push(&source, &[("a.md", b"base\n")], "first");
    let mirror = world.clone("mirror");
    push(&source, &[("b.md", b"theirs\n")], "theirs");
    commit(&mirror, &[("c.md", b"ours\n")], "ours");
    assert_eq!(with(&mirror, |git| git.pull()), Ok(false));
    assert!(mirror.join("b.md").exists() && mirror.join("c.md").exists());

    // Histories without a common commit are for the caller to decide about.
    let orphan = world.plain("orphan");
    git(&orphan, &["remote", "add", "origin", &world.remote()]);
    commit(&orphan, &[("own.md", b"own\n")], "own");
    let failed = with(&orphan, |git| git.pull()).unwrap_err();
    assert!(failed.starts_with("git pull ") && failed.contains(" failed: "), "{failed}");
}

#[test]
fn a_mirror_is_usable_when_it_is_a_clone_with_whole_refs() {
    let world = World::new();
    // No commit yet is no damage: a rebuild every tick would never end.
    let empty = world.clone("empty");
    assert!(with(&empty, |git| git.is_usable()));
    push(&world.clone("source"), &[("note.md", b"hello\n")], "first");

    let fresh = world.path("fresh");
    fs::create_dir(&fresh).unwrap();
    with(&fresh, |git| {
        assert!(!git.is_usable());
        git.clone_remote(&world.remote()).unwrap();
        assert!(git.is_usable());
    });
    // Git for Windows turns the line ends of a clone.
    assert_eq!(read(&fresh, "note.md").replace("\r\n", "\n"), "hello\n");
    let lost = format!("{}1\n", "0".repeat(39));
    fs::write(fresh.join(".git/refs/heads/main"), lost).unwrap();
    assert!(!with(&fresh, |git| git.is_usable()));
}

#[test]
fn origin_is_added_and_follows_a_changed_address() {
    let world = World::new();
    let plain = world.plain("plain");
    let other = world.path("other.git").to_str().unwrap().to_owned();
    with(&plain, |mirror| {
        assert_eq!(mirror.default_branch(), None);
        assert!(!mirror.has_remote_commits() && !mirror.has_remote_changes());
        assert_eq!(mirror.ensure_remote(&world.remote()), Ok(RemoteChange::Added));
        assert_eq!(git(&plain, &["remote", "get-url", "origin"]), world.remote());
        assert_eq!(mirror.ensure_remote(&other), Ok(RemoteChange::Updated));
        assert_eq!(git(&plain, &["remote", "get-url", "origin"]), other);
        assert_eq!(mirror.ensure_remote(&other), Ok(RemoteChange::Unchanged));
    });
}

#[test]
fn remote_changes_are_seen_until_they_are_pulled() {
    let world = World::new();
    let source = world.clone("source");
    let mirror = world.clone("mirror");
    with(&mirror, |git| {
        assert!(!git.has_remote_commits());
        push(&source, &[("note.md", b"first\n")], "first");
        assert!(git.has_remote_commits() && git.has_remote_changes());
        assert_eq!(git.pull(), Ok(false));
        assert!(!git.has_remote_changes());
        assert_eq!(git.default_branch().as_deref(), Some("main"));

        let second = push(&source, &[("note.md", b"second\n")], "second");
        assert!(git.has_remote_changes());
        assert_eq!(git.fetch_head_sha().unwrap(), second);
        assert_ne!(git.head_sha().unwrap(), second);
    });
}

#[test]
fn changes_are_staged_committed_tagged_and_pushed() {
    let world = World::new();
    let mirror = world.clone("mirror");
    let first = push(&mirror, &[("note.md", b"first\n")], "first");
    let ignore = [".lock".to_owned()];
    with(&mirror, |sync| {
        assert_eq!(sync.stage_all(&ignore), Ok(false));
        fs::write(mirror.join("new note.md"), "added\n").unwrap();
        fs::write(mirror.join(".lock"), "123").unwrap();
        assert_eq!(sync.stage_all(&ignore), Ok(true));
        assert_eq!(git(&mirror, &["diff", "--cached", "--name-only"]), "new note.md");

        sync.commit("sync from a test").unwrap();
        sync.push().unwrap();
        sync.tag("backup-1", "HEAD").unwrap();
        sync.push_tag("backup-1").unwrap();
        let remote = world.path("remote.git");
        assert_eq!(git(&remote, &["tag"]), "backup-1");
        assert_eq!(git(&remote, &["log", "-1", "--pretty=%s", "main"]), "sync from a test");

        // Neither of these touches the files.
        git(&mirror, &["branch", "other"]);
        sync.set_head_to_branch("other").unwrap();
        assert_eq!(git(&mirror, &["symbolic-ref", "HEAD"]), "refs/heads/other");
        sync.reset_mixed(&first).unwrap();
        assert_eq!(sync.head_sha().unwrap(), first);
        assert_eq!(read(&mirror, "new note.md"), "added\n");
    });
}
