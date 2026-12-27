//! Deletes the copies CoC made of the removed skills in `retired.txt`, from its
//! global skills folder and from the folders providers load their own skills from.
//!
//! A copy goes only when each of its files is one CoC shipped (`retired.txt`),
//! so a skill the user wrote, changed or added files to stays.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use sha2::{Digest, Sha256};

use super::mirror::{has_marker, Layout};
use crate::forge_skills::node_fs::remove_all;

const RETIRED: &str = include_str!("retired.txt");

/// Files that appear in a skill's folder without anyone changing the skill:
/// CoC's marker, Finder's settings and Python's compiled scripts.
const NOT_OF_THE_SKILL: [&str; 3] = [".coc-skill.json", ".DS_Store", "__pycache__"];

fn shipped_files() -> impl Iterator<Item = (&'static str, &'static str)> {
    RETIRED.lines().filter(|line| !line.starts_with('#')).filter_map(|line| line.split_once(' '))
}

/// The removed skills whose copies are deleted.
pub fn retired_skills() -> BTreeSet<&'static str> {
    shipped_files().map(|(name, _)| name).collect()
}

/// Delete the untouched copies of retired skills in CoC's global skills
/// folder. Answers what was found: the skill, and why it could not be deleted.
pub fn remove_retired(skills_dir: &str) -> Vec<(&'static str, Result<(), String>)> {
    remove(Layout::Folders, skills_dir, false)
}

/// The same in a provider's folder, where CoC marks its copies.
pub fn remove_retired_mirrors(
    layout: Layout,
    dir: &str,
) -> Vec<(&'static str, Result<(), String>)> {
    remove(layout, dir, true)
}

fn remove(layout: Layout, dir: &str, marked: bool) -> Vec<(&'static str, Result<(), String>)> {
    let is_ours = |name: &&str| {
        let is_marked = !marked || has_marker(&layout.marker(dir, name));
        is_marked && is_as_shipped(name, Path::new(&layout.target(dir, name)))
    };
    let delete = |name: &str| {
        remove_all(&layout.target(dir, name))?;
        remove_all(&layout.marker(dir, name))
    };
    retired_skills().into_iter().filter(is_ours).map(|name| (name, delete(name))).collect()
}

/// Whether `path` is a file CoC shipped in the skill, or a folder with only
/// such files. A link, or anything that cannot be read, is not.
fn is_as_shipped(skill: &str, path: &Path) -> bool {
    let Ok(kind) = fs::symlink_metadata(path) else { return false };
    if kind.is_dir() {
        let Ok(entries) = fs::read_dir(path) else { return false };
        return entries.into_iter().all(|entry| {
            entry.is_ok_and(|entry| {
                NOT_OF_THE_SKILL.iter().any(|name| entry.file_name() == *name)
                    || is_as_shipped(skill, &entry.path())
            })
        });
    }
    kind.is_file()
        && fs::read(path).is_ok_and(|mut text| {
            text.retain(|byte| *byte != b'\r');
            let hash = format!("{:x}", Sha256::digest(&text));
            shipped_files().any(|file| file == (skill, hash.as_str()))
        })
}
