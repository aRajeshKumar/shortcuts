//! Replays `fixtures/executor_decisions/profile-golden.json` (what the orchestrator
//! profile, plan save exclusions and turn performance derivation answered) against
//! `core::executors`.

use coc_native_core::executors::{orchestrator_profile as profile, plan_save, turn_perf};
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("fixtures/executor_decisions/profile-golden.json")).unwrap()
}

fn strings(value: &Value) -> Vec<&str> {
    value.as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect()
}

#[test]
fn thread_questions_are_directed_to_the_project_list() {
    let guidance = profile::guidance();
    assert!(
        guidance.contains("use `project_threads` to find its title, including on other servers")
    );
    assert!(guidance.contains("include resolved pages when needed"));
    assert!(!guidance.contains("Search without `in_this_chat` for threads"));
}

#[test]
fn separate_investigations_start_a_new_thread_and_bugs_keep_their_area_thread() {
    let guidance = profile::guidance();
    assert!(guidance.contains("Investigations get their own thread"));
    assert!(guidance
        .contains("When unsure whether an investigation is closely related, start a new thread"));
    assert!(guidance.contains("keep one fixes thread per area"));
    assert!(!guidance.contains("Do not start a new thread by default"));
}

#[test]
fn orchestrator_profile_matches_the_typescript() {
    let golden = golden();
    let o = &golden["orchestrator"];
    assert_eq!(profile::EXCLUDED_BUILT_IN_TOOLS, strings(&o["excludedBuiltInTools"]).as_slice());
    assert_eq!(profile::EXCLUDED_LLM_TOOLS, strings(&o["excludedLlmTools"]).as_slice());
    assert_eq!(profile::guidance(), o["guidance"].as_str().unwrap());
}

#[test]
fn plan_save_exclusions_match_the_typescript() {
    let golden = golden();
    let cases = golden["planSave"].as_array().unwrap();
    assert!(cases.len() > 400);
    for case in cases {
        let input = &case[0];
        let (payload, metadata) = (input.get("payload"), input.get("metadata"));
        assert_eq!(
            plan_save::suppresses_auto_folder(payload, metadata),
            case[1] == true,
            "{input}"
        );
        assert_eq!(plan_save::is_ralph_grilling(payload, metadata), case[2] == true, "{input}");
        assert_eq!(
            plan_save::suppresses_plan_save_guidance(payload, metadata),
            case[3] == true,
            "{input}"
        );
    }
}

#[test]
fn turn_performance_matches_the_typescript() {
    let golden = golden();
    for case in golden["ordinal"].as_array().unwrap() {
        let turns = Some(&case["turns"]).filter(|t| !t.is_null());
        assert_eq!(
            turn_perf::assistant_response_ordinal(turns) as u64,
            case["out"].as_u64().unwrap(),
            "{case}"
        );
    }
    let cases = golden["perf"].as_array().unwrap();
    assert_eq!(cases.len(), 100);
    for case in cases {
        let out = turn_perf::derive_event(
            case["processId"].as_str().unwrap(),
            &case["timing"],
            &case["context"],
            case["endedAt"].as_f64().unwrap(),
        );
        assert_eq!(out, case["out"], "{case}");
    }
}

#[test]
fn generation_rate_requires_at_least_one_second() {
    let timing = serde_json::json!({"startedAt": 0, "firstOutputAt": 500});
    let context = serde_json::json!({"turnIndex": 0, "tokenUsage": {"outputTokens": 100}});
    for (duration, rate) in [(0, None), (1, None), (999, None), (1000, Some(100)), (2000, Some(50))]
    {
        let event = turn_perf::derive_event("p", &timing, &context, (500 + duration) as f64);
        assert_eq!(event["tpsGeneration"], serde_json::json!(rate), "{duration}");
        assert_eq!(event["ttftMs"], 500);
        assert_eq!(event["generationMs"], duration);
        assert_eq!(event["wallMs"], 500 + duration);
        assert!(event["tpsWall"].is_number());
    }
}
