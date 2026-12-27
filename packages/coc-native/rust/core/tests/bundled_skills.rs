//! The skills CoC ships (`packages/coc/resources`): what the server and Ralph
//! read from them.

use std::path::{Path, PathBuf};

use coc_native_core::forge_skills::bundled::{version_from_file, BUNDLED_SKILLS_REGISTRY};
use coc_native_core::forge_skills::extract_skill_section;

fn folder(name: &str) -> PathBuf {
    let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../coc/resources");
    resources.join("bundled-skills").join(name)
}

fn skill(name: &str) -> String {
    std::fs::read_to_string(folder(name).join("SKILL.md")).unwrap().replace("\r\n", "\n")
}

fn section(content: &str, name: &str) -> String {
    let section = extract_skill_section(content, name).unwrap();
    assert!(!section.trim().is_empty(), "{name}");
    section
}

fn holds(content: &str, words: &[&str]) {
    for word in words {
        assert!(content.contains(word), "{word}");
    }
}

fn has_fields(content: &str, fields: &[&str]) {
    let spaced = content.split_whitespace().collect::<String>();
    for field in fields {
        assert!(spaced.contains(&format!("\"{field}\":")), "{field}");
    }
}

/// Every registered skill has its folder, and the file there names it and holds
/// a version that updates can compare.
#[test]
fn bundled_skills_match_the_registry() {
    for skill in BUNDLED_SKILLS_REGISTRY {
        let file = folder(skill.relative_path).join("SKILL.md");
        let content = std::fs::read_to_string(&file).unwrap();
        let name = format!("name: {}", skill.name);
        assert_eq!(content.lines().take(2).collect::<Vec<_>>(), ["---", &name]);
        let version = version_from_file(file.to_str().unwrap()).unwrap_or_default();
        let parts: Vec<&str> = version.split('.').collect();
        assert!(
            parts.len() == 3 && parts.iter().all(|part| part.parse::<u32>().is_ok()),
            "{name}: {version:?}"
        );
    }
}

#[test]
fn my_work_ships_its_skill() {
    let folder = folder("../my-work-skills/swe-1on1-notes");
    assert!(folder.join("SKILL.md").is_file());
}

/// `dreams` reads the answers to these two prompts.
#[test]
fn dream_names_the_fields_its_answers_are_read_by() {
    let content = skill("dream");
    let analyzer = section(&content, "analyzer");
    let critic = section(&content, "critic");
    assert!(analyzer.contains("{{dreamCardCategories}}"));
    assert!(!critic.contains("{{dreamCardCategories}}"));
    has_fields(
        &analyzer,
        &[
            "candidates",
            "category",
            "sourceRanges",
            "processId",
            "startTurnIndex",
            "endTurnIndex",
            "observedPattern",
            "whyItMatters",
            "recommendation",
            "expectedImpact",
            "confidence",
            "notAlreadyCoveredRationale",
        ],
    );
    let read = [
        "decisions",
        "candidateIndex",
        "verdict",
        "rationale",
        "dedupRationale",
        "duplicateOfCardId",
    ];
    has_fields(&critic, &read);
    holds(&critic, &["\"accept\"", "\"reject\"", "\"duplicate\""]);
}

#[test]
fn ultra_ralph_keeps_the_markers_ralph_reads() {
    let content = skill("ultra-ralph");
    for name in ["grill", "synthesis"] {
        holds(&section(&content, name), &["## Goal"]);
    }
    section(&content, "iteration");
    // The guard at the end of a turn knows this journal status, even though it reads like prose.
    let execution = section(&content, "execution");
    let manual = "Remaining: manual verification only";
    holds(&execution, &["RALPH_NEXT", "RALPH_COMPLETE", "RALPH_NEEDS_INPUT", manual]);
    holds(&section(&content, "final-check"), &["RALPH_FINAL_CHECK_RESULT"]);
}

/// Ralph takes its title and its goal from these.
#[test]
fn grill_me_keeps_the_tags_and_the_goal_heading() {
    holds(&skill("grill-me"), &["[decision]", "[assumption]", "[open]", "## Goal"]);
}

#[test]
fn handoff_keeps_its_flags_and_names_its_author() {
    let content = skill("handoff");
    let head = content.split("\n---\n").next().unwrap();
    let source =
        "https://github.com/mattpocock/skills/blob/main/skills/productivity/handoff/SKILL.md";
    holds(head, &["disable-model-invocation: true", "Matt Pocock", source]);
    for key in ["description: ", "argument-hint: "] {
        let value = head.lines().find_map(|line| line.strip_prefix(key));
        assert!(value.is_some_and(|value| !value.trim_matches(['"', ' ']).is_empty()), "{key}");
    }
}
