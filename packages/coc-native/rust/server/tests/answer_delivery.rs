//! Crash recovery and admission use the same decisions as the live server.
use coc_api_core::ask_user::{delivery_window, split_answers};
use coc_api_core::chat_delivery::join_live_message;
use coc_native_core::processes::{
    chat_rules::steer_refusal,
    waiting_message::{waiting, Kind, Note},
};
use coc_native_core::ralph::json::Js;
use coc_server::chat_delivery::answers::reconcile;
use serde_json::json;

fn js(value: serde_json::Value) -> Js {
    Js::from_value(&value)
}
fn attempt() -> Js {
    js(json!({"answers":[{"answer":"first"},{"answer":"second"}],
        "steeringAttempt":{"id":"answer-1","start":0,"end":1}}))
}
fn window(record: &Js) -> (usize, usize) {
    let given = match record.prop("given") {
        Js::Num(n) => Some(n as usize),
        _ => None,
    };
    let Js::Arr(entries) = record.prop("answers") else { return (0, 0) };
    delivery_window(entries.len(), given, false)
}
#[test]
fn killed_after_the_provider_took_it_before_the_prefix_write() {
    for turns in [
        json!([{"role":"user","steered":true,"optimisticId":"answer-1"}]),
        json!([{"role":"assistant","timeline":[{"type":"steering","steeringId":"answer-1","timelineIndex":0}]}]),
    ] {
        let mut stored = attempt();
        reconcile(&mut stored, &js(turns));
        assert_eq!(window(&stored), (0, 1));
        reconcile(&mut stored, &js(json!([])));
        assert_eq!(window(&stored), (0, 1));
    }
}
#[test]
fn killed_before_acceptance_or_turn_ending_keeps_the_answer() {
    for turns in [
        json!([]),
        json!([{"role":"assistant","timeline":[]}]),
        json!([{"role":"assistant","timeline":[{"type":"steering","steeringId":"answer-1"}]}]),
    ] {
        let mut stored = attempt();
        reconcile(&mut stored, &js(turns));
        assert_eq!(window(&stored), (0, 2));
    }
}
#[test]
fn two_answers_keep_their_order_and_the_next_task_skips_both() {
    assert_eq!(delivery_window(2, Some(1), false), (1, 2));
    assert_eq!(delivery_window(2, Some(2), false), (2, 2));
    assert_eq!(split_answers(3, 1, 1, 2, true), (1, 2));
    assert_eq!(split_answers(3, 1, 1, 2, false), (1, 1));
}
#[test]
fn stored_answers_do_not_veto_messages() {
    assert!(join_live_message(true, false, false, false));
    assert!(!join_live_message(true, true, false, false));
    assert!(!join_live_message(true, false, false, true));
}
#[test]
fn agent_messages_can_steer_but_other_kinds_keep_waiting() {
    let chat = js(json!({"metadata":{"provider":"copilot","mode":"ask"}}));
    for kind in [
        Kind::Chat { mode: None, effort: None },
        Kind::Reply,
        Kind::Timer,
        Kind::Fix,
        Kind::Peer,
        Kind::Canvas,
    ] {
        let message = waiting(
            &chat,
            &Note { receipt: "same", text: "Update", model: None, source: Js::Undef, kind },
            "now",
        );
        assert_eq!(
            steer_refusal(&message, &Js::str("copilot")).is_none(),
            matches!(kind, Kind::Chat { .. } | Kind::Reply)
        );
    }
}
