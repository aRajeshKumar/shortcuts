//! Copies in a project's files folder of files kept elsewhere: in a person's
//! cloud storage, or an artifact. They follow their source and are read-only.
//!
//! The list is `linked-files.json` beside the project's `group.json`. It
//! changes, together with the copies, under `repo_groups::lock`.

use std::fs;
use std::io::ErrorKind;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::project_files::{resolve, MAX_BYTES};
use super::{join, make_dir, write_file, OpError};
use crate::forge_skills::node_path::dirname;
use crate::repo_groups::file::group_root;
use crate::repo_groups::lock::lock;
use crate::settings_files::write_atomic;

pub const FILE_NAME: &str = "linked-files.json";

/// Where a copy comes from.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Source {
    /// A file in the cloud storage of a connected account.
    Storage {
        provider: String,
        account: String,
        file: String,
    },
    Artifact {
        document: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    /// Of the copy, in the files folder.
    pub path: String,
    pub source: Source,
    /// Where the person opens the source. Empty of an artifact.
    #[serde(default)]
    pub web_url: String,
    /// The source's version that the copy has.
    pub version: String,
    /// Of the copy's bytes, which tells when something else wrote it.
    pub sha256: String,
    /// When the source was last read, ISO 8601.
    pub checked_at: String,
    /// Why the source couldn't be read since. The copy stays as it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct List {
    files: Vec<Link>,
}

fn list_path(data_dir: &str, project: &str) -> String {
    join(&group_root(data_dir, project), &[FILE_NAME])
}

fn unusable(why: impl std::fmt::Display) -> OpError {
    OpError::new("error", format!("Can't use {FILE_NAME}: {why}"))
}

pub fn read(data_dir: &str, project: &str) -> Result<Vec<Link>, OpError> {
    match fs::read(list_path(data_dir, project)) {
        Ok(text) => serde_json::from_slice::<List>(&text).map(|list| list.files).map_err(unusable),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(unusable(error)),
    }
}

/// Changes the list. Nobody else changes it, or the copies, meanwhile.
pub fn change<T>(
    data_dir: &str,
    project: &str,
    edit: impl FnOnce(&mut Vec<Link>) -> Result<T, OpError>,
) -> Result<T, OpError> {
    let _held = lock(data_dir).map_err(|error| unusable(format!("{error:?}")))?;
    let before = read(data_dir, project)?;
    let mut files = before.clone();
    let done = edit(&mut files)?;
    if files != before {
        let text = serde_json::to_string_pretty(&List { files }).map_err(unusable)?;
        write_atomic(&list_path(data_dir, project), &text).map_err(unusable)?;
    }
    Ok(done)
}

/// The projects that have such copies.
pub fn projects(data_dir: &str) -> Vec<String> {
    let repos = fs::read_dir(join(data_dir, &["repos"])).into_iter().flatten().flatten();
    let has = repos.filter(|repo| repo.path().join(FILE_NAME).is_file());
    has.map(|repo| repo.file_name().to_string_lossy().into_owned()).collect()
}

/// Whether `path` is `folder` or in it.
fn is_under(path: &str, folder: &str) -> bool {
    path.strip_prefix(folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The links of what is at `path`: the file's own, or those in the folder.
pub fn under<'a>(links: &'a [Link], path: &'a str) -> impl Iterator<Item = &'a Link> {
    links.iter().filter(move |link| is_under(&link.path, path))
}

pub fn removed(links: &mut Vec<Link>, path: &str) {
    links.retain(|link| !is_under(&link.path, path));
}

pub fn moved(links: &mut Vec<Link>, from: &str, to: &str) {
    if from == to {
        return;
    }
    // Left from a copy that something else removed.
    removed(links, to);
    for link in links.iter_mut().filter(|link| is_under(&link.path, from)) {
        link.path = format!("{to}{}", &link.path[from.len()..]);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Copied {
    AsWritten,
    /// Something else wrote the file.
    Changed,
    /// Something else removed the file.
    Missing,
}

/// What became of a copy since it was written.
pub fn state(root: &str, link: &Link) -> Result<Copied, OpError> {
    let path = resolve(root, &link.path)?.absolute;
    match fs::read(&path) {
        Ok(bytes) if hash(&bytes) == link.sha256 => Ok(Copied::AsWritten),
        Ok(_) => Ok(Copied::Changed),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Copied::Missing),
        Err(error) => Err(OpError::fs(&error, "open", &path, None)),
    }
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Writes a copy, read-only, in one step. Answers its hash.
pub fn write(root: &str, path: &str, bytes: &[u8]) -> Result<String, OpError> {
    if bytes.len() > MAX_BYTES {
        let most = MAX_BYTES / (1024 * 1024);
        return Err(OpError::new("path", format!("Files can be at most {most} MB")));
    }
    make_dir(root)?;
    let target = resolve(root, path)?.absolute;
    make_dir(&dirname(&target))?;
    // Beside the folder, not in it, so nobody sees half a file.
    let part = format!("{root}.{}.tmp", uuid::Uuid::new_v4().simple());
    let written = write_file(&part, bytes).and_then(|()| {
        set_read_only(&part, true)?;
        // Windows replaces no read-only file.
        if fs::metadata(&target).is_ok_and(|meta| meta.is_file()) {
            set_read_only(&target, false)?;
        }
        fs::rename(&part, &target).map_err(|e| OpError::fs(&e, "rename", &part, Some(&target)))
    });
    if let Err(error) = written {
        let _ = set_read_only(&part, false);
        let _ = fs::remove_file(&part);
        return Err(error);
    }
    Ok(hash(bytes))
}

fn set_read_only(path: &str, read_only: bool) -> Result<(), OpError> {
    let failed = |e: std::io::Error| OpError::fs(&e, "chmod", path, None);
    let mut permissions = fs::metadata(path).map_err(failed)?.permissions();
    #[cfg(unix)]
    std::os::unix::fs::PermissionsExt::set_mode(
        &mut permissions,
        if read_only { 0o444 } else { 0o644 },
    );
    #[cfg(not(unix))]
    permissions.set_readonly(read_only);
    fs::set_permissions(path, permissions).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(path: &str) -> Link {
        Link {
            path: path.into(),
            source: Source::Artifact { document: "d".into() },
            web_url: String::new(),
            version: "1".into(),
            sha256: String::new(),
            checked_at: String::new(),
            error: None,
        }
    }

    #[test]
    fn links_follow_moves_and_removals() {
        let mut links = vec![link("a/b.md"), link("ab.md"), link("a/c/d.md")];
        moved(&mut links, "a", "x/y");
        let paths = |links: &[Link]| links.iter().map(|l| l.path.clone()).collect::<Vec<_>>();
        assert_eq!(paths(&links), ["x/y/b.md", "ab.md", "x/y/c/d.md"]);
        moved(&mut links, "ab.md", "z.md");
        removed(&mut links, "x/y/c");
        assert_eq!(paths(&links), ["x/y/b.md", "z.md"]);
    }

    #[test]
    fn a_copy_is_read_only_replaced_and_notices_other_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("files").to_string_lossy().into_owned();
        let mut copy = link("in/a.md");
        copy.sha256 = write(&root, &copy.path, b"one").unwrap();
        let file = dir.path().join("files/in/a.md");
        assert!(fs::metadata(&file).unwrap().permissions().readonly());
        assert_eq!(state(&root, &copy), Ok(Copied::AsWritten));
        let again = write(&root, &copy.path, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        assert_eq!(state(&root, &copy), Ok(Copied::Changed));
        copy.sha256 = again;
        assert_eq!(state(&root, &copy), Ok(Copied::AsWritten));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1, "no part is left");
        fs::remove_file(&file).unwrap();
        assert_eq!(state(&root, &copy), Ok(Copied::Missing));
        assert!(write(&root, "../out.md", b"").is_err());
    }

    #[test]
    fn the_list_is_kept_and_names_its_projects() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().to_str().unwrap();
        assert_eq!(read(data_dir, "group-a").unwrap(), []);
        change(data_dir, "group-b", |_| Ok(())).unwrap();
        assert!(projects(data_dir).is_empty());
        change(data_dir, "group-a", |links| {
            links.push(link("a.md"));
            Ok(())
        })
        .unwrap();
        assert_eq!(read(data_dir, "group-a").unwrap(), [link("a.md")]);
        assert_eq!(projects(data_dir), ["group-a"]);
        fs::write(list_path(data_dir, "group-a"), "{").unwrap();
        assert!(change(data_dir, "group-a", |_| Ok(())).is_err());
    }
}
