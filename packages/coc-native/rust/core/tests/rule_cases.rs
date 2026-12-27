//! Single cases of rules that take text and answer text, from what CoC's
//! TypeScript answered (`fixtures/rule_cases/golden.json`: per function its
//! `args`, and the `result` or `err`). In a long input `{"repeat": [...]}`
//! holds `[text, times]` pieces, where `{i}` counts from 0; a long answer is
//! its SHA-256 and byte length.

use coc_native_core::comments::items::{self, PathFlavour};
use coc_native_core::comments::JsJson;
use coc_native_core::connector::whatsapp::chunk_text;
use coc_native_core::executors::{conversation_handoff, tool_ledger};
use coc_native_core::messaging::teams::{self, AnswerError, AnswerLabels};
use coc_native_core::messaging::whatsapp;
use coc_native_core::notes_files::paths::normalize_relative_note_path;
use coc_native_core::ralph::json::Js;
use coc_native_core::ralph::{final_check, iteration, prompts, FromInputJson};
use coc_native_core::transcripts::json::Json;
use coc_native_core::{agent_rules, chat_tools, config_file, forge_skills, shared_helpers};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn written_out(value: &Value) -> Value {
    let Some(pieces) = value["repeat"].as_array() else { return value.clone() };
    let mut text = String::new();
    for piece in pieces {
        match piece {
            Value::String(once) => text.push_str(once),
            _ => (0..piece[1].as_u64().unwrap()).for_each(|i| {
                text.push_str(&piece[0].as_str().unwrap().replace("{i}", &i.to_string()));
            }),
        }
    }
    Value::String(text)
}

fn shortened(value: Value) -> Value {
    match value {
        Value::String(text) if text.encode_utf16().count() > 400 => {
            json!({ "sha256": format!("{:x}", Sha256::digest(&text)), "bytes": text.len() })
        }
        Value::Array(items) => items.into_iter().map(shortened).collect(),
        other => other,
    }
}

fn input<T: FromInputJson>(json: &str) -> T {
    T::from_input_json(json).unwrap()
}

fn answer_chunks(text: &str, labels: &Value) -> Result<Value, String> {
    let labels = AnswerLabels {
        request: labels["request"].as_str().unwrap(),
        context: labels["context"].as_str(),
        reserved_context: labels["reservedContext"].as_str(),
        legacy_attribution: labels["legacyAttribution"].as_bool().unwrap(),
        max_bytes: labels["maxBytes"].as_f64().unwrap_or(f64::NAN),
    };
    match teams::format_answer_chunks(text, &labels) {
        Ok(chunks) => Ok(json!(chunks)),
        Err(AnswerError::Range(message) | AnswerError::Type(message)) => Err(message.to_owned()),
    }
}

fn answer(function: &str, args: &[Value]) -> Result<Value, String> {
    let text = |at: usize| args[at].as_str().unwrap();
    let js = |at: usize| Js::parse(text(at)).unwrap();
    let json_of = |at: usize| Json::parse(text(at)).unwrap();
    let mut json_error = |raw: &str| panic!("invalid JSON in a case: {raw}");
    Ok(match function {
        "agentRule" => json!(agent_rules::run(text(0), &js(1))?.stringify()),
        "sharedHelper" => {
            let args = serde_json::from_str(text(1)).unwrap();
            json!(shared_helpers::call(text(0), &args)?.to_string())
        }
        "configFileRun" => json!(config_file::run(&js(0))?.stringify()),
        "chatToolRun" => json!(chat_tools::run(&js(0))?.stringify()),
        "commentResolutionTaskInputJson" => {
            assert_eq!(args[1], false);
            let run = JsJson::parse(text(0)).unwrap();
            json!(items::resolution_task_input(&run, PathFlavour::Posix, text(2)).stringify())
        }
        "executorBuildConversationHandoff" => {
            let input = conversation_handoff::HandoffInput::from_json(
                &serde_json::from_str(text(0)).unwrap(),
            );
            json!(conversation_handoff::build(&input))
        }
        "executorToolLedgerList" => {
            let (live, stored) = (json_of(0), args[1].as_str().map(|_| json_of(1)));
            let exclude = args.get(2).and_then(Value::as_str).map(|_| json_of(2));
            let entries = tool_ledger::list(
                live.as_array().unwrap(),
                stored.as_ref().map(|stored| stored.as_array().unwrap()),
                exclude.as_ref(),
            );
            json!(Json::Arr(entries).stringify())
        }
        "formatTeamsAnswerChunks" => answer_chunks(text(0), &args[1])?,
        "formatTeamsOutbound" => json!(teams::format_outbound(text(0), args[1] == true)),
        "escapeTeamsMarkdown" => json!(teams::escape_markdown(text(0))),
        "teamsCodeSpan" => json!(teams::code_span(text(0))),
        "formatWhatsAppAnswer" => json!(whatsapp::format_answer(text(0))),
        "chunkWhatsAppText" => json!(chunk_text(text(0), args[1].as_u64().unwrap() as usize)),
        "normalizeNotePath" => json!(normalize_relative_note_path(text(0))),
        "ralphDecideIterationActions" => {
            json!(iteration::decide_ralph_iteration_actions(&input(text(0)), &mut json_error)
                .to_json())
        }
        "ralphDecideFinalCheckActions" => {
            json!(final_check::decide_ralph_final_check_actions(&input(text(0)), &mut json_error)
                .to_json())
        }
        "ralphBuildIterationPrompt" => {
            json!(prompts::build_ralph_iteration_prompt(&input(text(0))))
        }
        other => panic!("unknown function {other}"),
    })
}

#[test]
fn each_case_keeps_its_answer() {
    let golden: Value =
        serde_json::from_str(include_str!("fixtures/rule_cases/golden.json")).unwrap();
    for (function, cases) in golden.as_object().unwrap() {
        for case in cases.as_array().unwrap() {
            let args: Vec<Value> =
                case["args"].as_array().unwrap().iter().map(written_out).collect();
            let actual = match answer(function, &args) {
                Ok(value) => json!({ "result": shortened(value) }),
                Err(message) => json!({ "err": message }),
            };
            let mut expected = case.clone();
            expected.as_object_mut().unwrap().remove("args");
            assert_eq!(actual, expected, "{function} {}", case["args"]);
        }
    }
}

fn decided(response: &str) -> Js {
    let probe = json!({ "responseText": response, "taskId": "probe", "processId": "probe" });
    let mut json_error = |raw: &str| panic!("invalid JSON: {raw}");
    let decision =
        iteration::decide_ralph_iteration_actions(&input(&probe.to_string()), &mut json_error);
    Js::parse(&decision.to_json()).unwrap()
}

#[test]
fn a_ralph_signal_said_twice_counts_once_and_a_longer_word_is_none() {
    for (response, signal) in [
        ("RALPH_COMPLETERALPH_COMPLETE", "RALPH_COMPLETE"),
        ("RALPH_NEXTRALPH_NEXT", "RALPH_NEXT"),
        ("RALPH_NEXTRALPH_COMPLETE", "RALPH_COMPLETE"),
        ("RALPH_COMPLETERALPH_COMPLETED", "NONE"),
        ("RALPH_COMPLETED", "NONE"),
        ("prefixRALPH_COMPLETE", "NONE"),
    ] {
        assert_eq!(decided(response).prop("signal"), Js::str(signal), "{response}");
    }
    let twice = decided("RALPH_PROGRESS:\nDone\nRALPH_COMPLETERALPH_COMPLETE");
    assert_eq!(twice.prop("signal"), Js::str("RALPH_COMPLETE"));
    assert_eq!(twice.prop("progress"), Js::str("Done"));
}

/// The skill shows agents how to ask a question; Ralph must understand it.
#[test]
fn the_question_example_of_the_bundled_skill_is_understood() {
    let skill = include_str!("../../../../forge/resources/bundled-skills/ultra-ralph/SKILL.md")
        .replace("\r\n", "\n");
    let section = forge_skills::extract_skill_section(&skill, "execution").unwrap();
    let start = section.find("RALPH_NEEDS_INPUT\n```json\n").unwrap();
    let end = start + section[start..].find("\n```\n").unwrap() + "\n```".len();
    assert!(matches!(decided(&section[start..end]).prop("inputRequest"), Js::Obj(_)));
}

#[test]
fn no_setting_is_listed_twice() {
    let nothing = json!({ "marker": "\u{0}coc-wire", "args": [] });
    let keys = shared_helpers::call("adminKeys", &nothing).unwrap();
    let mut keys: Vec<&str> =
        keys.as_array().unwrap().iter().map(|key| key.as_str().unwrap()).collect();
    let listed = keys.len();
    keys.sort_unstable();
    keys.dedup();
    assert!(listed > 20 && keys.len() == listed);
}

/// Every registered skill has its folder, and the file there names it and holds
/// a version that updates can compare.
#[test]
fn bundled_skills_match_the_registry() {
    use coc_native_core::forge_skills::bundled::{version_from_file, BUNDLED_SKILLS_REGISTRY};
    use std::path::Path;

    let root =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../forge/resources/bundled-skills");
    for skill in BUNDLED_SKILLS_REGISTRY {
        let file = root.join(skill.relative_path).join("SKILL.md");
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
