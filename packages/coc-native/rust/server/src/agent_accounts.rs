//! Which account Copilot, Codex and Claude chats use on this computer, as each
//! provider's own tool says it. Nothing is signed in, renewed or changed here,
//! and no token leaves this file.

use std::process::Stdio;
use std::time::Duration;

use coc_api::v1::ProviderAccount;
use coc_native_core::codex::rpc as codex_rpc;
use coc_native_core::ralph::json::Js;
use serde_json::Value;

use crate::agent_catalog::Launch;
use crate::copilot_cli::CopilotCli;

/// How long a tool may take to say it. Copilot's is started twice for this.
const TIMEOUT: Duration = Duration::from_secs(45);
/// Codex signs in with it before anything else.
pub(crate) const CODEX_TOKEN_VARIABLE: &str = "CODEX_ACCESS_TOKEN";
/// Claude Code uses these before its sign-in; the last one is an API key.
pub(crate) const CLAUDE_TOKEN_VARIABLES: [&str; 3] =
    ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];

/// The account of `provider`; `None` for one without accounts.
pub(crate) async fn read(provider: &str, launch: &Launch) -> Option<ProviderAccount> {
    let read = async {
        match provider {
            "copilot" => copilot(launch).await,
            "codex" => codex(launch).await,
            _ => claude(launch).await,
        }
    };
    if !["copilot", "codex", "claude"].contains(&provider) {
        return None;
    }
    let read = match &launch.error {
        Some(error) => Err(error.clone()),
        None => tokio::time::timeout(TIMEOUT, read)
            .await
            .unwrap_or_else(|_| Err("it did not say which account it uses in time".into())),
    };
    Some(read.unwrap_or_else(|error| {
        eprintln!("[coc-server] reading the account of {provider}: {error}");
        ProviderAccount { error, ..Default::default() }
    }))
}

fn account(source: &str, name: Js, variable: &str) -> ProviderAccount {
    let (source, variable) = (source.to_owned(), variable.to_owned());
    ProviderAccount { source, name: text(name), variable, ..Default::default() }
}

fn text(value: Js) -> String {
    match value {
        Js::Str(text) => text,
        _ => String::new(),
    }
}

/// `name`'s value in the tool's environment, unless it is empty.
fn variable(launch: &Launch, name: &str) -> Option<String> {
    launch.env().into_iter().find(|(key, value)| key == name && !value.is_empty()).map(|(_, v)| v)
}

/// Asks a CLI that is signed in the way a chat's is.
async fn copilot(launch: &Launch) -> Result<ProviderAccount, String> {
    let cli = CopilotCli::start(launch).await?;
    let auth = cli.call("account.getCurrentAuth", "{}").await;
    tokio::spawn(cli.stop());
    let given = variable(launch, "COPILOT_SDK_AUTH_TOKEN").is_some();
    Ok(copilot_account(&auth?.prop("authInfo"), given))
}

/// `auth`: the CLI's `authInfo`; `given`: whether CoC's environment holds the
/// token that was handed over.
pub(crate) fn copilot_account(auth: &Js, given: bool) -> ProviderAccount {
    let login = match auth.prop("login") {
        // A token that was handed over is named only here.
        Js::Undef | Js::Null => auth.prop("copilotUser").prop("login"),
        login => login,
    };
    match text(auth.prop("type")).as_str() {
        "" => ProviderAccount::default(),
        "user" => account("sign-in", login, ""),
        "gh-cli" => account("gh-cli", login, ""),
        "api-key" => account("api-key", login, ""),
        "env" => account("environment", login, &text(auth.prop("envVar"))),
        "token" if !given => {
            // The one that the CLI stored and CoC passed on.
            account("sign-in", login, "")
        }
        "token" => account("environment", login, "COPILOT_SDK_AUTH_TOKEN"),
        _ => account("environment", login, ""),
    }
}

async fn codex(launch: &Launch) -> Result<ProviderAccount, String> {
    let spawn = launch.codex();
    let read = move || codex_rpc::read_account(&spawn, codex_rpc::RATE_LIMITS_TIMEOUT);
    let read = tokio::task::spawn_blocking(read).await.map_err(|error| error.to_string())?;
    let answer = read?.and_then(|answer| Js::parse(&answer));
    let given = variable(launch, CODEX_TOKEN_VARIABLE).is_some();
    Ok(codex_account(&answer.ok_or("Codex did not say which account it uses")?, given))
}

/// `answer`: that of `account/read`; `given`: whether the environment holds a token.
pub(crate) fn codex_account(answer: &Js, given: bool) -> ProviderAccount {
    let signed_in = answer.prop("account");
    match text(signed_in.prop("type")).as_str() {
        "" if answer.prop("requiresOpenaiAuth") == Js::Bool(false) => {
            account("not-needed", Js::Undef, "")
        }
        "" => ProviderAccount::default(),
        _ if given => account("environment", signed_in.prop("email"), CODEX_TOKEN_VARIABLE),
        "chatgpt" => account("sign-in", signed_in.prop("email"), ""),
        "apiKey" => account("api-key", Js::Undef, ""),
        _ => account("cloud", Js::Undef, ""),
    }
}

/// Claude Code with `args`; only what it writes to stdout is kept.
pub(crate) fn claude_command(launch: &Launch, args: &[&str]) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(&launch.command);
    command
        .args(&launch.args)
        .args(args)
        .env_clear()
        .envs(launch.env())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

async fn claude(launch: &Launch) -> Result<ProviderAccount, String> {
    let output =
        claude_command(launch, &["auth", "status", "--json"]).output().await.map_err(|error| {
            coc_native_core::child_process::spawn_error_message(&launch.command, &error)
        })?;
    // Signed out is exit code 1, with the same answer.
    let answer = Js::parse(&String::from_utf8_lossy(&output.stdout));
    let answer = answer.ok_or("Claude Code did not say which account it uses")?;
    let token = CLAUDE_TOKEN_VARIABLES.into_iter().find(|name| variable(launch, name).is_some());
    let account = claude_account(&answer, token);
    // A proxy signs its requests in itself.
    let proxied = account.source.is_empty() && variable(launch, "ANTHROPIC_BASE_URL").is_some();
    Ok(if proxied { self::account("not-needed", Js::Undef, "") } else { account })
}

/// `token`: the variable that holds a token for it.
fn claude_account(answer: &Js, token: Option<&str>) -> ProviderAccount {
    if answer.prop("loggedIn") != Js::Bool(true) {
        return ProviderAccount::default();
    }
    if text(answer.prop("apiProvider")) != "firstParty" {
        return account("cloud", Js::Undef, "");
    }
    let email = answer.prop("email");
    match text(answer.prop("authMethod")).as_str() {
        "api_key" => account("api-key", email, &text(answer.prop("apiKeySource"))),
        "oauth_token" => account("environment", email, token.unwrap_or_default()),
        _ => account("sign-in", email, ""),
    }
}

/// `account`: what a CLI that runs says of its own account when it starts.
pub(crate) fn running_claude_account(account: &Value) -> ProviderAccount {
    let text = |key: &str| account[key].as_str().unwrap_or_default();
    let is = |source: &str, variable: &str| self::account(source, Js::str(text("email")), variable);
    match (text("apiProvider"), text("apiKeySource"), text("tokenSource")) {
        ("" | "firstParty", "", "none") => ProviderAccount::default(),
        ("" | "firstParty", "", "" | "claude.ai") => is("sign-in", ""),
        ("" | "firstParty", "", variable) => is("environment", variable),
        ("" | "firstParty", key, _) => is("api-key", key),
        _ => is("cloud", ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn is(source: &str, name: &str, variable: &str) -> ProviderAccount {
        account(source, Js::str(name), variable)
    }

    #[test]
    fn codex_says_who_is_signed_in() {
        for (answer, expected) in [
            (
                r#"{"account":{"type":"chatgpt","email":"a@b.c","planType":"plus"},"requiresOpenaiAuth":true}"#,
                is("sign-in", "a@b.c", ""),
            ),
            (
                r#"{"account":{"type":"chatgpt","email":null,"planType":"plus"},"requiresOpenaiAuth":true}"#,
                is("sign-in", "", ""),
            ),
            (r#"{"account":{"type":"apiKey"},"requiresOpenaiAuth":true}"#, is("api-key", "", "")),
            (r#"{"account":{"type":"gcp"},"requiresOpenaiAuth":false}"#, is("cloud", "", "")),
            (r#"{"account":null,"requiresOpenaiAuth":true}"#, ProviderAccount::default()),
            (r#"{"account":null,"requiresOpenaiAuth":false}"#, is("not-needed", "", "")),
        ] {
            assert_eq!(codex_account(&Js::parse(answer).unwrap(), false), expected, "{answer}");
        }
        let given = r#"{"account":{"type":"chatgpt","email":"a@b.c"},"requiresOpenaiAuth":true}"#;
        assert_eq!(
            codex_account(&Js::parse(given).unwrap(), true),
            is("environment", "a@b.c", "CODEX_ACCESS_TOKEN")
        );
    }

    #[test]
    fn claude_says_who_is_signed_in() {
        for (answer, token, expected) in [
            (r#"{"loggedIn":false,"authMethod":"none"}"#, None, ProviderAccount::default()),
            (
                r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"a@b.c"}"#,
                None,
                is("sign-in", "a@b.c", ""),
            ),
            (
                r#"{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty","apiKeySource":"ANTHROPIC_API_KEY"}"#,
                None,
                is("api-key", "", "ANTHROPIC_API_KEY"),
            ),
            (
                r#"{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}"#,
                Some("CLAUDE_CODE_OAUTH_TOKEN"),
                is("environment", "", "CLAUDE_CODE_OAUTH_TOKEN"),
            ),
            (r#"{"loggedIn":true,"apiProvider":"bedrock"}"#, None, is("cloud", "", "")),
        ] {
            assert_eq!(claude_account(&Js::parse(answer).unwrap(), token), expected, "{answer}");
        }
    }

    #[test]
    fn a_claude_that_runs_says_whose_it_is() {
        for (says, expected) in [
            (json!({"tokenSource":"none","apiProvider":"firstParty"}), ProviderAccount::default()),
            (
                json!({"email":"a@b.c","subscriptionType":"Claude Max","apiProvider":"firstParty"}),
                is("sign-in", "a@b.c", ""),
            ),
            (json!({"subscriptionType":"pro"}), is("sign-in", "", "")),
            (
                json!({"tokenSource":"CLAUDE_CODE_OAUTH_TOKEN","apiProvider":"firstParty"}),
                is("environment", "", "CLAUDE_CODE_OAUTH_TOKEN"),
            ),
            (
                json!({"tokenSource":"claude.ai","apiKeySource":"ANTHROPIC_API_KEY","apiProvider":"firstParty"}),
                is("api-key", "", "ANTHROPIC_API_KEY"),
            ),
            (json!({"apiProvider":"bedrock"}), is("cloud", "", "")),
        ] {
            assert_eq!(running_claude_account(&says), expected, "{says}");
        }
    }
}
