use super::*;

const NAMED: &str = r#""lastLoggedInUser":{"host":"https://github.com","login":"fixture"}"#;

fn token_of(config: impl AsRef<[u8]>) -> Result<Option<String>, InvalidConfig> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    std::fs::write(&path, config).unwrap();
    stored_token(&path)
}

fn with(fields: &str) -> Result<Option<String>, InvalidConfig> {
    token_of(format!("// managed\n{{{NAMED},{fields}}}"))
}

fn found(token: &str) -> Result<Option<String>, InvalidConfig> {
    Ok(Some(token.to_owned()))
}

#[test]
fn takes_the_first_token_set_for_the_selected_account() {
    let github = r#""https://github.com:fixture:github":{"token":"gho_1"}"#;
    let plain = r#""https://github.com:fixture":{"token":"ghu_2"}"#;
    let old = r#""copilotTokens":{"https://github.com:fixture":"github_pat_3"}"#;
    assert_eq!(with(&format!(r#""authTokens":{{{plain},{github}}},{old}"#)), found("gho_1"));
    assert_eq!(with(&format!(r#""authTokens":{{{plain}}},{old}"#)), found("ghu_2"));
    assert_eq!(with(old), found("github_pat_3"));
    let unset =
        r#""https://github.com:fixture:github":{"token":""},"https://github.com:fixture":null"#;
    assert_eq!(with(&format!(r#""authTokens":{{{unset}}},{old}"#)), found("github_pat_3"));
}

#[test]
fn never_takes_another_account() {
    let other = r#""authTokens":{"https://github.com:other":{"token":"gho_other"},"github.com:fixture":{"token":"gho_host"}}"#;
    assert_eq!(with(other), Ok(None));
    assert_eq!(token_of(format!("{{{other}}}")), Ok(None));
    assert_eq!(token_of(format!(r#"{{"lastLoggedInUser":null,{other}}}"#)), Ok(None));
}

/// A malformed entry fails even where a later one would do.
#[test]
fn malformed_credentials_are_errors() {
    let old = r#""copilotTokens":{"https://github.com:fixture":"gho_old"}"#;
    for tokens in [
        "null",
        "[]",
        r#""x""#,
        r#"{"https://github.com:fixture:github":false}"#,
        r#"{"https://github.com:fixture:github":{"token":"gho_1"},"https://github.com:fixture":5}"#,
        r#"{"https://github.com:fixture":{"token":5}}"#,
        r#"{"https://github.com:fixture":{"token":"ghp_unsupported"}}"#,
        r#"{"https://github.com:fixture":{"token":"gho_"}}"#,
        r#"{"https://github.com:fixture":{"token":"gho_a\n"}}"#,
        r#"{"https://github.com:fixture":{"token":"gho_é"}}"#,
    ] {
        assert_eq!(
            with(&format!(r#""authTokens":{tokens},{old}"#)),
            Err(InvalidConfig),
            "{tokens}"
        );
    }
    assert_eq!(with(r#""copilotTokens":null"#), Err(InvalidConfig));
    for config in [
        "",
        "{ not json",
        "[]",
        "null",
        r#"{"lastLoggedInUser":"fixture"}"#,
        r#"{"lastLoggedInUser":{"host":"","login":"fixture"}}"#,
        r#"{"lastLoggedInUser":{"host":"github.com"}}"#,
    ] {
        assert_eq!(token_of(config), Err(InvalidConfig), "{config}");
    }
}

#[test]
fn a_missing_config_is_no_token_and_an_unreadable_one_an_error() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(stored_token(&dir.path().join("config.json")), Ok(None));
    assert_eq!(stored_token(dir.path()), Err(InvalidConfig));
}

#[test]
fn reads_at_most_one_megabyte() {
    let fits = |extra: usize| {
        let config =
            format!(r#"{{{NAMED},"copilotTokens":{{"https://github.com:fixture":"gho_1"}}}}"#);
        let padding = MAX_CONFIG_BYTES as usize - config.len() + extra;
        token_of(format!("{config}{}", " ".repeat(padding)))
    };
    assert_eq!(fits(0), found("gho_1"));
    assert_eq!(fits(1), Err(InvalidConfig));
}

#[test]
fn forgets_one_account_and_keeps_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let host = "https://github.com";
    forget_account(&path, host, "fixture").unwrap();
    assert!(!path.exists());

    let text = r#"// User settings belong in settings.json.
// This file is managed automatically.
{
  "firstLaunchAt": "x",
  "authTokens": {
    "https://github.com:fixture:github": {
      "token": "gho_1"
    },
    "https://github.com:Fixture": {
      "token": "gho_1"
    },
    "https://github.com:other": {
      "token": "gho_2"
    },
    "https://ghe.example:fixture": {
      "token": "gho_3"
    }
  },
  "loggedInUsers": [
    {
      "host": "https://github.com",
      "login": "fixture"
    },
    {
      "host": "https://github.com",
      "login": "other"
    }
  ],
  "lastLoggedInUser": {
    "host": "https://github.com",
    "login": "fixture"
  },
  "copilotTokens": {
    "https://github.com:fixture": "gho_0"
  },
  "trusted_folders": [
    "/w"
  ]
}
"#;
    std::fs::write(&path, text).unwrap();
    forget_account(&path, host, "nobody").unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);

    forget_account(&path, host, "fixture").unwrap();
    let left = r#"// User settings belong in settings.json.
// This file is managed automatically.
{
  "firstLaunchAt": "x",
  "authTokens": {
    "https://github.com:other": {
      "token": "gho_2"
    },
    "https://ghe.example:fixture": {
      "token": "gho_3"
    }
  },
  "loggedInUsers": [
    {
      "host": "https://github.com",
      "login": "other"
    }
  ],
  "copilotTokens": {},
  "trusted_folders": [
    "/w"
  ]
}
"#;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), left);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    std::fs::write(&path, "{ half").unwrap();
    assert!(forget_account(&path, host, "other").is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ half");
}

#[test]
fn waits_for_a_config_that_is_being_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    std::fs::write(&path, "").unwrap();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(50));
            let whole = r#"{"copilotTokens":{"h:me":"gho_1"},"new":1}"#;
            let written = dir.path().join("written");
            std::fs::write(&written, whole).unwrap();
            std::fs::rename(&written, &path).unwrap();
        });
        forget_account(&path, "h", "me").unwrap();
    });
    let left = "{\n  \"copilotTokens\": {},\n  \"new\": 1\n}\n";
    assert_eq!(std::fs::read_to_string(&path).unwrap(), left);
}
