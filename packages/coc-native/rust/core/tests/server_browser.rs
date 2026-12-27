//! Replays `fixtures/server_browser/golden.json` (what coc's pre-port
//! TypeScript answered) against `core::server_browser` and
//! `core::peer_channel::routing`.

use std::path::{Path, PathBuf};

use coc_native_core::peer_channel::routing;
use coc_native_core::ralph::json::Js;
use coc_native_core::server_browser::run;

fn golden(key: &str) -> Vec<Js> {
    let golden = Js::parse(include_str!("fixtures/server_browser/golden.json")).unwrap();
    match golden.prop(key) {
        Js::Arr(rows) => rows,
        _ => panic!("no {key}"),
    }
}

/// Text with object keys sorted and `undefined` keys left out.
fn text(value: &Js) -> String {
    fn sort(value: &Js) -> Js {
        match value {
            Js::Arr(items) => Js::Arr(items.iter().map(sort).collect()),
            Js::Obj(entries) => {
                let mut entries: Vec<_> =
                    entries.iter().map(|(k, v)| (k.clone(), sort(v))).collect();
                entries.sort_by(|a, b| a.0.cmp(&b.0));
                Js::Obj(entries)
            }
            other => other.clone(),
        }
    }
    sort(value).stringify().unwrap_or_else(|| "null".into())
}

#[test]
fn inputs_become_the_same_calls() {
    for case in golden("inputs") {
        let op = case.spread(vec![("op", Js::str("inputCall"))]);
        assert_eq!(text(&run(&op).unwrap()), text(&case.prop("call")), "{}", text(&case));
    }
}

#[test]
fn the_same_pages_are_allowed() {
    for case in golden("pages") {
        let ask = |op: &str| run(&case.spread(vec![("op", Js::str(op))])).unwrap();
        assert_eq!(ask("pageAllowed"), case.prop("allowed"), "{}", text(&case));
        assert_eq!(ask("pageRefusal"), case.prop("refusal"));
    }
}

#[test]
fn a_shared_sign_in_brings_only_its_own_cookies() {
    for case in golden("signIns") {
        match run(&case.spread(vec![("op", Js::str("signIn"))])) {
            Ok(answer) => assert_eq!(text(&answer), text(&case.prop("signIn")), "{}", text(&case)),
            Err(error) => assert_eq!(Js::Str(error), case.prop("error"), "{}", text(&case)),
        }
    }
}

#[test]
fn the_same_peers_are_dialed() {
    for case in golden("peers") {
        let op = case.spread(vec![("op", Js::str("dialable"))]);
        assert_eq!(text(&routing::run(&op).unwrap()), text(&case.prop("peers")));
    }
}

#[test]
fn thread_messages_go_only_where_they_went() {
    let cases = golden("messages");
    assert!(cases.len() > 200);
    for case in cases {
        let (payload, stored) = (case.prop("payload"), case.prop("stored"));
        // The caller looks a thread up only when both are named.
        let named = payload.prop("project").truthy() && payload.prop("sandboxId").truthy();
        let mut op = stored.spread(vec![
            ("op", Js::str("threadMessage")),
            ("from", Js::str("arm")),
            ("payload", payload.clone()),
        ]);
        if !named {
            op.set("thread", Js::Undef);
        }
        let route = routing::run(&op).unwrap();
        let (answer, sent) = (case.prop("answer"), case.prop("sent"));
        match answer.prop("status").js_string().as_str() {
            "refused" => assert_eq!(route.prop("refused"), answer.prop("reason")),
            "delivered" => {
                assert_eq!(route.prop("post"), answer.prop("chatId"), "{}", text(&case));
                assert_eq!(text(&route.prop("relayFrom")), text(&sent.prop("relayFrom")));
            }
            _ => {
                assert_eq!(route.prop("forward"), answer.prop("chatId"), "{}", text(&case));
                assert_eq!(route.prop("peer"), sent.prop("peer"));
                let from = sent.prop("payload").prop("from");
                assert_eq!(route.prop("relayFrom").prop("title"), from.prop("title"));
            }
        }
    }
}

#[test]
fn an_exit_names_the_signal_or_code_and_what_was_printed() {
    let message = |fields: Vec<(&str, Js)>| {
        let op = Js::obj([vec![("op", Js::str("exitMessage"))], fields].concat());
        run(&op).unwrap().js_string()
    };
    let printed = message(vec![("code", Js::Num(127.0)), ("stderr", Js::str(" no lib\n"))]);
    assert_eq!(printed, "Chromium stopped (exit code 127): no lib");
    let killed = message(vec![("signal", Js::str("SIGKILL")), ("stderr", Js::str("\n"))]);
    assert_eq!(killed, "Chromium stopped (SIGKILL)");
    let blocked =
        message(vec![("sandboxBlocked", Js::Bool(true)), ("executable", Js::str("/b/chromium"))]);
    assert!(blocked.contains("/b/chromium") && blocked.contains("AppArmor profile"));
    assert!(!blocked.contains("--no-sandbox"));
}

/// The browser found with these variables, or why there is none.
fn found(platform: &str, env: &[(&str, &Path)], home: &Path) -> Result<PathBuf, String> {
    let path = |path: &Path| Js::str(path.to_str().unwrap());
    let env = env.iter().map(|(name, value)| (*name, path(value))).collect();
    run(&Js::obj(vec![
        ("op", Js::str("findChromium")),
        ("platform", Js::str(platform)),
        ("env", Js::obj(env)),
        ("home", path(home)),
    ]))
    .map(|found| found.js_string().into())
}

#[test]
fn an_installed_browser_comes_before_the_newest_of_playwright() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let program = |parts: &[&str]| {
        let file = parts.iter().fold(home.to_owned(), |path, part| path.join(part));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        file
    };
    let bin = home.join("bin");
    let path: &[(&str, &Path)] = &[("PATH", &bin)];
    let none = found("linux", path, home).unwrap_err();
    assert!(none.contains("npx playwright install --with-deps chromium"), "{none}");

    let cache = [".cache", "ms-playwright"];
    program(&[&cache[..], &["chromium-998", "chrome-linux", "chrome"]].concat());
    let newest = program(&[&cache[..], &["chromium-1200", "chrome-linux64", "chrome"]].concat());
    program(&[&cache[..], &["chromium_headless_shell-1300", "chrome-linux", "chrome"]].concat());
    assert_eq!(found("linux", path, home), Ok(newest));
    let installed = program(&["bin", "chromium"]);
    assert_eq!(found("linux", path, home), Ok(installed));

    let edge = program(&["Program Files", "Microsoft", "Edge", "Application", "msedge.exe"]);
    let programs = home.join("Program Files");
    assert_eq!(found("win32", &[("PROGRAMFILES", &programs)], home), Ok(edge));

    // A named browser is the only one looked at.
    let named = program(&["custom"]);
    assert_eq!(found("linux", &[("COC_BROWSER_PATH", &named), path[0]], home), Ok(named));
    let missing = home.join("nope");
    let refused = found("linux", &[("COC_BROWSER_PATH", &missing), path[0]], home).unwrap_err();
    assert!(refused.contains("COC_BROWSER_PATH does not point"), "{refused}");
}
