use std::process::Command;

use super::*;

const TOKEN: &str = "gho_test1234";

pub(crate) struct Setup {
    pub(crate) clis: CopilotClis,
    pub(crate) home: tempfile::TempDir,
}

pub(crate) fn node() -> Option<String> {
    let node = std::env::var("NODE").unwrap_or_else(|_| "node".into());
    Command::new(&node).arg("--version").output().ok().filter(|o| o.status.success()).map(|_| node)
}

/// CLIs that are the core's fake one, with only `env` (and what a program
/// needs) in their environment.
pub(crate) fn setup(node: String, env: &[(&str, &str)]) -> Setup {
    setup_for(node, env, None)
}

/// [`setup`] for chats that use the account of `accounts`.
pub(crate) fn setup_for(
    node: String,
    env: &[(&str, &str)],
    accounts: Option<ProviderAccounts>,
) -> Setup {
    let home = tempfile::tempdir().unwrap();
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/tests/fixtures/copilot/fake-cli.cjs");
    let mut all: Env = ["PATH", "SystemRoot"]
        .into_iter()
        .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
        .collect();
    all.extend(env.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())));
    let clis = CopilotClis::new(
        CliSettings {
            start_dir: home.path().to_owned(),
            program: Some((node, vec![script.to_string_lossy().into_owned()])),
            home: home.path().to_owned(),
            env: all,
        },
        accounts,
        Warmth::default(),
    );
    Setup { clis, home }
}

impl Setup {
    pub(crate) fn computer(&mut self) {
        let plugin = self.home.path().join("plugins/computer-use");
        std::fs::create_dir_all(&plugin).unwrap();
        std::fs::write(plugin.join("plugin.json"), "{}").unwrap();
        Arc::get_mut(&mut self.clis.0).unwrap().computer_plugin = Some(plugin);
    }

    fn sign_in(&self) {
        let config = json!({
            "lastLoggedInUser": { "host": "https://github.com", "login": "someone" },
            "authTokens": { "https://github.com:someone": { "token": TOKEN } },
        });
        std::fs::create_dir_all(self.home.path().join(".copilot")).unwrap();
        std::fs::write(self.home.path().join(".copilot/config.json"), config.to_string()).unwrap();
    }

    async fn warm(&self, key: &str) -> CliLease {
        let request = CliRequest { warm_key: Some(key.into()), ..CliRequest::default() };
        self.clis.acquire(&request).await.unwrap()
    }
}

macro_rules! node {
    () => {
        match node() {
            Some(node) => node,
            None => return eprintln!("skipped: node not found"),
        }
    };
}

async fn env(cli: &CliLease, name: &str) -> Value {
    let answer = cli.conn().call("env", &json!({ "name": name }).to_string()).await.unwrap();
    serde_json::from_str::<Value>(&answer).unwrap()["value"].clone()
}

async fn args(cli: &CliLease) -> Value {
    let answer = cli.conn().call("connect", "{}").await.unwrap();
    serde_json::from_str::<Value>(&answer).unwrap()["argv"].clone()
}

#[tokio::test]
async fn a_cli_starts_in_its_folder_with_its_own_environment() {
    let setup = setup(node!(), &[("NODE_DEBUG", "x"), ("ELECTRON_RUN_AS_NODE", "1"), ("A", "old")]);
    let folder = setup.home.path().join("repo");
    std::fs::create_dir(&folder).unwrap();
    let folder = folder.to_string_lossy().into_owned();
    let request = CliRequest {
        working_directory: Some(folder.clone()),
        env: Env::from([("A".into(), "new".into())]),
        ..CliRequest::default()
    };
    let cli = setup.clis.acquire(&request).await.unwrap();
    for (name, value) in [
        ("A", json!("new")),
        ("NODE_DEBUG", Value::Null),
        ("ELECTRON_RUN_AS_NODE", Value::Null),
        ("COPILOT_AUTO_UPDATE", json!("false")),
        ("COPILOT_RUNTIME_PROCESS_FILE_LOGGING", json!("1")),
        (SCOPE_BINDING_VAR, json!("allow_unbound_scopes")),
        ("COPILOT_SDK_AUTH_TOKEN", Value::Null),
    ] {
        assert_eq!(env(&cli, name).await, value, "{name}");
    }

    assert_eq!(args(&cli).await, json!(HEADLESS_ARGS));
    let config = std::fs::read_to_string(setup.home.path().join(".copilot/config.json")).unwrap();
    let config: Value = serde_json::from_str(&config).unwrap();
    assert_eq!(config["trusted_folders"].as_array().unwrap().len(), 1);
    // A question outside a turn is refused, not left open.
    let refused = cli.conn().call("ask", "{}").await.unwrap();
    assert!(refused.contains("Unhandled method userInput.request"), "{refused}");
    let conn = Arc::clone(cli.conn());
    cli.release(true).await;
    assert!(conn.is_closed(), "a CLI without a warm key ends with its turn");
}

#[test]
fn computer_use_folder_validation_stays_separate_from_runtime_startup() {
    let Some(node) = node() else { return };
    let setup = setup(node, &[]);
    let folder = setup.home.path().join("computer-workspace");
    std::fs::create_dir(&folder).unwrap();
    let request = CliRequest {
        computer_use: true,
        working_directory: Some(folder.to_string_lossy().into_owned()),
        ..CliRequest::default()
    };
    assert_eq!(setup.clis.folder(&request).unwrap(), request.working_directory);
    std::fs::remove_dir(&folder).unwrap();
    assert!(setup.clis.folder(&request).is_err());
}

#[tokio::test]
async fn the_clis_stored_token_is_used_only_when_nothing_better_signs_in() {
    let node = node!();
    let gh = "gh-cli";
    for (variables, used) in [
        (vec![("FAKE_COPILOT_AUTH", gh)], true),
        (vec![], true),
        // The CLI's own keyring, then an explicit token.
        (vec![("FAKE_COPILOT_AUTH", "user")], false),
        (vec![("FAKE_COPILOT_AUTH", gh), ("GH_TOKEN", "explicit")], false),
    ] {
        let setup = setup(node.clone(), &variables);
        setup.sign_in();
        let cli = setup.clis.acquire(&CliRequest::default()).await.unwrap();
        let token = env(&cli, "COPILOT_SDK_AUTH_TOKEN").await;
        assert_eq!(token, if used { json!(TOKEN) } else { Value::Null }, "{variables:?}");
        let flag = json!("--auth-token-env");
        assert_eq!(args(&cli).await.as_array().unwrap().contains(&flag), used, "{variables:?}");
        cli.release(false).await;
    }
}

#[tokio::test]
async fn a_sign_in_that_cannot_be_read_fails_the_start() {
    let node = node!();
    // The CLI does not say how it is signed in.
    let unknown = setup(node.clone(), &[("FAKE_COPILOT_AUTH", "fail")]);
    unknown.sign_in();
    let error = unknown.clis.acquire(&CliRequest::default()).await.err().unwrap().to_string();
    assert_eq!(error, "Copilot runtime authentication discovery failed.");
    // Its config is broken: no other account is tried.
    let broken = setup(node, &[]);
    broken.sign_in();
    std::fs::write(broken.home.path().join(".copilot/config.json"), "{ oops").unwrap();
    let error = broken.clis.acquire(&CliRequest::default()).await.err().unwrap().to_string();
    assert!(error.contains("contains invalid credentials"), "{error}");
}

#[tokio::test]
async fn a_chats_next_turn_uses_its_parked_cli() {
    let setup = setup(node!(), &[]);
    let first = setup.warm("chat").await;
    let pid = first.pid();
    first.release(true).await;
    let (second, other) = tokio::join!(setup.warm("chat"), setup.warm("other"));
    assert_eq!(second.pid(), pid);
    assert_ne!(other.pid(), pid);
    other.release(false).await;
    // A turn that failed takes its CLI along.
    second.release(false).await;
    let third = setup.warm("chat").await;
    assert_ne!(third.pid(), pid);

    // One that died while parked is replaced.
    let (pid, conn) = (third.pid(), Arc::clone(third.conn()));
    third.release(true).await;
    let _ = conn.call("exit", "{}").await;
    let fourth = setup.warm("chat").await;
    assert_ne!(fourth.pid(), pid);
    let conn = Arc::clone(fourth.conn());
    fourth.release(true).await;
    setup.clis.evict("chat").await;
    assert!(conn.is_closed());
}

#[tokio::test]
async fn turns_that_start_together_share_one_cli() {
    let setup = setup(node!(), &[]);
    let (a, b) = tokio::join!(setup.warm("chat"), setup.warm("chat"));
    assert_eq!(a.pid(), b.pid());
    let conn = Arc::clone(a.conn());
    a.release(true).await;
    assert!(!conn.is_closed());
    b.release(false).await;
    assert!(conn.is_closed());
}

#[tokio::test]
async fn a_parked_cli_stops_when_idle_unless_pinned() {
    let setup = setup(node!(), &[("COC_WARM_CLIENT_TTL_MS", "100")]);
    let idle = setup.warm("idle").await;
    let pinned = CliRequest { warm_key: Some("pin".into()), pin: true, ..CliRequest::default() };
    let pinned = setup.clis.acquire(&pinned).await.unwrap();
    let (idle_conn, pinned_conn) = (Arc::clone(idle.conn()), Arc::clone(pinned.conn()));
    idle.release(true).await;
    pinned.release(true).await;
    let closed = async {
        while !idle_conn.is_closed() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    timeout(Duration::from_secs(10), closed).await.expect("the idle CLI never stopped");
    assert!(!pinned_conn.is_closed());
    setup.clis.evict("pin").await;
}

#[tokio::test]
async fn no_cli_from_before_a_sign_in_takes_another_turn() {
    let setup = setup(node!(), &[]);
    let (parked, running) = (setup.warm("parked").await, setup.warm("running").await);
    let (parked_conn, running_conn) = (Arc::clone(parked.conn()), Arc::clone(running.conn()));
    parked.release(true).await;
    setup.clis.renew().await;
    assert!(parked_conn.is_closed());
    assert!(!running_conn.is_closed(), "its turn goes on");
    running.release(true).await;
    assert!(running_conn.is_closed());
    // One that started since is kept as ever.
    let new = setup.warm("running").await;
    let new_conn = Arc::clone(new.conn());
    new.release(true).await;
    assert!(!new_conn.is_closed());
    setup.clis.evict("running").await;
}

#[tokio::test]
async fn a_start_that_cannot_work_says_why_and_leaves_nothing() {
    let setup = setup(node!(), &[]);
    let request = |folder: &str| CliRequest {
        working_directory: Some(folder.into()),
        warm_key: Some("chat".into()),
        ..CliRequest::default()
    };
    let missing = setup.home.path().join("missing").to_string_lossy().into_owned();
    let error = setup.clis.acquire(&request(&missing)).await.err().unwrap().to_string();
    assert!(error.contains("does not exist or is not a directory"), "{error}");
    setup.warm("chat").await.release(false).await;

    let none = CopilotClis::new(
        CliSettings {
            start_dir: setup.home.path().to_owned(),
            program: None,
            home: setup.home.path().to_owned(),
            env: Env::new(),
        },
        None,
        Warmth::default(),
    );
    let error = none.acquire(&CliRequest::default()).await.err().unwrap().to_string();
    assert!(error.starts_with("Copilot CLI runtime not found"), "{error}");
}

#[test]
fn the_runtime_is_found_above_the_entry_also_beside_an_asar() {
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        _ => "linux",
    };
    let root = tempfile::tempdir().unwrap();
    let modules = root.path().join("app.asar.unpacked/node_modules/@github");
    let exe = std::env::consts::EXE_SUFFIX;
    let cli = modules.join(format!("copilot-{platform}-{arch}/copilot{exe}"));
    let sdk = modules.join(format!(
        "copilot-sdk-{platform}-{arch}/prebuilds/{platform}-{arch}/copilot-runtime{exe}"
    ));
    let start = root.path().join("app.asar/packages/coc/dist");
    assert_eq!(find_runtime(&start), None);
    // The SDK's runtime wins over the CLI's own program.
    for program in [cli, sdk] {
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, "").unwrap();
        assert_eq!(find_runtime(&start), Some(program));
    }
}

/// An installed `coc` is a link in a `bin` folder.
#[cfg(unix)]
#[test]
fn the_search_starts_in_the_real_folder_of_a_linked_entry() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::write(root.join("index.js"), "").unwrap();
    std::fs::create_dir(root.join("bin")).unwrap();
    std::os::unix::fs::symlink("../index.js", root.join("bin/coc")).unwrap();
    assert_eq!(CliSettings::for_process(&root.join("bin/coc")).unwrap().start_dir, root);
}

#[test]
fn the_sign_in_app_is_auth_sdks() {
    let auth = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sdks/auth-sdk/node/src/auth.ts");
    let auth = std::fs::read_to_string(auth).unwrap();
    assert!(auth.contains(&format!("DEFAULT_MICROSOFT_CLIENT_ID = '{MICROSOFT_CLIENT_ID}'")));
}

#[tokio::test]
async fn a_cli_with_another_account_is_not_used() {
    let data = tempfile::tempdir().unwrap();
    let chats = crate::chat_database::ChatDatabase::default();
    chats.open(&data.path().to_string_lossy()).unwrap();
    let accounts = ProviderAccounts::new(chats);
    accounts.choose(COPILOT, Some("me")).unwrap();
    let with = |env: &[(&str, &str)]| {
        let program = node().map(|node| setup_for(node, env, Some(accounts.clone())));
        program.map(|setup| setup.clis)
    };
    let Some(clis) = with(&[("FAKE_COPILOT_AUTH", "gh-cli")]) else { return };
    let error = clis.acquire(&CliRequest::default()).await.err().unwrap();
    let StartError::Account(found) = error else { panic!("{error}") };
    assert_eq!((found.used.as_deref(), found.wanted.as_deref()), (Some("someone"), Some("me")));
    assert_eq!(found.source, "gh-cli");

    // Nothing to choose: a token of the environment or of the chat's repository,
    // or a model provider without accounts.
    for given in ["GH_TOKEN", OTHER_PROVIDER_VAR] {
        with(&[(given, "x")]).unwrap().acquire(&CliRequest::default()).await.unwrap();
    }
    let env = Env::from([("GH_TOKEN".to_owned(), "x".to_owned())]);
    clis.acquire(&CliRequest { env, ..CliRequest::default() }).await.unwrap();
}

#[tokio::test]
async fn computer_use_shared_sign_in_does_not_skip_the_account_check() {
    let Some(node) = node() else { return };
    let data = tempfile::tempdir().unwrap();
    let chats = crate::chat_database::ChatDatabase::default();
    chats.open(&data.path().to_string_lossy()).unwrap();
    let accounts = ProviderAccounts::new(chats);
    accounts.choose(COPILOT, Some("me")).unwrap();
    for signed_in in [true, false] {
        let variables = if signed_in {
            vec![("FAKE_COPILOT_AUTH", "user"), ("FAKE_COPILOT_TOKEN", TOKEN)]
        } else {
            Vec::new()
        };
        let mut setup = setup_for(node.clone(), &variables, Some(accounts.clone()));
        setup.computer();
        let isolated = tempfile::tempdir().unwrap();
        let request = CliRequest {
            computer_use: true,
            env: Env::from([(
                "COPILOT_HOME".into(),
                isolated.path().to_string_lossy().into_owned(),
            )]),
            ..CliRequest::default()
        };
        assert_eq!(
            setup.clis.0.settings.shared_token(&request.env).await.unwrap().is_some(),
            signed_in
        );
        let error = setup.clis.acquire(&request).await.err().unwrap();
        let StartError::Account(found) = error else { panic!("{error}") };
        assert_eq!(found.used.as_deref(), signed_in.then_some("someone"));
        assert_eq!(found.wanted.as_deref(), Some("me"));
        assert!(request.env.keys().all(|key| !TOKEN_VARS.contains(&key.as_str())));
    }
}
