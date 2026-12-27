//! What a tool script can do, as this program's own engine
//! (`coc-server tool-script`) runs it for `coc_native_core::tool_script`.

use std::future::pending;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use coc_native_core::tool_script::{
    self, Engine, Outcome, Script, ToolAnswer, ToolCall, ToolHost, MAX_CALLS, MAX_IN_FLIGHT,
};
use coc_native_core::transcripts::json::Json;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

/// The tools of these scripts, and what they heard.
#[derive(Default)]
struct Tools {
    events: Mutex<Vec<Value>>,
    /// The id, tool and arguments of each call.
    heard: Mutex<Vec<(String, String, String)>>,
    active: Arc<AtomicUsize>,
    peak: Arc<AtomicUsize>,
    /// How many calls of `hang` wait, and were dropped.
    hanging: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
    /// Cancelled once this many calls of `hang` wait.
    stop: Option<(usize, CancellationToken)>,
}

struct Dropped(Arc<AtomicUsize>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

impl ToolHost for Tools {
    fn call(&self, id: &str, name: &str, args: &Json) -> ToolCall {
        let args = args.stringify();
        self.heard.lock().unwrap().push((id.into(), name.into(), args.clone()));
        let say = |text: &str| Ok(ToolAnswer { text: text.into(), images: 0 });
        let answer = match name {
            "echo" => say(&format!(r#"{{"got":{args}}}"#)),
            "text" => say("plain words"),
            "keep" => say("{\"z\":1,\"a\":\"\u{2028} \u{1f600}\"}"),
            "shot" => Ok(ToolAnswer { text: "see image".into(), images: 1 }),
            "slow" => {
                let (active, peak) = (Arc::clone(&self.active), Arc::clone(&self.peak));
                return Box::pin(async move {
                    peak.fetch_max(active.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(10)).await;
                    active.fetch_sub(1, Ordering::SeqCst);
                    Ok(ToolAnswer { text: "ok".into(), images: 0 })
                });
            }
            "hang" => {
                let hanging = self.hanging.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some((_, stop)) = self.stop.as_ref().filter(|(at, _)| *at == hanging) {
                    stop.cancel();
                }
                let dropped = Dropped(Arc::clone(&self.dropped));
                return Box::pin(async move {
                    let _dropped = dropped;
                    pending().await
                });
            }
            _ => Err("nope".into()),
        };
        Box::pin(async { answer })
    }

    fn event(&self, event: Json) {
        self.events.lock().unwrap().push(value(&event));
    }
}

impl Tools {
    /// `type:tool` of the calls that `parent` made.
    fn shown(&self, parent: &str) -> Vec<String> {
        let events = self.events.lock().unwrap();
        let of = events.iter().filter(|event| event["parentToolCallId"] == parent);
        of.map(|event| format!("{}:{}", text(&event["type"]), text(&event["toolName"]))).collect()
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn value(json: &Json) -> Value {
    serde_json::from_str(&json.stringify()).unwrap()
}

fn script(code: &str) -> Script {
    let tools = ["echo", "text", "fails", "keep", "shot", "slow", "hang"];
    Script {
        code: code.into(),
        engine: Engine::Own(PathBuf::from(env!("CARGO_BIN_EXE_coc-server"))),
        tools: tools.map(str::to_owned).to_vec(),
        call_id: "script-1".into(),
        depth: 1,
        state: None,
        require_json_result: false,
        allow_nested: true,
    }
}

async fn run_with(script: Script, tools: &Arc<Tools>, stop: &CancellationToken) -> Outcome {
    let run = tool_script::run(script, Arc::clone(tools) as Arc<dyn ToolHost>, stop);
    tokio::time::timeout(Duration::from_secs(60), run).await.expect("the script ends")
}

async fn outcome(script: Script) -> Outcome {
    run_with(script, &Arc::default(), &CancellationToken::new()).await
}

/// What the script `code` returns.
async fn returned(code: &str) -> Value {
    value(&outcome(script(code)).await.result.expect(code))
}

/// The error that ends `script`.
async fn error(script: Script) -> Value {
    value(&outcome(script).await.result.expect_err("an error"))
}

fn strict(code: &str) -> Script {
    Script { require_json_result: true, ..script(code) }
}

fn nested(code: &str) -> String {
    format!("return await tools.run_tool_script({{ code: {} }});", json!(code))
}

#[tokio::test]
async fn returns_the_value_the_logs_and_the_calls() {
    let code = r"
        console.log('start', { n: 1 });
        const a = await tools.echo({ x: 2 });
        const b = await tools.text({});
        console.warn('done');
        return { a, b, isArray: Array.isArray([1]) };
    ";
    let expected = json!({
        "result": { "a": { "got": { "x": 2 } }, "b": "plain words", "isArray": true },
        "logs": [{ "level": "log", "text": "start {\"n\":1}" }, { "level": "warn", "text": "done" }],
        "calls": [{ "name": "echo", "ok": true }, { "name": "text", "ok": true }],
        "callCount": 2,
    });
    assert_eq!(value(&outcome(script(code)).await.payload()), expected);
    assert_eq!(returned("await tools.text({});").await, Value::Null);
    let loose = returned("return { missing: undefined, number: NaN, state: typeof state };").await;
    assert_eq!(loose, json!({ "number": null, "state": "undefined" }));
    let shot = value(&outcome(script("return await tools.shot({});")).await.payload());
    assert_eq!(shot["result"], "see image");
    assert_eq!(shot["calls"], json!([{ "name": "shot", "ok": true, "images": 1 }]));
}

#[tokio::test]
async fn gives_the_state_to_a_background_script() {
    let state = r#"{"count":2,"values":[1],"text":"\"; throw new Error(\"injected\"); //"}"#;
    let code = r"
        if (!(state instanceof Object) || !(state.values instanceof Array)) throw new Error('realm');
        state.count++;
        state.values.push(2);
        return state;
    ";
    let run = outcome(Script { state: Json::parse(state), ..strict(code) }).await;
    let mut expected: Value = serde_json::from_str(state).unwrap();
    expected["count"] = json!(3);
    expected["values"] = json!([1, 2]);
    assert_eq!(value(&run.result.unwrap()), expected);
    let first = outcome(Script { state: Some(Json::Null), ..strict("return state;") }).await;
    assert_eq!(value(&first.result.unwrap()), Value::Null);
}

#[tokio::test]
async fn takes_only_json_from_a_background_script() {
    let refused = [
        "undefined",
        "NaN",
        "-Infinity",
        "1n",
        "Symbol('x')",
        "() => 1",
        "({ missing: undefined })",
        "[undefined]",
        "[, 1]",
        "({ n: NaN })",
        "new Date()",
        "new Map()",
        "new Set()",
        "new (class Value {})()",
        "({ get value() { throw new Error('must not invoke'); } })",
        "({ toJSON() { return 1; } })",
        "({ [Symbol('key')]: 1 })",
        "(() => { const value = {}; value.self = value; return value; })()",
    ];
    for expression in refused {
        let error = error(strict(&format!("return {expression};"))).await;
        assert_eq!(error["code"], "UNSERIALIZABLE_RESULT", "{expression}");
    }
    let code = r"
        Object.prototype.toJSON = () => { throw new Error('must not invoke'); };
        Array.prototype.toJSON = () => { throw new Error('must not invoke'); };
        const shared = { value: 2 };
        const plain = Object.create(null);
        plain.__proto__ = 'data';
        return { plain, shared: [shared, shared], values: [null, true, 'text', 3.5] };
    ";
    let expected = json!({
        "plain": { "__proto__": "data" }, "shared": [{ "value": 2 }, { "value": 2 }],
        "values": [null, true, "text", 3.5],
    });
    assert_eq!(value(&outcome(strict(code)).await.result.unwrap()), expected);
    for code in ["const a = {}; a.self = a; return a;", "return () => 1;"] {
        assert_eq!(error(script(code)).await["code"], "UNSERIALIZABLE_RESULT", "{code}");
    }
}

#[tokio::test]
async fn a_failed_call_can_be_caught() {
    let code = r"
        try { await tools.fails({}); } catch (e) {
            return [e instanceof ToolCallError, e instanceof Error, e.code, e.toolName, e.message];
        }
    ";
    let caught = value(&outcome(script(code)).await.payload());
    assert_eq!(caught["result"], json!([true, true, "TOOL_ERROR", "fails", "nope"]));
    assert_eq!(caught["calls"], json!([{ "name": "fails", "ok": false, "error": "nope" }]));
    let left = json!({ "name": "ToolCallError", "message": "nope", "code": "TOOL_ERROR" });
    assert_eq!(error(script("await tools.fails({});")).await, left);
    assert_eq!(error(script("return {")).await["name"], "SyntaxError");

    // Neither reaches a tool.
    for (code, expected) in [
        ("try { await tools.missing({}); } catch (e) { return e.code; }", "UNKNOWN_TOOL"),
        ("try { await tools.echo({ f: () => 1 }); } catch (e) { return e.code; }", "TOOL_ERROR"),
    ] {
        let run = outcome(script(code)).await;
        assert_eq!((value(&run.result.unwrap()), run.call_count), (json!(expected), 0));
    }
}

#[tokio::test]
async fn sends_plain_data_to_a_tool_and_back() {
    let tools = Arc::<Tools>::default();
    let code = r"
        const got = await tools.keep({ z: '\u2029', a: [1.5, null] });
        return { keys: Object.keys(got), text: got.a, none: await tools.keep() };
    ";
    let run = run_with(script(code), &tools, &CancellationToken::new()).await;
    let (sent, back) = ("{\"z\":\"\u{2029}\",\"a\":[1.5,null]}", "\u{2028} \u{1f600}");
    let heard: Vec<_> = tools.heard.lock().unwrap().iter().map(|call| call.2.clone()).collect();
    assert_eq!(heard, [sent, "{}"]);
    let expected = json!({ "keys": ["z", "a"], "text": back, "none": { "z": 1, "a": back } });
    assert_eq!(value(&run.result.unwrap()), expected);

    let code = r"
        const shared = { n: 1 };
        class Point { constructor() { this.x = 1; } get y() { return 2; } }
        const sent = await tools.echo({ at: new Date(0), map: new Map([[1, 2]]), point: new Point(),
            twice: [shared, shared], none: undefined, bad: NaN, holes: [, 1], toJSON: 'data', ['__proto__']: 'own' });
        const refused = [];
        const cycle = {}; cycle.self = cycle;
        for (const value of [cycle, 1n, tools.echo({}), Symbol('s')]) {
            await tools.echo({ value }).catch(error => refused.push(error.code + ' ' + error.message.startsWith('Arguments for echo must be plain data: ')));
        }
        return [JSON.stringify(sent.got), ...refused];
    ";
    let sent = r#"{"at":"1970-01-01T00:00:00.000Z","map":{},"point":{"x":1},"twice":[{"n":1},{"n":1}],"bad":null,"holes":[null,1],"toJSON":"data","__proto__":"own"}"#;
    let refused = "TOOL_ERROR true";
    assert_eq!(returned(code).await, json!([sent, refused, refused, refused, refused]));
}

#[tokio::test]
async fn limits_the_calls() {
    let all = format!("for (let i = 0; i < {MAX_CALLS}; i++) await tools.text({{}});");
    let tools = Arc::<Tools>::default();
    let code = format!("{all} try {{ await tools.text({{}}); }} catch (e) {{ return e.code; }}");
    let run = run_with(script(&code), &tools, &CancellationToken::new()).await;
    assert_eq!((value(&run.result.unwrap()), run.call_count), (json!("CALL_LIMIT"), MAX_CALLS));
    assert_eq!(tools.heard.lock().unwrap().len(), MAX_CALLS as usize);

    // A nested script has calls of its own, and is one of its parent's.
    let tools = Arc::<Tools>::default();
    let code = format!(
        "for (let i = 1; i < {MAX_CALLS}; i++) await tools.text({{}}); {}",
        nested(&format!("{all} return 'child';"))
    );
    let run = run_with(script(&code), &tools, &CancellationToken::new()).await;
    let child = value(&run.result.unwrap());
    assert_eq!((&child["result"], &child["callCount"]), (&json!("child"), &json!(MAX_CALLS)));
    assert_eq!(run.call_count, MAX_CALLS);
    assert_eq!(tools.heard.lock().unwrap().len(), 2 * MAX_CALLS as usize - 1);

    let tools = Arc::<Tools>::default();
    let code =
        "return (await Promise.all(Array.from({ length: 12 }, () => tools.slow({})))).length;";
    let run = run_with(script(code), &tools, &CancellationToken::new()).await;
    assert_eq!(value(&run.result.unwrap()), 12);
    assert_eq!(tools.peak.load(Ordering::SeqCst), MAX_IN_FLIGHT);
}

#[tokio::test]
async fn limits_the_nesting() {
    let deep = nested(&nested("return await tools.echo({ value: 3 });"));
    let found = returned(&deep).await;
    assert_eq!(found["result"]["result"], json!({ "got": { "value": 3 } }));
    let too_deep = error(Script { depth: 2, ..script(&deep) }).await;
    assert_eq!(too_deep["code"], "TOOL_ERROR");
    assert!(text(&too_deep["message"]).contains("at most 3 levels"), "{too_deep}");
    let code = "try { await tools.run_tool_script({ code: '' }); } catch (e) { return e.code; }";
    let direct = outcome(Script { depth: 3, ..script(code) }).await;
    assert_eq!(value(&direct.result.unwrap()), "DEPTH_LIMIT");

    let tools = Arc::<Tools>::default();
    let code = r"
        try { await tools.run_tool_script({ code: 'return await tools.echo({});' }); }
        catch (e) { return [e.code, e.message, await tools.echo({ value: 1 })]; }
    ";
    let alone = Script { allow_nested: false, ..script(code) };
    let run = run_with(alone, &tools, &CancellationToken::new()).await;
    let denied = value(&run.payload());
    assert_eq!(denied["result"][0], "TOOL_ERROR");
    assert!(text(&denied["result"][1]).contains("denied"), "{denied}");
    assert_eq!(denied["result"][2], json!({ "got": { "value": 1 } }));
    assert_eq!(denied["callCount"], 2);
    assert_eq!(tools.heard.lock().unwrap().len(), 1);
    assert_eq!(
        tools.shown("script-1")[..2],
        ["tool-start:run_tool_script", "tool-failed:run_tool_script"]
    );
}

#[tokio::test]
async fn shows_each_call_under_its_script() {
    let tools = Arc::<Tools>::default();
    let code = r"
        await tools.echo({ a: 1 });
        try { await tools.fails({}); } catch {}
        await tools.run_tool_script({ code: 'return await tools.echo({ b: 2 });' });
    ";
    run_with(script(code), &tools, &CancellationToken::new()).await.result.unwrap();
    let shown = [
        "tool-start:echo",
        "tool-complete:echo",
        "tool-start:fails",
        "tool-failed:fails",
        "tool-start:run_tool_script",
        "tool-complete:run_tool_script",
    ];
    assert_eq!(tools.shown("script-1"), shown);
    let events = tools.events.lock().unwrap().clone();
    assert_eq!(events.len(), 8);
    assert_eq!(events[0]["parameters"], json!({ "a": 1 }));
    assert_eq!(events[0]["toolCallId"], tools.heard.lock().unwrap()[0].0.as_str());
    let nested = events.iter().find(|event| event["toolName"] == "run_tool_script").unwrap();
    assert_eq!(tools.shown(text(&nested["toolCallId"])), shown[..2]);
}

#[tokio::test]
async fn a_stop_ends_a_script_and_what_it_started() {
    let stop = CancellationToken::new();
    let tools = Arc::new(Tools { stop: Some((2, stop.clone())), ..Tools::default() });
    let code = r"
        await Promise.all([tools.hang({}), tools.run_tool_script({ code: 'await tools.hang({});' })]);
    ";
    let run = run_with(script(code), &tools, &stop).await;
    assert_eq!(value(&run.result.unwrap_err())["code"], "ABORTED");
    let events = tools.events.lock().unwrap().clone();
    let failed: Vec<_> = events.iter().filter(|event| event["type"] == "tool-failed").collect();
    assert_eq!(failed.len(), 3);
    assert!(failed.iter().all(|event| event["error"] == "aborted"), "{failed:?}");
    let all_dropped = async {
        while tools.dropped.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), all_dropped).await.expect("no call goes on");

    for code in ["while (true) {}", "await new Promise(() => {});"] {
        let stop = CancellationToken::new();
        let later = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            later.cancel();
        });
        let run = run_with(strict(code), &Arc::default(), &stop).await;
        assert_eq!(value(&run.result.unwrap_err())["code"], "ABORTED", "{code}");
        // Stopped before it began.
        let run = run_with(script(code), &Arc::default(), &stop).await;
        assert_eq!(value(&run.result.unwrap_err())["code"], "ABORTED", "{code}");
    }
}

#[tokio::test]
async fn cancels_the_calls_a_script_did_not_wait_for() {
    let tools = Arc::<Tools>::default();
    let code = "tools.hang({}); await tools.text({}); return 1;";
    let run = run_with(script(code), &tools, &CancellationToken::new()).await;
    assert_eq!(value(&run.result.unwrap()), 1);
    let last = tools.events.lock().unwrap().last().cloned().unwrap();
    assert_eq!((&last["type"], &last["toolName"]), (&json!("tool-failed"), &json!("hang")));
    assert_eq!(last["error"], "aborted");
}

#[tokio::test]
async fn a_script_has_the_language_and_nothing_else() {
    let hidden = "[typeof require, typeof process, typeof fetch, typeof setTimeout, typeof module, typeof Intl]";
    assert_eq!(returned(&format!("return {hidden};")).await, json!(["undefined"].repeat(6)));
    let code = r"return [new Date(0).toISOString(), [3, 1].toSorted(), 'a-b'.match(/(?<x>\w)-/u).groups.x];";
    assert_eq!(returned(code).await, json!(["1970-01-01T00:00:00.000Z", [1, 3], "a"]));
    // It makes no code from strings.
    let code = r"
        const makers = [() => eval('1'), () => Function('return 1'), () => new (async () => {}).constructor('return 1'),
            () => (function* () {}).constructor('return 1'), () => (0, eval)('1')];
        return makers.map(make => { try { make(); return 'made'; } catch (e) { return e.name; } }).concat((() => {}) instanceof Function);
    ";
    let refused = "EvalError";
    assert_eq!(returned(code).await, json!([refused, refused, refused, refused, refused, true]));
}

#[tokio::test]
async fn a_script_that_goes_wrong_ends_with_an_error() {
    let left =
        error(script("Promise.reject(new TypeError('left alone')); await new Promise(() => {});"));
    assert_eq!(left.await, json!({ "name": "TypeError", "message": "left alone" }));
    let late = "const late = Promise.reject(1); try { await late; } catch (e) { return e; }";
    assert_eq!(returned(late).await, 1);
    let deep =
        "const deep = () => deep() + 1; try { deep(); } catch (e) { return e instanceof Error; }";
    assert_eq!(returned(deep).await, true);
    let memory = "const all = []; while (true) all.push(new Array(1e5).fill(1.5));";
    let memory = error(script(memory)).await;
    assert!(text(&memory["message"]).to_lowercase().contains("memory"), "{memory}");
}
