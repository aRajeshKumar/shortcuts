//! Replays `fixtures/sandboxes/project-threads.json` against the
//! `threads.*` operations of `sandboxes`, and covers the ones it leaves out.
//!
//! The cases are the operations coc asked for while its earlier thread code and
//! this one went through the same random threads, sandboxes and report outcomes
//! side by side, with the same rows, links, reports and log lines after every step.
//! Where the rules in `thread_reports` have since fixed what older releases did,
//! the case holds the corrected answer.

use coc_native_core::llm_tools::{Host, HostFuture, ToolError};
use coc_native_core::ralph::json::Js;
use coc_native_core::sandboxes::run_ready;
use regex::{Captures, Regex};
use serde_json::{json, Value};

/// The thread rules read everything from their arguments.
struct NoHost;

impl Host for NoHost {
    fn call<'a>(&'a self, op: &'a str, _: Vec<Js>) -> HostFuture<'a> {
        Box::pin(std::future::ready(Err(ToolError::new(format!("called {op}")))))
    }
}

fn js(value: &Value) -> Js {
    Js::parse(&value.to_string()).unwrap()
}

fn run(op: &str, args: &Js, ctx: &Js) -> Value {
    let result = run_ready(op, args, ctx, &NoHost).expect("answers at once");
    let text = result.expect("no error").stringify();
    text.map_or(Value::Null, |text| serde_json::from_str(&text).unwrap())
}

fn thread(op: &str, args: Value) -> Value {
    run(&format!("threads.{op}"), &js(&args), &js(&json!({ "nowMs": 1_797_000_000_000_i64 })))
}

#[test]
fn operations_match_the_typescript() {
    let text = include_str!("fixtures/sandboxes/project-threads.json");
    let runs = Regex::new(r"<([a-zA-Z])\*(\d+)>").unwrap();
    let text = runs.replace_all(text, |run: &Captures| run[1].repeat(run[2].parse().unwrap()));
    let Some(Js::Arr(cases)) = Js::parse(&text) else { panic!("the fixture is a list") };
    assert!(cases.len() > 400);
    let mut wrong = Vec::new();
    for (index, case) in cases.iter().enumerate() {
        let (op, args) = (case.prop("op").js_string(), case.prop("args"));
        let got = run(&op, &args, &case.prop("ctx"));
        let expected: Value =
            serde_json::from_str(&case.prop("result").stringify().unwrap()).unwrap();
        if got != expected {
            let args = args.stringify().unwrap();
            wrong.push(format!("case {index}: {op} {args:.300}\n  got {got}\n  was {expected}"));
        }
    }
    let first = wrong.iter().take(5).cloned().collect::<Vec<_>>().join("\n");
    assert!(wrong.is_empty(), "{} differ:\n{first}", wrong.len());
}

#[test]
fn saved_run_places_keep_their_local_or_remote_meaning() {
    let place = |saved: Option<&str>, named: Option<&str>| {
        let mut request = json!({ "content": "Go" });
        if let Some(named) = named {
            request["serverId"] = json!(named);
        }
        let mut group = json!({ "id": "g" });
        if let Some(saved) = saved {
            group["runOn"] = json!({ "serverId": saved });
        }
        thread("startPlace", json!({ "request": request, "group": group }))
    };
    assert_eq!(place(None, None)["refusal"]["status"], 400);
    assert_eq!(
        place(Some("local"), None),
        json!({
            "content": "Go", "mode": "autopilot", "serverId": "local",
        })
    );
    assert_eq!(
        place(Some("remote"), None),
        json!({
            "content": "Go", "mode": "autopilot", "serverId": "remote",
            "autoRoute": { "tried": [] },
        })
    );
    assert_eq!(
        place(Some("build-box"), None),
        json!({
            "content": "Go", "mode": "autopilot", "serverId": "remote",
            "autoRoute": { "preferredServerId": "build-box", "tried": [] },
        })
    );
    assert_eq!(
        place(Some("build-box"), Some("named-box")),
        json!({
            "content": "Go", "mode": "autopilot", "serverId": "named-box",
        })
    );
}

#[test]
fn a_thread_starts_with_the_chat_style_of_its_request() {
    let chat = |style: Value| {
        let request = json!({ "content": "Go", "chatStyle": style });
        thread("firstChat", json!({ "request": request, "content": "Go", "mode": "ask" }))
    };
    assert_eq!(chat(json!("direct"))["chatStyle"], json!("direct"));
    assert_eq!(chat(json!("")).get("chatStyle"), None);
}

#[test]
fn a_thread_only_carries_an_explicit_chat_title() {
    let chat = |title: Value| {
        let request = json!({ "content": "Go", "title": title });
        thread("firstChat", json!({ "request": request, "content": "Go", "mode": "ask" }))
    };
    assert_eq!(chat(json!(" Short name "))["title"], json!("Short name"));
    assert_eq!(chat(json!("")).get("title"), None);
    assert_eq!(chat(json!(" ")).get("title"), None);
}

#[test]
fn work_goes_to_the_folder_with_the_same_repo() {
    let repo = |name: &str, url: &str| json!({ "name": name, "url": url });
    let folders = thread(
        "applyFolders",
        json!({
            "members": ["gone", "a", "b", "c", "d"],
            "workspaces": [
                { "id": "a", "name": "App", "rootPath": "/r/app", "remoteUrl": "git@git.example.test:acme/app.git" },
                { "id": "b", "name": "App again", "rootPath": "/r/app2", "remoteUrl": "https://git.example.test/acme/app" },
                { "id": "c", "name": "No folder", "remoteUrl": "https://git.example.test/acme/docs.git" },
                { "id": "d", "name": "Plain folder", "rootPath": "/r/plain" },
                { "id": "other", "name": "Not a member", "rootPath": "/r/x", "remoteUrl": "https://git.example.test/acme/x.git" },
            ],
            "repos": [
                repo("app", "https://git.example.test/acme/app.git"),
                repo("docs", "https://git.example.test/acme/docs.git"),
                repo("x", "https://git.example.test/acme/x.git"),
                repo("bad", "not a url"),
            ],
        }),
    );
    assert_eq!(folders, json!([["app", { "name": "App", "path": "/r/app" }]]));
}

#[test]
fn a_repo_added_later_gets_the_projects_copy_list() {
    let source = |url: &str, copy: Value, root: Value| {
        thread(
            "copySource",
            json!({
                "url": url,
                "group": { "members": ["a"], "sandboxSetup": { "a": { "copy": copy } } },
                "workspaces": [
                    { "id": "x", "rootPath": "/r/x", "remoteUrl": "https://git.example.test/acme/app.git" },
                    { "id": "a", "rootPath": root, "remoteUrl": "https://git.example.test/acme/app.git" },
                ],
            }),
        )
    };
    let app = "git@git.example.test:acme/app.git";
    let copied = json!({ "from": "/r/app", "patterns": [".env*"] });
    assert_eq!(source(app, json!([".env*"]), json!("/r/app")), copied);
    assert_eq!(source(app, Value::Null, json!("/r/app")), Value::Null);
    assert_eq!(source(app, json!([".env*"]), Value::Null), Value::Null);
    let other = "https://git.example.test/acme/other.git";
    assert_eq!(source(other, json!([".env*"]), json!("/r/app")), Value::Null);
}

#[test]
fn a_result_counts_only_for_the_listed_run() {
    let end = "2026-12-12T10:00:00.000Z";
    let finished = |process: Value, chat: Value, reply: Value| {
        thread("finishedRun", json!({ "process": process, "chat": chat, "reply": reply }))
    };
    let done = json!({ "status": "completed", "endTime": end });
    let reply = json!({ "reply": "Done" });
    assert_eq!(finished(done.clone(), done.clone(), json!("Done")), reply);
    // The same moment written another way, and a run listed without a time.
    let offset = json!({ "status": "completed", "endTime": "2026-12-12T11:00:00+01:00" });
    assert_eq!(finished(done.clone(), offset, json!("Done")), reply);
    assert_eq!(finished(done.clone(), json!({ "status": "completed" }), json!("Done")), reply);
    // Older hosts list only the last activity.
    let active = json!({ "status": "completed", "activityAt": end });
    let event = json!({ "status": "completed", "lastEventAt": end });
    assert_eq!(finished(event, active, json!("Done")), reply);
    // Another run, by status or by time.
    let running = json!({ "status": "running" });
    assert_eq!(finished(running, done.clone(), json!("Done")), Value::Null);
    let later = json!({ "status": "completed", "endTime": "2026-12-12T10:00:01.000Z" });
    assert_eq!(finished(later, done.clone(), json!("Done")), Value::Null);
    assert_eq!(
        finished(json!({ "status": "completed" }), done.clone(), json!("Done")),
        Value::Null
    );
    // A run that failed before any reply still tells why.
    let failed = json!({ "status": "failed", "endTime": end, "error": "No such model" });
    assert_eq!(
        finished(failed.clone(), failed, Value::Null),
        json!({ "reply": "", "error": "No such model" })
    );
    assert_eq!(finished(done.clone(), done, Value::Null), Value::Null);
}

#[test]
fn an_unknown_operation_is_an_error() {
    let result = run_ready("threads.nope", &Js::Undef, &Js::Undef, &NoHost).unwrap();
    assert_eq!(result.unwrap_err().message, "unknown sandbox operation threads.nope");
}

const HOUR: i64 = 3_600_000;

/// A thread stored `age` ms ago whose server has not answered for a sandbox.
fn waiting(age: i64) -> (Value, impl Fn(&str, Value) -> Value) {
    let link = json!({
        "id": "l1", "projectId": "g", "serverId": "devbox", "sandboxId": "", "workspaceId": "",
        "title": "T", "state": "preparing", "createdAt": "2026-12-23T00:00:00.000Z",
        "updatedAt": "2026-12-23T00:00:00.000Z", "ask": { "body": {} },
    });
    let now = 1_797_984_000_000_i64 + age;
    (link, move |op, args| run(&format!("threads.{op}"), &js(&args), &js(&json!({ "nowMs": now }))))
}

#[test]
fn a_thread_is_asked_for_until_its_server_answers() {
    let (link, at) = waiting(5_000);
    let host = |reachable: bool| json!({ "label": "Devbox", "reachable": reachable });
    let advance = |reachable| at("advance", json!({ "link": link, "host": host(reachable) }));
    assert_eq!(advance(true), json!({ "do": "ask" }));
    assert_eq!(advance(false), json!({ "do": "wait" }));

    let silent = at(
        "asked",
        json!({ "link": link, "answer": "silent", "error": "timed out", "label": "Devbox" }),
    );
    assert_eq!(silent["state"], "preparing");
    assert_eq!(silent["error"], "Devbox has not answered yet, asking again (timed out)");
    assert_eq!(silent["ask"], link["ask"]);

    let sandbox =
        json!({ "id": "s1", "workspaceId": "sandbox-s1", "branch": "b", "status": "preparing" });
    let made = at("asked", json!({ "link": silent, "answer": "created", "sandbox": sandbox }));
    assert_eq!((&made["sandboxId"], &made["workspaceId"]), (&json!("s1"), &json!("sandbox-s1")));
    assert_eq!((&made["recordMs"], &made["state"]), (&json!(5_000), &json!("preparing")));
    assert!(made.get("ask").is_none() && made.get("error").is_none());

    let refused =
        at("asked", json!({ "link": link, "answer": "refused", "error": "Sandbox limit" }));
    assert_eq!((&refused["state"], &refused["error"]), (&json!("failed"), &json!("Sandbox limit")));
}

#[test]
fn a_thread_nobody_answered_for_ends_uncertain_not_failed() {
    let (link, at) = waiting(HOUR);
    let host = |reachable: bool| json!({ "label": "Devbox", "reachable": reachable });
    // Back after a long stop: worth one more ask while the server still knows the id.
    let back = at("advance", json!({ "link": link, "host": host(true) }));
    assert_eq!(back, json!({ "do": "ask" }));
    let silent =
        at("asked", json!({ "link": link, "answer": "silent", "error": "x", "label": "Devbox" }));
    assert_eq!(silent["state"], "uncertain");
    assert!(silent.get("ask").is_none());
    let offline = at("advance", json!({ "link": link, "host": host(false) }));
    assert_eq!(offline["link"]["state"], "uncertain");

    let (link, at) = waiting(24 * HOUR);
    let late = at("advance", json!({ "link": link, "host": host(true) }));
    assert_eq!(late["link"]["state"], "uncertain");
    let forgotten = at("advance", json!({ "link": link }));
    assert_eq!(forgotten["link"]["state"], "uncertain");
}

#[test]
fn a_thread_without_a_sandbox_yet_is_not_listed_as_removed() {
    let (link, at) = waiting(5_000);
    let rows = at(
        "rows",
        json!({ "threads": [{ "link": link, "stored": true, "floor": 0 }], "live": true, "read": 1, "host": { "label": "Devbox" } }),
    );
    assert_eq!(rows[0]["row"]["state"], "preparing");
    assert!(rows[0]["row"].get("sandboxStatus").is_none() && rows[0]["row"].get("ask").is_none());
    assert!(rows[0].get("put").is_none());
}

#[test]
fn an_online_host_keeps_its_address_when_its_listing_is_not_current() {
    for (live, pending) in [(true, false), (false, true)] {
        let rows = thread(
            "rows",
            json!({
                "live": live, "pending": pending, "read": 4,
                "host": { "label": "Devbox", "baseUrl": "http://devbox" },
                "threads": [{
                    "stored": true, "floor": 5, "lost": true,
                    "link": {
                        "id": "l1", "serverId": "devbox", "sandboxId": "s1", "processId": "c1",
                        "state": "started", "branch": "coc/kept", "chatStatus": "completed",
                        "lastReplyPreview": "Saved reply",
                    },
                    "sandbox": {
                        "status": "ready", "branch": "coc/stale",
                        "chats": [{
                            "processId": "c1", "status": "running", "liveStatus": "Stale progress",
                            "artifacts": [{ "id": "stale-artifact" }],
                        }],
                    },
                }],
            }),
        );
        let result = &rows[0];
        let row = &result["row"];
        assert_eq!(row["online"], true);
        assert_eq!(row["baseUrl"], "http://devbox");
        assert_eq!(row["branch"], "coc/kept");
        assert_eq!(row["chatStatus"], "completed");
        assert_eq!(row["lastReplyPreview"], "Saved reply");
        for key in ["sandboxStatus", "liveStatus", "artifacts", "sandboxChats", "chatLost"] {
            assert!(row.get(key).is_none(), "{key}: {row}");
        }
        assert!(result.get("used").is_none() && result.get("put").is_none());
        assert_eq!(result["unread"], json!([]));
    }
}

#[test]
fn an_offline_host_does_not_give_its_address() {
    let rows = thread(
        "rows",
        json!({
            "live": false, "pending": false,
            "host": { "label": "Devbox", "baseUrl": "http://devbox" },
            "threads": [{ "link": { "id": "l1" }, "stored": true }],
        }),
    );
    assert_eq!(rows[0]["row"]["online"], false);
    assert!(rows[0]["row"].get("baseUrl").is_none());
}

#[test]
fn an_online_host_without_an_address_does_not_invent_one() {
    for (live, pending) in [(true, false), (false, true)] {
        let rows = thread(
            "rows",
            json!({
                "live": live, "pending": pending,
                "host": { "label": "Devbox" },
                "threads": [{ "link": { "id": "l1" }, "stored": true }],
            }),
        );
        assert_eq!(rows[0]["row"]["online"], true);
        assert!(rows[0]["row"].get("baseUrl").is_none());
    }
}

/// A thread whose chat `c1` answered in sandbox `s1`, and a run of it that ended.
fn told_run(end: &str, reply: &str, link: Value) -> (Value, Value) {
    let mut thread = json!({
        "id": "l1", "projectId": "g", "serverId": "devbox", "sandboxId": "s1", "workspaceId": "sandbox-s1",
        "title": "T", "state": "started", "parentProcessId": "orch", "processId": "c1",
        "report": { "state": "watching" },
    });
    for (key, value) in link.as_object().unwrap() {
        thread[key] = value.clone();
    }
    let chat = json!({ "processId": "c1", "status": "completed", "endTime": end });
    let sandbox = json!({ "id": "s1", "status": "ready", "repos": [], "chats": [chat] });
    (
        thread.clone(),
        json!({ "link": thread, "sandbox": sandbox, "result": { "reply": reply }, "label": "Devbox" }),
    )
}

#[test]
fn a_run_its_host_tells_is_held_once_whatever_was_heard_before() {
    let (first, second) = ("2026-12-12T10:01:00.000Z", "2026-12-12T10:02:00.000Z");
    let (_, args) = told_run(first, "One", json!({}));
    let held = thread("runEnded", args);
    let runs = |link: &Value| -> Vec<String> {
        let runs = link["reportPendingRuns"].as_array().cloned().unwrap_or_default();
        runs.iter().map(|run| run["report"]["summary"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(runs(&held), ["One"]);
    let (_, args) = told_run(second, "Two", held.clone());
    let both = thread("runEnded", args.clone());
    assert_eq!(runs(&both), ["One", "Two"]);
    // Told again while it waits.
    let again = thread("runEnded", told_run(first, "One", both.clone()).1);
    assert_eq!(again, Value::Null);

    // Both handed back, then told again by a host that started again.
    let mut link = both;
    for end in [first, second] {
        let key = format!("run:completed:{end}");
        let offered = thread(
            "offered",
            json!({ "link": link, "key": key, "outcome": { "state": "reported" } }),
        );
        link = offered["put"].clone();
    }
    assert_eq!(runs(&link), [""; 0]);
    for end in [first, second] {
        assert_eq!(thread("runEnded", told_run(end, "x", link.clone()).1), Value::Null);
    }
}

#[test]
fn a_resolved_thread_still_owes_the_runs_from_before() {
    let end = "2026-12-12T10:01:00.000Z";
    let stopped = |at: &str| json!({ "report": { "state": "stopped", "reason": "The thread was resolved." }, "reportResolvedAt": at });
    let held =
        |link: Value| thread("runEnded", told_run(end, "One", link).1)["reportPendingRuns"].clone();
    assert!(held(stopped("2026-12-12T10:05:00.000Z")).is_array());
    assert!(held(stopped("2026-12-12T10:00:00.000Z")).is_null());
    let removed = json!({ "report": { "state": "stopped", "reason": "The sandbox was removed." } });
    assert!(held(removed).is_array());
    // Nobody waits for this thread's results.
    assert!(held(json!({ "report": Value::Null })).is_null());
}

#[test]
fn a_thread_can_start_from_a_branch_of_one_of_the_projects_repos() {
    let start = |url: &str| {
        let args = json!({
            "request": { "mainRepo": { "url": url, "baseRef": "topic" } },
            "content": "Do it",
            "group": {
                "members": ["a"],
                "sandboxSetup": {
                    "a": { "command": "npm ci" }, "repo:github.com/acme/lib": { "command": "make" },
                },
                "remoteRepos": [
                    { "url": "https://github.com/acme/lib" },
                    { "url": "https://github.com/acme/docs", "readOnly": true },
                ],
            },
            "workspaces": [{ "id": "a", "remoteUrl": "git@github.com:acme/app.git" }],
        });
        thread("startRepos", args)
    };
    let app = start("https://github.com/acme/app");
    let own = json!({
        "url": "git@github.com:acme/app.git", "baseRef": "topic", "setupCommand": "npm ci",
    });
    assert_eq!(app["checkout"], json!([own]), "with the project's own setup");
    let lib = start("https://github.com/acme/lib.git");
    let lib = &lib["checkout"][0];
    let own = json!({
        "url": "https://github.com/acme/lib", "baseRef": "topic", "setupCommand": "make",
    });
    assert_eq!(lib, &own, "with its setup, though it has no checkout here");
    for other in ["https://github.com/acme/docs", "https://github.com/acme/none"] {
        assert_eq!(start(other)["refusal"]["status"], 400, "{other}");
    }
}

fn turn(role: &str, at: &str, content: &str) -> Value {
    json!({ "role": role, "content": content, "timestamp": at, "timeline": [] })
}

/// The reply of the run `chat` lists as ended, from `turns` as the chat stores
/// them now. Who asked for it has tests of its own.
fn ended_run(process: Value, end: &str, status: &str, turns: Value) -> Value {
    let chat = json!({ "processId": "c1", "status": status, "endTime": end });
    let mut ended = thread("endedRun", json!({ "process": process, "chat": chat, "turns": turns }));
    if let Some(ended) = ended.as_object_mut() {
        ended.remove("asked");
    }
    ended
}

#[test]
fn a_runs_reply_is_read_by_when_it_ended_not_by_the_chats_newest_run() {
    let end = "2026-12-25T14:22:00.100Z";
    let done = json!({ "status": "completed", "endTime": end });
    let first = [
        turn("user", "2026-12-25T14:20:00.000Z", "Do it"),
        turn("assistant", "2026-12-25T14:22:00.090Z", "One"),
    ];
    let one = json!({ "reply": "One" });

    // The chat still stands at the run.
    assert_eq!(ended_run(done.clone(), end, "completed", json!(first)), one);

    // A message queued while the run still ran (stored with when it was sent)
    // has started the next run.
    let running = json!({ "status": "running" });
    let mut queued = first.to_vec();
    queued.push(turn("user", "2026-12-25T14:21:30.000Z", "And this"));
    queued.push(json!({ "role": "assistant", "content": "Half", "timestamp": "2026-12-25T14:22:01.000Z", "streaming": true }));
    assert_eq!(ended_run(running.clone(), end, "completed", json!(queued)), one);

    // A message sent right after it ended; the next run failed meanwhile, and
    // its error is not this run's.
    let failed =
        json!({ "status": "failed", "endTime": "2026-12-25T14:22:30.000Z", "error": "Next broke" });
    let mut after = first.to_vec();
    after.push(turn("user", "2026-12-25T14:22:05.000Z", "Next"));
    after.push(turn("assistant", "2026-12-25T14:22:29.000Z", "Error: Next broke"));
    assert_eq!(ended_run(failed, end, "completed", json!(after)), one);
    assert_eq!(ended_run(running.clone(), end, "completed", json!(after[..3])), one);

    // Two quick runs, each with its own reply.
    let second_end = "2026-12-25T14:22:10.100Z";
    let mut two = first.to_vec();
    two.push(turn("user", "2026-12-25T14:22:01.000Z", "Again"));
    two.push(turn("assistant", "2026-12-25T14:22:10.050Z", "Two"));
    let both = json!({ "status": "completed", "endTime": second_end });
    assert_eq!(ended_run(both.clone(), end, "completed", json!(two)), one);
    assert_eq!(ended_run(both, second_end, "completed", json!(two)), json!({ "reply": "Two" }));
    // Only the newest turns: back to the run's reply.
    assert_eq!(ended_run(running.clone(), end, "completed", json!(two[1..])), one);

    // Steering stays in its run.
    let mut steered = vec![first[0].clone()];
    steered.push(json!({ "role": "user", "content": "Also", "timestamp": "2026-12-25T14:21:00.000Z", "steered": true }));
    steered.push(first[1].clone());
    assert_eq!(ended_run(done.clone(), end, "completed", json!(steered)), one);
}

#[test]
fn a_run_without_a_reply_of_its_own_is_not_given_an_earlier_one() {
    let end = "2026-12-25T18:10:00.100Z";
    // The run stored its message but no reply: the reply before is another run's.
    let earlier = [
        turn("user", "2026-12-25T18:00:00.000Z", "First"),
        turn("assistant", "2026-12-25T18:01:00.000Z", "Earlier answer"),
        turn("user", "2026-12-25T18:09:00.000Z", "Second"),
    ];
    let cancelled = json!({ "status": "cancelled", "endTime": end });
    assert_eq!(ended_run(cancelled, end, "cancelled", json!(earlier)), Value::Null);
    // And the next run started since.
    let mut moved = earlier.to_vec();
    moved.push(turn("user", "2026-12-25T18:10:01.000Z", "Third"));
    let running = json!({ "status": "running" });
    assert_eq!(ended_run(running.clone(), end, "completed", json!(moved)), Value::Null);
    assert_eq!(ended_run(running.clone(), end, "failed", json!(moved)), Value::Null);
    // Nothing stored by then.
    assert_eq!(ended_run(running, end, "completed", json!(earlier[2..])), Value::Null);
    // A failed run still tells its error while the chat stands at it.
    let failed = json!({ "status": "failed", "endTime": end, "error": "No such model" });
    assert_eq!(
        ended_run(failed, end, "failed", json!(earlier)),
        json!({ "reply": "", "error": "No such model" })
    );
    // A failed run's own reply carries its error once the next run started.
    let mut stopped = earlier.to_vec();
    stopped.push(json!({ "role": "assistant", "content": "Part", "timestamp": "2026-12-25T18:10:00.050Z", "timeline": [], "interrupted": true, "interruptionReason": "Lost the session" }));
    stopped.push(turn("user", "2026-12-25T18:10:01.000Z", "Third"));
    assert_eq!(
        ended_run(json!({ "status": "running" }), end, "failed", json!(stopped)),
        json!({ "reply": "", "error": "Lost the session" })
    );
}

/// Turns of a thread that replied "One" at `one`, then got the message of
/// the run that ended at 10:03:00.000.
fn before_run(one: &str) -> Vec<Value> {
    vec![
        turn("user", "2026-12-25T10:00:00.000Z", "Do it"),
        turn("assistant", one, "One"),
        turn("user", "2026-12-25T10:02:00.000Z", "Second"),
    ]
}

const ENDED: &str = "2026-12-25T10:03:00.000Z";

fn late(at: &str, content: &str, interrupted: Option<&str>) -> Value {
    let mut reply = turn("assistant", at, content);
    if let Some(reason) = interrupted {
        reply["interrupted"] = json!(true);
        reply["interruptionReason"] = json!(reason);
    }
    reply
}

fn with(mut turns: Vec<Value>, more: &[Value]) -> Value {
    turns.extend_from_slice(more);
    json!(turns)
}

#[test]
fn a_stopped_runs_late_reply_is_its_own_never_the_one_before() {
    let running = json!({ "status": "running" });
    let third = turn("user", "2026-12-25T10:03:00.300Z", "Third");
    let streaming = json!({ "role": "assistant", "content": "", "timestamp": "2026-12-25T10:03:03.000Z", "streaming": true });
    let one = "2026-12-25T10:01:00.000Z";
    for at in ["2026-12-25T10:03:00.002Z", "2026-12-25T10:03:02.500Z"] {
        let stopped = late(at, "Half done", Some("Stopped by the user"));
        let own = json!({ "reply": "" });
        // Stored before the next message, with or without the next run's reply.
        let turns = with(before_run(one), &[stopped.clone(), third.clone()]);
        assert_eq!(ended_run(running.clone(), ENDED, "cancelled", turns), own);
        let turns = with(before_run(one), &[stopped.clone(), third.clone(), streaming.clone()]);
        assert_eq!(ended_run(running.clone(), ENDED, "cancelled", turns), own);
        // Stored after it.
        let turns = with(before_run(one), &[third.clone(), stopped.clone()]);
        assert_eq!(ended_run(running.clone(), ENDED, "cancelled", turns), own);
        // While the chat still stands at the stopped run.
        let stands = json!({ "status": "cancelled", "endTime": ENDED });
        assert_eq!(ended_run(stands, ENDED, "cancelled", with(before_run(one), &[stopped])), own);
    }
}

#[test]
fn a_failed_runs_late_reply_carries_its_error() {
    let running = json!({ "status": "running" });
    let next = turn("user", "2026-12-25T10:03:01.000Z", "Next");
    let one = "2026-12-25T10:01:00.000Z";
    let failed = late("2026-12-25T10:03:00.001Z", "Error: Out of disk space", None);
    assert_eq!(
        ended_run(running.clone(), ENDED, "failed", with(before_run(one), &[failed, next.clone()])),
        json!({ "reply": "Error: Out of disk space" })
    );
    let partial = late("2026-12-25T10:03:00.001Z", "Partial", Some("Lost the session"));
    assert_eq!(
        ended_run(running, ENDED, "failed", with(before_run(one), &[partial, next])),
        json!({ "reply": "", "error": "Lost the session" })
    );
}

#[test]
fn a_completed_runs_late_reply_is_its_own_or_nothing() {
    let running = json!({ "status": "running" });
    let next = turn("user", "2026-12-25T10:03:01.000Z", "Next");
    let two = late("2026-12-25T10:03:00.050Z", "Two", None);
    // "One" came long before this run ended: the late reply is this run's.
    let long_before = "2026-12-25T10:01:00.000Z";
    let turns = with(before_run(long_before), &[two.clone(), next.clone()]);
    assert_eq!(ended_run(running.clone(), ENDED, "completed", turns), json!({ "reply": "Two" }));
    // "One" came just before the end too: either could be this run's.
    let just_before = "2026-12-25T10:02:58.000Z";
    let turns = with(before_run(just_before), &[two.clone(), next.clone()]);
    assert_eq!(ended_run(running.clone(), ENDED, "completed", turns), Value::Null);
    // This run replied in time, and the next two runs started: a quick reply
    // of the next run can't be told from a late one of this run.
    let mine = [
        turn("user", "2026-12-25T10:02:00.000Z", "Second"),
        turn("assistant", "2026-12-25T10:02:59.999Z", "Mine"),
        turn("user", "2026-12-25T10:03:00.500Z", "Third"),
    ];
    let quick = turn("assistant", "2026-12-25T10:03:05.000Z", "Quick");
    let turns = with(mine.to_vec(), &[quick, next.clone()]);
    assert_eq!(ended_run(running.clone(), ENDED, "completed", turns), Value::Null);
    let slow = turn("assistant", "2026-12-25T10:05:00.000Z", "Slow");
    let turns = with(mine.to_vec(), &[slow, next]);
    assert_eq!(ended_run(running, ENDED, "completed", turns), json!({ "reply": "Mine" }));
}

#[test]
fn a_late_reply_not_stored_yet_is_read_again() {
    let one = "2026-12-25T10:01:00.000Z";
    let running = json!({ "status": "running" });
    let next = turn("user", "2026-12-25T10:03:01.000Z", "Next");
    for (status, reply, own) in [
        (
            "cancelled",
            late("2026-12-25T10:03:02.500Z", "Half", Some("Stopped")),
            json!({ "reply": "" }),
        ),
        ("completed", late("2026-12-25T10:03:00.050Z", "Two", None), json!({ "reply": "Two" })),
    ] {
        // The next run started first: nothing yet, then its own reply.
        let unread = with(before_run(one), std::slice::from_ref(&next));
        assert_eq!(ended_run(running.clone(), ENDED, status, unread), Value::Null);
        let read = with(before_run(one), &[next.clone(), reply.clone()]);
        assert_eq!(ended_run(running.clone(), ENDED, status, read), own);
        // The chat still stands at the run: nothing yet, then its own reply.
        let stands = json!({ "status": status, "endTime": ENDED });
        assert_eq!(ended_run(stands.clone(), ENDED, status, json!(before_run(one))), Value::Null);
        let read = with(before_run(one), &[reply]);
        assert_eq!(ended_run(stands, ENDED, status, read), own);
    }
}

#[test]
fn a_reply_read_while_the_next_run_starts_is_read_again() {
    let one = "2026-12-25T10:01:00.000Z";
    let chat = json!({ "processId": "c1", "status": "cancelled", "endTime": ENDED });
    let args = json!({
        "process": { "status": "cancelled", "endTime": ENDED },
        "after": { "status": "running" },
        "chat": chat,
        "turns": with(before_run(one), &[turn("user", "2026-12-25T10:03:01.000Z", "Next")]),
    });
    assert_eq!(thread("endedRun", args), Value::Null);
}

const UNREAD: &str =
    "The thread finished, but its reply couldn't be read. Open the thread to see it.";

#[test]
fn a_run_told_without_its_text_is_read_before_it_is_offered() {
    let (first, second) = ("2026-12-25T20:47:00.000Z", "2026-12-25T20:48:00.000Z");
    let (_, mut args) = told_run(first, "", json!({}));
    args.as_object_mut().unwrap().remove("result");
    let held = thread("runEnded", args);
    let runs = |link: &Value| link["reportPendingRuns"].as_array().cloned().unwrap_or_default();
    assert_eq!(runs(&held)[0]["unread"]["sandbox"]["id"], "s1");
    assert_eq!(thread("nextUnread", json!({ "link": held }))["sandbox"]["id"], "s1");
    // A later run told with its text waits behind it.
    let held = thread("runEnded", told_run(second, "Two", held).1);
    assert_eq!(runs(&held).len(), 2);

    let key = format!("run:completed:{first}");
    let read = json!({ "link": held, "key": key, "result": { "reply": "One" } });
    let read = thread("unreadRead", read)["put"].clone();
    let after = runs(&read);
    assert_eq!(after.len(), 2);
    assert_eq!(after[0]["report"]["summary"], "One");
    assert_eq!(after[0]["report"]["key"], format!("run:completed:{first}"));
    assert!(after[0].get("unread").is_none() && after[0]["report"].get("reason").is_none());
    assert_eq!(after[1]["report"]["summary"], "Two");
    assert_eq!(thread("nextUnread", json!({ "link": read })), Value::Null);
}

#[test]
fn a_run_behind_a_held_one_is_read_and_offered_in_its_place() {
    let ends = [1, 2, 3].map(|minute| format!("2026-12-25T20:0{minute}:00.000Z"));
    let keys = ends.each_ref().map(|end| format!("run:completed:{end}"));
    let mut link = json!({});
    for (at, end) in ends.iter().enumerate() {
        let (_, mut args) = told_run(end, &format!("Reply {at}"), link);
        if at == 1 {
            args.as_object_mut().unwrap().remove("result");
        }
        link = thread("runEnded", args);
    }
    let after = |link: &Value, key: &str| json!({ "link": link, "after": key });
    assert_eq!(thread("nextUnread", json!({ "link": link })), Value::Null);
    assert_eq!(thread("nextUnread", after(&link, &keys[0]))["key"], keys[1]);
    let read = json!({ "link": link, "key": keys[1], "result": { "reply": "Reply 1" } });
    let link = thread("unreadRead", read)["put"].clone();

    let mut report = thread("nextReport", json!({ "link": link }));
    for (at, key) in keys.iter().enumerate() {
        assert_eq!(report["key"], *key);
        assert_eq!(report["summary"], format!("Reply {at}"));
        assert_eq!(report["initial"], at == 0);
        assert!(report["heldSince"].is_number(), "{report}");
        report = thread("nextReport", after(&link, key));
    }
    assert_eq!(report, Value::Null);
}

#[test]
fn a_reply_that_cant_be_read_is_said_plainly() {
    let key = "run:completed:2026-12-25T14:22:00.000Z";
    let (_, mut args) = told_run("2026-12-25T14:22:00.000Z", "", json!({}));
    args.as_object_mut().unwrap().remove("result");
    let mut link = thread("runEnded", args);
    for _ in 0..2 {
        link = thread("unreadRead", json!({ "link": link, "key": key }))["put"].clone();
        assert!(thread("nextUnread", json!({ "link": link })).is_object());
    }
    link = thread("unreadRead", json!({ "link": link, "key": key }))["put"].clone();
    assert_eq!(thread("nextUnread", json!({ "link": link })), Value::Null);
    let report = thread("nextReport", json!({ "link": link }));
    assert_eq!(report["summary"], "");
    assert_eq!(report["reason"], UNREAD);
    assert!(!report.to_string().contains("Could not verify"));
}

/// Turns of a thread whose first message came from the project chat, then
/// `more` as `(role, content, extra fields)`, one minute apart.
fn talk(more: &[(&str, &str, Value)]) -> Value {
    let first = [
        ("user", "Build it", json!({ "turnSource": { "source": "chat", "role": "orchestrator" } })),
        ("assistant", "Built", json!({})),
    ];
    let turns = first.iter().chain(more).enumerate().map(|(index, (role, content, extra))| {
        let mut turn = turn(role, &format!("2026-12-25T14:{index:02}:00.000Z"), content);
        turn["turnIndex"] = json!(index);
        for (key, value) in extra.as_object().unwrap() {
            turn[key] = value.clone();
        }
        turn
    });
    json!(turns.collect::<Vec<_>>())
}

#[test]
fn a_run_is_the_users_only_when_nobody_else_had_a_part_in_it() {
    let asked = |more: &[(&str, &str, Value)]| {
        thread("lastAsked", json!({ "turns": talk(more) }))["text"].clone()
    };
    let none = || json!({});
    let chat = || json!({ "turnSource": { "source": "chat", "role": "orchestrator" } });
    let fix = || json!({ "turnSource": { "source": "trigger" } });
    let steered = |mut turn: Value| {
        turn["steered"] = json!(true);
        turn
    };
    let answers = "<coc-ask-user-resume>\nx\n</coc-ask-user-resume>\n\n1. Yes";
    let typed = ("user", "Make it\nblue", none());
    let done = ("assistant", "Blue", none());

    assert_eq!(asked(&[]), Value::Null, "the project chat's own task");
    assert_eq!(asked(std::slice::from_ref(&typed)), "Make it blue");
    assert_eq!(asked(&[("user", "Next", chat())]), Value::Null);
    // Steering: whoever adds to a run has a part in it.
    assert_eq!(asked(&[typed.clone(), ("user", "Also", steered(chat()))]), Value::Null);
    assert_eq!(asked(&[("user", "Next", chat()), ("user", "No", steered(none()))]), Value::Null);
    assert_eq!(asked(&[typed.clone(), ("user", "Dark", steered(none()))]), "Dark");
    // What nobody typed goes on with the work before it.
    for follow in [("user", "Fix CI", fix()), ("user", answers, none())] {
        assert_eq!(asked(&[typed.clone(), done.clone(), follow.clone()]), "Make it blue");
        assert_eq!(asked(&[follow]), Value::Null);
    }
    // So does the run after one that was cut off.
    let cut = ("assistant", "", json!({ "interrupted": true }));
    let given = [("user", "Next", chat()), cut.clone(), typed.clone()];
    assert_eq!(asked(&given), Value::Null);
    assert_eq!(asked(&[typed.clone(), cut, ("user", "Go on", none())]), "Go on");
    // Not far enough back to tell.
    let turns = json!([turn("assistant", "2026-12-25T14:00:00.000Z", "x")]);
    assert_eq!(thread("lastAsked", json!({ "turns": turns })), Value::Null);
    // The first message of a thread is the one it was started with.
    let first = json!([{ "role": "user", "content": "Fix", "turnIndex": 0 }]);
    assert_eq!(thread("lastAsked", json!({ "turns": first })), Value::Null);
}

#[test]
fn a_run_the_user_asked_for_says_so() {
    let end = "2026-12-25T14:03:00.000Z";
    let turns = talk(&[("user", "Make it blue", json!({})), ("assistant", "Blue", json!({}))]);
    let mut args = json!({
        "process": { "status": "completed", "endTime": end },
        "chat": { "processId": "c1", "status": "completed", "endTime": end },
        "turns": turns,
    });
    let asked = json!({ "by": "user", "text": "Make it blue" });
    let users = json!({ "reply": "Blue", "asked": asked });
    assert_eq!(thread("endedRun", args.clone()), users);

    // Unless its agent closed a task that the project chat gave.
    let chat = json!({ "source": "chat" });
    for (from, turn, result) in [
        (chat.clone(), 2, json!({ "reply": "Blue" })),
        (chat, 0, users.clone()),
        (Value::Null, 2, users),
    ] {
        let current = json!({ "state": "done", "relayFrom": from, "turn": turn });
        args["process"]["upNext"] = json!({ "tasks": [], "current": current });
        assert_eq!(thread("endedRun", args.clone()), result);
    }
}

#[test]
fn local_runs_use_the_sandbox_quiet_waiting_and_blocked_rules() {
    let end = "2026-12-25T14:03:00.000Z";
    let process = |turns: Value| {
        let stored = turns.clone();
        thread(
            "localRun",
            json!({
                "process": {
                    "id": "c1", "status": "completed", "endTime": end,
                    "conversationTurns": stored,
                },
                "turns": turns,
            }),
        )
    };
    let user = talk(&[("user", "My own follow-up", json!({})), ("assistant", "Done", json!({}))]);
    assert_eq!(process(user), Value::Null);

    let asked = talk(&[
        ("user", "Go on", json!({ "source": "chat" })),
        ("assistant", "Which one?", json!({})),
    ]);
    let waiting = thread(
        "localRun",
        json!({
            "process": {
                "id": "c1", "status": "completed", "endTime": end,
                "pendingAskUser": { "batchId": "q1", "questions": [{ "question": "Which?" }] },
            },
            "turns": asked,
        }),
    );
    assert_eq!((&waiting["outcome"], &waiting["askBatchId"]), (&json!("waiting"), &json!("q1")));

    let current = json!({ "state": "blocked", "relayFrom": { "source": "chat" }, "turn": 2 });
    let blocked = thread(
        "localRun",
        json!({
            "process": {
                "id": "c1", "status": "completed", "endTime": end,
                "upNext": { "tasks": [], "current": current },
            },
            "turns": talk(&[
                ("user", "Go on", json!({ "source": "chat" })),
                ("assistant", "Need access", json!({})),
            ]),
        }),
    );
    assert_eq!(blocked["needsUser"], true);
}

#[test]
fn a_run_whose_agent_is_blocked_needs_the_user() {
    let end = "2026-12-25T14:03:00.000Z";
    let given = json!({ "source": "chat" });
    let mut args = json!({
        "process": { "status": "completed", "endTime": end },
        "chat": { "processId": "c1", "status": "completed", "endTime": end },
        "turns": talk(&[("user", "Go on", given.clone()), ("assistant", "Which one?", json!({}))]),
    });
    let mut blocked_at = |turn: i64| {
        let current = json!({ "state": "blocked", "relayFrom": given, "turn": turn });
        args["process"]["upNext"] = json!({ "tasks": [], "current": current });
        thread("endedRun", args.clone())
    };
    let result = blocked_at(2);
    assert_eq!(result, json!({ "reply": "Which one?", "blocked": true }));
    assert!(blocked_at(0).get("blocked").is_none(), "of an earlier run");

    let (_, mut told) = told_run(end, "Which one?", json!({}));
    told["result"] = result;
    let link = thread("runEnded", told);
    assert_eq!(thread("nextReport", json!({ "link": link }))["needsUser"], true);
}

#[test]
fn a_thread_with_a_next_task_goes_on_until_it_waits_for_the_user() {
    let goes_on = |chat: Value| thread("goesOn", json!({ "chat": chat })) == json!(true);
    let next = json!(["Then the docs"]);
    assert!(goes_on(json!({ "status": "completed", "upNext": next })));
    assert!(!goes_on(json!({ "status": "completed" })));
    assert!(!goes_on(json!({ "upNext": next, "upNextHold": "blocked" })));
    assert!(!goes_on(json!({ "upNext": next, "pendingAskUserCount": 1 })));
}

/// `runEnded` for a thread that told its first result, with `result` asked by
/// the user and the pull requests its sandbox lists.
fn typed_run(link: &Value, end: &str, status: &str, reply: &str, listed: Value) -> Value {
    let (_, mut args) = told_run(end, reply, json!({}));
    args["link"] = link.clone();
    args["sandbox"]["chats"][0]["status"] = json!(status);
    args["sandbox"]["repos"] = listed;
    args["result"]["asked"] = json!({ "by": "user", "text": "Make it blue" });
    if status == "failed" {
        args["result"]["error"] = json!("boom");
    }
    thread("runEnded", args)
}

fn told_link() -> Value {
    told_run(
        "",
        "",
        json!({
            "report": { "state": "reported" }, "reportPullRequests": [],
            "reportKey": "run:completed:2026-12-12T10:00:00.000Z",
        }),
    )
    .0
}

fn listed(number: u32, state: &str) -> Value {
    let url = format!("https://github.com/acme/app/pull/{number}");
    json!({ "name": "app", "pullRequest": { "url": url, "state": state } })
}

#[test]
fn work_the_user_typed_leaves_one_note_and_no_result() {
    let mut link = told_link();
    for minute in 1..=5 {
        let end = format!("2026-12-12T10:0{minute}:00.000Z");
        link = typed_run(&link, &end, "completed", &format!("Reply {minute}"), json!([]));
        assert_eq!(thread("nextReport", json!({ "link": link })), Value::Null);
        assert_eq!(link["report"]["state"], "suppressed");
        // The same run, listed or told again, is not news.
        assert_eq!(typed_run(&link, &end, "completed", "Again", json!([])), Value::Null);
    }
    assert_eq!(link["note"]["asked"], "Make it blue");
    assert_eq!(link["note"]["reply"], "Reply 5");
    let long =
        typed_run(&link, "2026-12-12T10:06:00.000Z", "completed", &"é\n".repeat(500), json!([]));
    assert_eq!(long["note"]["reply"].as_str().unwrap().chars().count(), 161);
}

#[test]
fn failures_first_results_and_unknown_askers_still_go_back() {
    let end = "2026-12-12T10:01:00.000Z";
    let report = |link: Value| thread("nextReport", json!({ "link": link }));
    let failed = report(typed_run(&told_link(), end, "failed", "", json!([])));
    assert_eq!((&failed["outcome"], &failed["reason"]), (&json!("failed"), &json!("boom")));
    let (first, _) = told_run(end, "", json!({}));
    assert_eq!(report(typed_run(&first, end, "completed", "One", json!([])))["summary"], "One");
    // From an older server, which does not say who asked.
    let (_, mut args) = told_run(end, "Two", json!({}));
    args["link"] = told_link();
    assert_eq!(report(thread("runEnded", args))["summary"], "Two");
}

#[test]
fn a_run_told_without_its_text_is_quiet_once_read() {
    let (_, mut args) = told_run("2026-12-12T10:01:00.000Z", "", json!({}));
    args["link"] = told_link();
    args.as_object_mut().unwrap().remove("result");
    let link = thread("runEnded", args);
    let result = json!({ "reply": "Blue", "asked": { "by": "user", "text": "Make it blue" } });
    let key = "run:completed:2026-12-12T10:01:00.000Z";
    let read = json!({ "link": link, "key": key, "result": result });
    let link = thread("unreadRead", read)["put"].clone();
    assert_eq!(thread("nextReport", json!({ "link": link })), Value::Null);
    assert_eq!(link["note"]["reply"], "Blue");
}

#[test]
fn news_of_a_pull_request_follows_the_work_that_opened_it() {
    let event = |link: &Value, repos: Value, asked: Value| {
        let sandbox = json!({ "id": "s1", "status": "ready", "repos": repos });
        let args = json!({ "link": link, "current": link, "sandbox": sandbox, "asked": asked });
        (thread("opensPullRequest", args.clone()), thread("pullRequestEvent", args))
    };
    let user = || json!({ "by": "user", "text": "Open one" });

    // Opened while the user's own run still runs, then merged.
    let (opens, opened) = event(&told_link(), json!([listed(1, "open")]), user());
    assert_eq!((opens, &opened["report"]), (json!(true), &Value::Null));
    let link = opened["put"].clone();
    assert_eq!(link["note"]["asked"], "Open one");
    assert_eq!(link["note"]["pullRequests"][0]["state"], "open");
    assert_eq!(event(&link, json!([listed(1, "open")]), Value::Null), (json!(false), json!({})));
    let (_, merged) = event(&link, json!([listed(1, "merged")]), Value::Null);
    assert_eq!(merged["report"], Value::Null);
    assert_eq!(merged["put"]["note"]["pullRequests"][0]["state"], "merged");
    let (_, again) = event(&merged["put"], json!([listed(1, "merged")]), Value::Null);
    assert_eq!(again, json!({}));

    // First seen when the run has ended: the same.
    let end = "2026-12-12T10:01:00.000Z";
    let link = typed_run(&told_link(), end, "completed", "Opened", json!([listed(1, "open")]));
    let (_, merged) = event(&link, json!([listed(1, "merged")]), Value::Null);
    assert_eq!(merged["report"], Value::Null);
    assert_eq!(merged["put"]["note"]["reply"], "Opened");

    // The project chat's own pull request still reports, also when the user's
    // work merges it.
    let (_, opened) = event(&told_link(), json!([listed(2, "open")]), Value::Null);
    assert_eq!(opened["report"]["summary"], "Opened https://github.com/acme/app/pull/2");
    let mut link = told_link();
    link["reportPullRequests"] =
        json!([{ "name": "app", "url": listed(2, "")["pullRequest"]["url"], "state": "open" }]);
    let both = json!([listed(2, "merged"), listed(3, "open")]);
    let link = typed_run(&link, end, "completed", "Merged", both.clone());
    assert_eq!(link["note"]["pullRequests"].as_array().unwrap().len(), 1);
    let (_, merged) = event(&link, both, Value::Null);
    let summary = merged["report"]["summary"].as_str().unwrap();
    assert_eq!(summary, "Merged https://github.com/acme/app/pull/2");

    let mut link = told_link();
    link["reportPullRequests"] =
        json!([{ "name": "app", "url": listed(4, "")["pullRequest"]["url"], "state": "open" }]);
    let (_, closed) = event(&link, json!([listed(4, "closed")]), Value::Null);
    assert_eq!(closed["report"]["summary"], "Closed https://github.com/acme/app/pull/4");

    let (_, draft) = event(&told_link(), json!([listed(5, "draft")]), Value::Null);
    assert_eq!(draft["report"]["summary"], "Opened https://github.com/acme/app/pull/5 (draft)");
}
