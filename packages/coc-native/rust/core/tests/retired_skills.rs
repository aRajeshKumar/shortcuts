//! `skills::retired` deletes the copies CoC made of skills it removed, and
//! nothing the user wrote, changed or added to.

use std::fs;
use std::path::Path;

use coc_native_core::forge_skills::bundled::BUNDLED_SKILLS_REGISTRY;
use coc_native_core::skills::mirror::{mirror_skills, Layout};
use coc_native_core::skills::retired::{remove_retired, remove_retired_mirrors, retired_skills};

const NAME: &str = "kb-refresh";

/// The `SKILL.md` CoC shipped, kept as a sample of the parser's tests.
fn shipped() -> String {
    let golden: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/skills/golden.json")).unwrap();
    let label = format!("repo: packages/forge/resources/bundled-skills/{NAME}/SKILL.md");
    let samples = golden.as_object().unwrap().values().filter_map(|v| v.as_array()).flatten();
    let sample = samples.into_iter().find(|sample| sample["label"] == label.as_str()).unwrap();
    sample["content"]["utf8"].as_str().unwrap().to_owned()
}

fn write(root: &Path, file: &str, text: &str) {
    let path = file.split('/').fold(root.to_path_buf(), |dir, part| dir.join(part));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn done(names: &[&'static str]) -> Vec<(&'static str, Result<(), String>)> {
    names.iter().map(|name| (*name, Ok(()))).collect()
}

#[test]
fn lists_only_skills_that_are_no_longer_shipped() {
    let retired = retired_skills();
    let names = ["coc-chat", "create-bug", "create-work-item", NAME, "update-work-item"];
    assert!(retired.iter().eq(names.iter()), "{retired:?}");
    assert!(!BUNDLED_SKILLS_REGISTRY.iter().any(|skill| retired.contains(skill.name)));
}

#[test]
fn deletes_an_untouched_copy() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().to_str().unwrap();
    // Windows may have checked the file out with CRLF.
    for text in [shipped(), shipped().replace('\n', "\r\n")] {
        write(temp.path(), "kb-refresh/SKILL.md", &text);
        write(temp.path(), "kb-refresh/.DS_Store", "Finder");
        write(temp.path(), "kb-refresh/scripts/__pycache__/a.pyc", "compiled");
        write(temp.path(), "rethink/SKILL.md", "still shipped");
        assert_eq!(remove_retired(dir), done(&[NAME]));
        assert!(!temp.path().join(NAME).exists());
        assert!(temp.path().join("rethink").exists());
        assert_eq!(remove_retired(dir), []);
    }
}

#[test]
fn keeps_what_the_user_wrote_changed_or_added_to() {
    for files in [
        vec![("kb-refresh/SKILL.md", "my own".to_owned())],
        vec![("kb-refresh/SKILL.md", shipped() + "one more line\n")],
        vec![
            ("kb-refresh/SKILL.md", shipped()),
            ("kb-refresh/references/mine.md", "notes".to_owned()),
        ],
        // The text of another skill.
        vec![("create-bug/SKILL.md", shipped())],
    ] {
        let temp = tempfile::tempdir().unwrap();
        for (file, text) in &files {
            write(temp.path(), file, text);
        }
        assert_eq!(remove_retired(temp.path().to_str().unwrap()), []);
        for (file, _) in &files {
            assert!(temp.path().join(file).exists(), "{file}");
        }
    }
}

#[cfg(unix)]
#[test]
fn keeps_a_link_to_a_folder_elsewhere() {
    let temp = tempfile::tempdir().unwrap();
    write(temp.path(), "elsewhere/SKILL.md", &shipped());
    let skills = temp.path().join("skills");
    fs::create_dir(&skills).unwrap();
    std::os::unix::fs::symlink(temp.path().join("elsewhere"), skills.join(NAME)).unwrap();
    assert_eq!(remove_retired(skills.to_str().unwrap()), []);
    assert!(skills.join(NAME).join("SKILL.md").exists());
}

#[test]
fn deletes_only_the_marked_copies_of_a_provider() {
    for (layout, file, marker) in [
        (Layout::Folders, "kb-refresh/SKILL.md", "kb-refresh/.coc-skill.json"),
        (Layout::Commands, "kb-refresh.md", ".coc-kb-refresh.json"),
    ] {
        let temp = tempfile::tempdir().unwrap();
        write(temp.path(), "skills/kb-refresh/SKILL.md", &shipped());
        let provider = temp.path().join("provider");
        let dir = provider.to_str().unwrap();
        mirror_skills(layout, temp.path().join("skills").to_str().unwrap(), dir).unwrap();
        assert!(provider.join(file).exists() && provider.join(marker).exists());

        assert_eq!(remove_retired_mirrors(layout, dir), done(&[NAME]));
        assert!(!provider.join(file).exists() && !provider.join(marker).exists());

        write(&provider, file, &shipped());
        assert_eq!(remove_retired_mirrors(layout, dir), [], "without the marker it is the user's");
        assert!(provider.join(file).exists());
    }
}
