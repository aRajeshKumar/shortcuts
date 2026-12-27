//! Robot reactions, own `@coc` commands and the chat history sent along with
//! them, replayed against what the TypeScript they replaced answered
//! (`fixtures/teams_requests/golden.json`).

use coc_native_core::messaging::teams::AnswerError;
use coc_native_core::messaging::teams_history::{CommandHistory, ReactionHistory};
use coc_native_core::messaging::teams_own_commands::{
    command_prompt, refusal, reply_parts, Reader, ReplyTo,
};
use coc_native_core::messaging::teams_reactions::{
    format_report, read_reactions, read_report, report_instructions, ReactionAdmission, Report,
};
use coc_native_core::preferences::Val;
use regex::{Captures, Regex};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn golden(section: &str) -> Vec<Value> {
    let golden: Value =
        serde_json::from_str(include_str!("fixtures/teams_requests/golden.json")).unwrap();
    golden[section].as_array().unwrap().clone()
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap()
}

/// An input with its `@@é*900@@` marks written out.
fn expand(text: &str) -> String {
    let marks = Regex::new(r"@@(.+?)\*(\d+)@@").unwrap();
    let repeat = |found: &Captures| found[1].repeat(found[2].parse().unwrap());
    marks.replace_all(text, repeat).into_owned()
}

/// A result as the fixture keeps it.
fn short(text: &str) -> String {
    if text.encode_utf16().count() <= 400 {
        return text.to_owned();
    }
    let digest = Sha256::digest(text.as_bytes());
    format!("sha256:{}", digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn parsed(text: &str) -> Val {
    Val::parse(&expand(text)).unwrap()
}

#[test]
fn reads_reaction_events_as_before() {
    for case in golden("events") {
        let event = parsed(str_of(&case, "event"));
        let ids = ["conversationId", "messageId"].map(|key| expand(str_of(&case, key)));
        let result =
            match read_reactions(&ids[0], &ids[1], event.get("eventTime"), event.get("emotions")) {
                Ok(evidence) => {
                    let user = |(mri, at): &(String, i64)| json!({ "mri": mri, "addedAt": at });
                    let users: Vec<Value> = evidence.robot_users.iter().map(user).collect();
                    json!([evidence.event_at, users])
                }
                Err(ignored) => json!(ignored.name()),
            };
        assert_eq!(result, case["result"], "{case}");
    }
}

fn decide(admission: &mut ReactionAdmission, evidence: &str, now: f64) -> String {
    admission.admit(&parsed(evidence), now).unwrap_or_else(|refused| refused.name().into())
}

#[test]
fn admits_reactions_as_before() {
    for session in golden("sessions") {
        let args = &session["args"];
        let (tenant, user) = (args[0].as_str().unwrap(), args[1].as_str().unwrap());
        let admission = ReactionAdmission::new(tenant, user, args[2].as_f64().unwrap());
        assert_eq!(admission.is_none(), session["error"].is_string(), "{args}");
        let Some(mut admission) = admission else { continue };
        for (at, step) in session["steps"].as_array().unwrap().iter().enumerate() {
            let result =
                decide(&mut admission, step[0].as_str().unwrap(), step[1].as_f64().unwrap());
            assert_eq!(json!(result), step[2], "step {at}: {step}");
        }
    }
}

/// Chats and messages that CoC takes no request from.
const OTHER_CHATS: [&str; 5] = [
    "48:notifications",
    "19:channel@thread.tacv2",
    "19:meeting@thread.skype",
    "",
    "19:bad/path@thread.v2",
];
const BAD_IDS: [&str; 6] = ["", "bad/id", "bad\\id", "bad?id", "bad id", "bad\nid"];

const TENANT: &str = "11111111-1111-4111-8111-111111111111";
const USER: &str = "22222222-2222-4222-8222-222222222222";
/// 2026-01-01T00:00:00Z.
const START: i64 = 1_767_225_600_000;

fn orgid(user: &str) -> String {
    format!("8:orgid:{user}")
}

#[test]
fn reads_only_well_formed_reaction_events() {
    let at = START + 2;
    let own = |time: Value| json!({ "mri": orgid(USER), "time": time });
    let robot = |users: Value| json!([{ "key": "smilerobot", "users": users }]);
    let read = |chat: &str, message: &str, time: Value, emotions: Value| {
        let val = |value: Value| Val::parse(&value.to_string()).unwrap();
        read_reactions(chat, message, Some(&val(time)), Some(&val(emotions)))
            .map(|evidence| (evidence.event_at, evidence.robot_users.len()))
            .map_err(|ignored| ignored.name())
    };
    let usual = || robot(json!([own(json!(START + 1))]));

    for chat in ["48:notes", "19:direct@unq.gbl.spaces", "19:group@thread.v2"] {
        let time = json!("2026-01-01T00:00:00.002Z");
        assert_eq!(read(chat, "m", time, usual()), Ok((at, 1)), "{chat}");
    }
    for chat in OTHER_CHATS {
        assert_eq!(read(chat, "m", json!(at), usual()), Err("unsupported-source"), "{chat}");
    }
    let long = "x".repeat(4_097);
    for id in BAD_IDS.into_iter().chain([long.as_str()]) {
        assert_eq!(read("48:notes", id, json!(at), usual()), Err("unsupported-source"), "{id}");
    }
    for time in [
        json!(null),
        json!(""),
        json!("invalid"),
        json!(at.to_string()),
        json!(0),
        json!(-1),
        json!(START as f64 + 0.5),
        json!(9_007_199_254_740_992_i64),
        json!("2026-02-30T00:00:00Z"),
        json!("2026-01-01"),
        json!("2026-01-01T00:00:00"),
        json!("2026-01-01T01:00:00+01:00"),
        json!("2026-01-01T00:00:00.12345678Z"),
        json!({ "time": at }),
    ] {
        let result = read("48:notes", "m", time.clone(), usual());
        assert_eq!(result, Err("invalid-event-time"), "{time}");
    }
    for time in [None, Some(Val::Num(f64::NAN)), Some(Val::Num(f64::INFINITY))] {
        let result = read_reactions("48:notes", "m", time.as_ref(), Some(&Val::Arr(vec![])));
        assert_eq!(result.unwrap_err().name(), "invalid-event-time");
    }

    let emotions = |emotions: Value| read("48:notes", "m", json!(at), emotions);
    assert_eq!(emotions(json!(usual().to_string())), Ok((at, 1)));
    let twice = json!(json!(usual().to_string()).to_string());
    let first = own(json!(START + 1));
    let upper = json!({ "mri": orgid(USER).to_uppercase(), "time": START + 1 });
    for bad in [
        json!(null),
        json!({}),
        json!(""),
        json!("null"),
        json!("{}"),
        json!("["),
        twice,
        json!([null]),
        json!([1]),
        json!([{}]),
        json!([{ "key": "" }]),
        json!([{ "key": 42 }]),
        json!([{ "key": "x".repeat(129) }]),
        json!([usual()[0], usual()[0]]),
        json!([{ "key": "like" }, { "key": "like" }]),
        json!([{ "key": "smilerobot", "value": [first] }]),
        robot(json!(null)),
        robot(json!({})),
        robot(json!([null])),
        robot(json!([{}])),
        robot(json!([{ "mri": USER, "time": START + 1 }])),
        robot(json!([{ "mri": "8:orgid:not-a-guid", "time": START + 1 }])),
        robot(json!([{ "mri": orgid(USER), "value": (START + 1).to_string() }])),
        robot(json!([own(json!((START + 1).to_string()))])),
        robot(json!([own(json!(0))])),
        robot(json!([own(json!(-1))])),
        robot(json!([own(json!(START as f64 + 0.5))])),
        robot(json!([own(json!(START + 3))])),
        robot(json!([first, first])),
        robot(json!([first, upper])),
    ] {
        assert_eq!(emotions(bad.clone()), Err("invalid-emotions"), "{bad}");
    }

    let limit = 256 * 1_024;
    assert_eq!(emotions(json!(format!("[]{}", " ".repeat(limit - 2)))), Ok((at, 0)));
    for text in [format!("[]{}", " ".repeat(limit - 1)), format!("[\"{}\"]", "é".repeat(limit / 2))]
    {
        assert_eq!(emotions(json!(text)), Err("invalid-emotions"));
    }
    let mut others: Vec<Value> = (0..256).map(|n| json!({ "key": format!("other-{n}") })).collect();
    assert_eq!(emotions(json!(others)), Ok((at, 0)));
    others.push(usual()[0].clone());
    assert_eq!(emotions(json!(others)), Err("invalid-emotions"));
    let member = |n| json!({ "mri": format!("8:orgid:00000000-0000-4000-8000-{n:012x}"), "time": START + 1 });
    let mut members: Vec<Value> = (0..4_096).map(member).collect();
    assert_eq!(emotions(robot(json!(members))), Ok((at, 4_096)));
    members.push(first);
    assert_eq!(emotions(robot(json!(members))), Err("invalid-emotions"));
}

/// A gate opened at `START`, with times counted from there.
struct Gate(ReactionAdmission);

impl Gate {
    fn open(tenant: &str, start: i64) -> Self {
        Self(ReactionAdmission::new(tenant, USER, (START + start) as f64).unwrap())
    }

    fn admit_to(&mut self, chat: &str, id: &str, event: i64, users: Value, now: i64) -> String {
        let evidence = json!({
            "conversationId": chat, "messageId": id, "eventAt": START + event, "robotUsers": users,
        });
        decide(&mut self.0, &evidence.to_string(), (START + now) as f64)
    }

    fn admit(&mut self, event: i64, users: Value, now: i64) -> String {
        self.admit_to("48:notes", "m", event, users, now)
    }
}

fn added(user: &str, at: i64) -> Value {
    json!({ "mri": orgid(user), "addedAt": START + at })
}

const OTHER: &str = "33333333-3333-4333-8333-333333333333";

#[test]
fn admits_each_own_addition_once() {
    let gate = || Gate::open(TENANT, 0);
    let own = |at| json!([added(USER, at)]);
    let is_request = |result: &str| result.starts_with("teams-reaction-") && result.len() == 79;

    let mut open = gate();
    let first = open.admit(2, own(1), 3);
    assert!(is_request(&first), "{first}");
    assert_eq!(open.admit(2, own(1), 3), "duplicate");
    assert_eq!(open.admit(4, json!([added(USER, 1), added(OTHER, 4)]), 5), "duplicate");
    assert_eq!(open.admit(6, json!([]), 7), "absent");
    assert_eq!(open.admit(8, own(1), 9), "duplicate");
    let second = open.admit(10, own(10), 11);
    assert!(is_request(&second) && second != first, "{second}");
    // Added again without the removal ever arriving.
    assert!(is_request(&open.admit(12, own(12), 13)));

    let mut open = gate();
    open.admit(2, own(1), 3);
    assert_eq!(open.admit(2, json!([]), 3), "out-of-order");
    let mut open = gate();
    open.admit(10, own(9), 11);
    assert_eq!(open.admit(2, json!([]), 12), "out-of-order");
    assert_eq!(open.admit(13, own(1), 14), "out-of-order");
    let mut open = gate();
    open.admit(2, own(1), 5);
    assert_eq!(open.admit(2, own(1), 4), "invalid-evidence");
    assert_eq!(open.admit(2, own(1), 5), "duplicate");

    // The same addition has the same id for every observer.
    assert_eq!(gate().admit(2, own(1), 3), first);
    let upper = json!([{ "mri": orgid(USER).to_uppercase(), "addedAt": START + 1 }]);
    assert_eq!(gate().admit(2, upper, 3), first);
    for (tenant, chat, id) in [
        (USER, "48:notes", "m"),
        (TENANT, "19:group@thread.v2", "m"),
        (TENANT, "19:direct@unq.gbl.spaces", "m"),
        (TENANT, "48:notes", "another"),
    ] {
        let other = Gate::open(tenant, 0).admit_to(chat, id, 2, own(1), 3);
        assert!(is_request(&other) && other != first, "{chat} {id}: {other}");
    }

    // A new connection doesn't catch up on what was added before it.
    let mut again = Gate::open(TENANT, 10);
    assert_eq!(again.admit(11, own(1), 12), "stale");
    assert!(is_request(&again.admit(13, own(13), 14)));
    // Both the event and the addition may be 30 seconds old.
    assert!(is_request(&gate().admit(2, own(1), 30_001)));
    assert_eq!(gate().admit(2, own(1), 30_002), "stale");
    assert_eq!(gate().admit(30_002, own(1), 30_002), "stale");
}

#[test]
fn refuses_evidence_that_cannot_be_relied_on() {
    let own = |at| json!([added(USER, at)]);
    let admit = |event, users, now| Gate::open(TENANT, 0).admit(event, users, now);
    for users in [json!([]), json!([added(OTHER, 1)])] {
        assert_eq!(admit(2, users, 3), "absent");
    }
    for (event, at) in [(0, 1), (0, 0), (4, 1), (2, 0), (2, -1)] {
        assert_eq!(admit(event, own(at), 3), "stale", "{event} {at}");
    }
    let upper = json!({ "mri": orgid(USER).to_uppercase(), "addedAt": START + 1 });
    for users in [
        json!([{ "mri": orgid(USER), "addedAt": null }]),
        json!([{ "mri": orgid(USER), "addedAt": 0 }]),
        own(3),
        json!([{ "mri": USER, "addedAt": START + 1 }]),
        json!([{ "mri": format!("{}-suffix", orgid(USER)), "addedAt": START + 1 }]),
        json!([added(USER, 1), added(USER, 1)]),
        json!([added(USER, 1), upper]),
        json!(vec![added(USER, 1); 4_097]),
    ] {
        assert_eq!(admit(2, users, 3), "invalid-evidence");
    }
    let to = |chat: &str, id: &str| Gate::open(TENANT, 0).admit_to(chat, id, 2, own(1), 3);
    for chat in OTHER_CHATS {
        assert_eq!(to(chat, "m"), "invalid-evidence", "{chat}");
    }
    let long = "x".repeat(4_097);
    for id in BAD_IDS.into_iter().chain([long.as_str()]) {
        assert_eq!(to("48:notes", id), "invalid-evidence", "{id}");
    }
    for time in [json!(null), json!(0), json!(-1), json!(0.5), json!(9_007_199_254_740_992_i64)] {
        let evidence = json!({
            "conversationId": "48:notes", "messageId": "m", "eventAt": time, "robotUsers": own(1),
        });
        let mut gate = Gate::open(TENANT, 0);
        let result = decide(&mut gate.0, &evidence.to_string(), (START + 3) as f64);
        assert_eq!(result, "invalid-evidence", "{evidence}");
    }
    for (tenant, user) in [(TENANT, ""), ("invalid", USER)] {
        assert!(ReactionAdmission::new(tenant, user, START as f64).is_none());
    }
    for start in [f64::NAN, f64::INFINITY, 0.0, -1.0, START as f64 + 0.5] {
        assert!(ReactionAdmission::new(TENANT, USER, start).is_none(), "{start}");
    }
}

#[test]
fn remembers_a_bounded_number_of_messages() {
    let start = 1_791_288_000_000_i64;
    let user = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let mut admission =
        ReactionAdmission::new("11111111-1111-4111-8111-11111111111A", user, start as f64).unwrap();
    let mut add = |id: &str, now: i64| {
        let users = json!([{ "mri": format!("8:orgid:{user}"), "addedAt": now }]);
        let evidence = json!({
            "conversationId": "48:notes", "messageId": id, "eventAt": now, "robotUsers": users,
        });
        decide(&mut admission, &evidence.to_string(), now as f64)
    };
    for id in 0..4_096 {
        assert!(add(&id.to_string(), start + 1).starts_with("teams-reaction-"));
    }
    let results = [("x", 1), ("5", 2), ("x", 30_001), ("x", 30_002)]
        .map(|(id, ms)| json!(add(id, start + ms)));
    assert_eq!(results.to_vec(), golden("crowd"));
}

#[test]
fn reads_and_writes_reports_as_before() {
    for case in golden("instructions") {
        assert_eq!(json!(report_instructions(case[0].as_str().unwrap())), case[1]);
    }
    for case in golden("reports") {
        let report = read_report(&expand(case[0].as_str().unwrap()), "teams-reaction-1");
        // The old code answered for a missing report too.
        let report = report.unwrap_or(Report { approval: false, done: false });
        assert_eq!(json!(format!("{} {}", report.kind(), report.outcome())), case[1], "{case}");
    }
    for case in golden("notices") {
        let report = Report::named(str_of(&case, "kind"), str_of(&case, "outcome")).unwrap();
        let html = format_report(&expand(str_of(&case, "source")), report);
        assert_eq!(html.as_deref(), Ok(str_of(&case, "html")));
    }
}

struct Page {
    items: Vec<Val>,
    raw_count: f64,
    more: bool,
}

/// Feeds the pages to `add` until it stops, at most `max`. Returns how many
/// it took; more than there are ended the old run with an error too.
fn feed(
    pages: &Value,
    max: usize,
    mut add: impl FnMut(&Page) -> Result<bool, &'static str>,
) -> Result<(), &'static str> {
    let pages = pages.as_array().unwrap();
    for at in 0..max {
        let page = pages.get(at).ok_or("no page")?;
        let Val::Arr(items) = parsed(str_of(page, "items")) else { panic!("{page}") };
        let raw_count = page["rawCount"].as_f64().unwrap();
        if !add(&Page { items, raw_count, more: page["more"].as_bool().unwrap() })? {
            assert_eq!(at + 1, pages.len(), "stopped early");
            break;
        }
    }
    Ok(())
}

#[test]
fn collects_reaction_history_as_before() {
    for case in golden("reactions") {
        let run = || {
            let mut history =
                ReactionHistory::new(str_of(&case, "chatId"), str_of(&case, "messageId"))?;
            feed(&case["pages"], 100, |page| history.add(&page.items, page.raw_count, page.more))?;
            history.finish()
        };
        let result = match run() {
            Ok(found) => json!({
                "context": short(&found.context),
                "text": short(&found.source_text),
                "html": found.source_html,
            }),
            Err(error) => json!({ "error": error }),
        };
        assert_eq!(result, case["result"], "{case}");
    }
}

#[test]
fn builds_command_prompts_as_before() {
    for case in golden("commands") {
        let run = || {
            let request = "Do <it>\n";
            let Some(mut history) = CommandHistory::new(&parsed(str_of(&case, "command")))? else {
                return Ok(request.to_owned());
            };
            feed(&case["thread"], 5, |p| history.add_thread(&p.items, p.raw_count, p.more))?;
            if history.end_thread()? {
                feed(&case["chat"], 5, |p| history.add_chat(&p.items, p.raw_count, p.more))?;
            }
            history.prompt(request)
        };
        let result = match run() {
            Ok(prompt) => json!({ "prompt": short(&prompt) }),
            Err(error) => json!({ "error": error }),
        };
        assert_eq!(result, case["result"], "{case}");
    }
}

#[test]
fn recognizes_own_commands_as_before() {
    for case in golden("ownCommands") {
        let field = |key| str_of(&case["reader"], key);
        let reader = Reader {
            tenant_id: field("tenantId"),
            user_id: field("userId"),
            chat_id: field("chatId"),
            chat_kind: field("kind"),
        };
        let message = parsed(str_of(&case, "message"));
        let [text, html] =
            ["text", "untrustedHtml"].map(|key| message.get(key).and_then(Val::as_str));
        let result = match (refusal(&reader, &message), command_prompt(text.unwrap(), html)) {
            (Some(reason), _) => json!({ "reason": reason }),
            (None, None) => json!({ "reason": "not-command" }),
            (None, Some(prompt)) => json!({ "prompt": prompt }),
        };
        assert_eq!(result, case["result"], "{case}");
    }
}

#[test]
fn lays_out_command_replies_as_before() {
    for case in golden("replies") {
        let to = &case["replyTo"];
        let text = expand(str_of(to, "text"));
        let target = ReplyTo {
            quote: to["kind"] == "quote",
            message_id: str_of(to, "messageId"),
            root_message_id: to["rootMessageId"].as_str(),
            text: &text,
        };
        let answer = expand(str_of(&case, "answer"));
        let result = match reply_parts(&target, str_of(&case, "requestId"), &answer) {
            Ok(parts) => json!({ "parts": parts.iter().map(|p| short(p)).collect::<Vec<_>>() }),
            Err(AnswerError::Range(error) | AnswerError::Type(error)) => json!({ "error": error }),
        };
        assert_eq!(result, case["result"], "{case}");
    }
}
