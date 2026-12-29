//! Signing in to an agent provider from CoC, with a code that the person enters
//! on another page, and signing out of it.
//!
//! The provider's own tool signs in, in a terminal nobody sees, and keeps the
//! sign-in where it always does. Only the code, the address and the account's
//! name come out of it. The runtime that Copilot chats run on can't sign in, so
//! that is Copilot's terminal app of the same version.
//!
//! There is one sign-in per provider at a time, and it lives in this process.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use coc_api::v1::{AccountSignInState, ProviderAccount, ProviderSignIn};
use coc_native_core::pty::{PtyEvent, PtyProcess, PtySpawnOptions};
use regex::Regex;
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::agent_accounts;
use crate::agent_catalog::{AgentCatalog, Launch};
use crate::copilot_cli;
use crate::copilot_provider::CopilotProvider;
use crate::prompt_completion::PromptCompletion;
use crate::services::pull_request_cache::now_ms;

pub const COPILOT: &str = "copilot";
/// How long GitHub's code can be used. Copilot does not say.
const CODE_LIFE: Duration = Duration::from_secs(15 * 60);
/// How long the tool gets for all of it.
const LIMIT: Duration = Duration::from_secs(17 * 60);
const EXPIRED: &str = "The code expired. Start again.";
/// With one of these set, Copilot uses it instead of a sign-in.
const TOKEN_VARIABLES: [&str; 4] =
    ["COPILOT_SDK_AUTH_TOKEN", "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

struct Entry {
    sign_in: ProviderSignIn,
    cancel: CancellationToken,
    ended: bool,
}

#[derive(Default)]
struct Inner {
    copilot: OnceLock<Arc<CopilotProvider>>,
    /// The last one of each provider.
    entries: Mutex<HashMap<String, Entry>>,
}

#[derive(Clone, Default)]
pub struct ProviderSignIns(Arc<Inner>);

impl ProviderSignIns {
    pub fn connect(&self, copilot: &Arc<CopilotProvider>) {
        let _ = self.0.copilot.set(Arc::clone(copilot));
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.0.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Start Copilot's sign-in, or answer the one that runs. Chats use the
    /// account from then on, unless it is another one than `expected`: then they
    /// ask.
    pub(crate) fn start_copilot(
        &self,
        expected: String,
        launch: Launch,
        catalog: AgentCatalog,
        completion: Option<PromptCompletion>,
    ) -> Result<ProviderSignIn, String> {
        refuse_token(&launch, "sign in")?;
        let copilot = self.0.copilot.get().cloned().ok_or("CoC is still starting")?;
        let mut entries = self.entries();
        if let Some(running) = entries.get(COPILOT).filter(|entry| !entry.ended) {
            return Ok(running.sign_in.clone());
        }
        let sign_in = ProviderSignIn {
            id: uuid::Uuid::new_v4().to_string(),
            provider: COPILOT.to_owned(),
            state: AccountSignInState::Starting.into(),
            ..Default::default()
        };
        let cancel = CancellationToken::new();
        let entry = Entry { sign_in: sign_in.clone(), cancel: cancel.clone(), ended: false };
        entries.insert(COPILOT.to_owned(), entry);
        drop(entries);
        let sign_ins = self.clone();
        tokio::spawn(async move {
            let work = async {
                let program = copilot.sign_in_program().await?;
                let login = login(&program, launch.env(), |code| sign_ins.waiting(code));
                let login = timeout(LIMIT, login).await.map_err(|_| EXPIRED)??;
                Ok::<_, String>(login)
            };
            let login = tokio::select! {
                biased;
                () = cancel.cancelled() => Err("Sign-in was cancelled.".to_owned()),
                login = work => login,
            };
            let result = match login {
                Ok(login) => {
                    sign_ins.checking();
                    copilot.renew().await;
                    catalog.forget_models(Some(COPILOT));
                    if let Some(completion) = completion {
                        completion.renew().await;
                    }
                    let account = agent_accounts::read(COPILOT, &launch).await;
                    let account = check(&login, account.unwrap_or_default());
                    let asked = expected.is_empty() || expected.eq_ignore_ascii_case(&login);
                    let chosen = (account.is_ok() && asked).then_some(login.as_str());
                    match (copilot.accounts(), chosen) {
                        (Some(accounts), Some(login)) => {
                            accounts.choose(COPILOT, Some(login)).and(account)
                        }
                        (Some(accounts), None) => {
                            accounts.look_again();
                            account
                        }
                        (None, _) => account,
                    }
                }
                Err(error) => Err(error),
            };
            sign_ins.end(result);
        });
        Ok(sign_in)
    }

    /// Sign out of the account that Copilot signed in itself. Answers whose
    /// account it has after that, another one it knows or GitHub CLI's: chats ask
    /// before they use it.
    pub(crate) async fn sign_out_copilot(
        &self,
        launch: Launch,
        catalog: AgentCatalog,
        completion: Option<PromptCompletion>,
    ) -> Result<ProviderAccount, String> {
        refuse_token(&launch, "sign out")?;
        let copilot = self.0.copilot.get().cloned().ok_or("CoC is still starting")?;
        if self.entries().get(COPILOT).is_some_and(|entry| !entry.ended) {
            return Err("Someone is signing in to Copilot. Cancel that first.".to_owned());
        }
        let renew = async || {
            copilot.renew().await;
            if let Some(completion) = &completion {
                completion.renew().await;
            }
        };
        // One that ends writes the account it had into the config, so they end first.
        renew().await;
        copilot_cli::sign_out(&launch).await?;
        if let Some(accounts) = copilot.accounts() {
            accounts.choose(COPILOT, None)?;
        }
        // Those that started meanwhile.
        renew().await;
        catalog.forget_models(Some(COPILOT));
        Ok(agent_accounts::read(COPILOT, &launch).await.unwrap_or_default())
    }

    fn waiting(&self, code: Code) {
        if let Some(entry) = self.entries().get_mut(COPILOT).filter(|entry| !entry.ended) {
            entry.sign_in.state = AccountSignInState::Waiting.into();
            entry.sign_in.user_code = code.code;
            entry.sign_in.verification_uri = code.address;
            entry.sign_in.expires_at = now_ms() as i64 + CODE_LIFE.as_millis() as i64;
        }
    }

    fn checking(&self) {
        if let Some(entry) = self.entries().get_mut(COPILOT) {
            let ProviderSignIn { id, provider, .. } = std::mem::take(&mut entry.sign_in);
            let state = AccountSignInState::Checking.into();
            entry.sign_in = ProviderSignIn { id, provider, state, ..Default::default() };
        }
    }

    fn end(&self, result: Result<ProviderAccount, String>) {
        let mut entries = self.entries();
        let Some(entry) = entries.get_mut(COPILOT) else { return };
        entry.ended = true;
        let (state, account, error) = match result {
            Ok(account) => (AccountSignInState::Done, Some(account), String::new()),
            Err(error) => (AccountSignInState::Failed, None, error),
        };
        let ProviderSignIn { id, provider, .. } = std::mem::take(&mut entry.sign_in);
        entry.sign_in = ProviderSignIn {
            id,
            provider,
            state: state.into(),
            account,
            error,
            ..Default::default()
        };
    }

    pub(crate) fn get(&self, id: &str) -> Option<ProviderSignIn> {
        let entries = self.entries();
        let mut all = entries.values().map(|entry| &entry.sign_in);
        all.find(|sign_in| sign_in.id == id).cloned()
    }

    /// Cancel a sign-in; false when there is none.
    pub(crate) fn cancel(&self, id: &str) -> bool {
        let entries = self.entries();
        let found = entries.values().find(|entry| entry.sign_in.id == id);
        found.map(|entry| entry.cancel.cancel()).is_some()
    }
}

fn refuse_token(launch: &Launch, to: &str) -> Result<(), String> {
    let env = launch.env();
    let set = |name: &&str| env.iter().any(|(key, value)| key == name && !value.is_empty());
    match TOKEN_VARIABLES.into_iter().find(set) {
        Some(name) => Err(format!("{name} in CoC's environment decides Copilot's account. Remove it and restart CoC to {to}.")),
        None => Ok(()),
    }
}

/// The account that chats have now, which must be the one that signed in.
fn check(login: &str, account: ProviderAccount) -> Result<ProviderAccount, String> {
    if !account.error.is_empty() {
        return Err(format!("{login} signed in, but Copilot can't use it: {}", account.error));
    }
    if account.source != "sign-in" || !account.name.eq_ignore_ascii_case(login) {
        let used = if account.name.is_empty() { "no account" } else { &account.name };
        return Err(format!("{login} signed in, but Copilot uses {used}."));
    }
    Ok(account)
}

struct Code {
    code: String,
    address: String,
}

/// Ends the tool when nobody waits for it any more.
struct Terminal(PtyProcess);

impl Drop for Terminal {
    fn drop(&mut self) {
        if let Err(error) = self.0.kill(None) {
            eprintln!("[coc-server] could not end Copilot's sign-in: {error}");
        }
    }
}

/// Run `copilot login` to its end; `on_code` hears what the person has to enter.
/// Answers who signed in.
async fn login(
    program: &Path,
    mut env: Vec<(String, String)>,
    on_code: impl Fn(Code),
) -> Result<String, String> {
    env.retain(|(name, _)| name != "TERM");
    env.push(("TERM".into(), "xterm-256color".into()));
    let options = PtySpawnOptions {
        file: program.to_string_lossy().into_owned(),
        args: vec!["login".into(), "--device-code".into()],
        cwd: None,
        env: Some(env),
        // Wide, so that no line is broken.
        cols: 500,
        rows: 50,
    };
    let (told, mut events) = mpsc::unbounded_channel();
    let spawned = PtyProcess::spawn(options, move |event| {
        let _ = told.send(event);
    });
    let terminal = Terminal(spawned.map_err(|error| format!("Copilot did not start: {error}"))?);
    let mut raw = String::new();
    let (mut waits, mut answered) = (false, false);
    while let Some(event) = events.recv().await {
        let PtyEvent::Data(data) = event else { break };
        raw.push_str(&data);
        let text = plain(&raw);
        if let Some(code) = code(&text).filter(|_| !waits) {
            waits = true;
            on_code(code);
        }
        // Without a keychain the sign-in is lost unless a file may hold it. The
        // page says so before the person approves.
        if !answered && text.contains("plaintext config file?") {
            answered = true;
            terminal.0.write(b"y\r").map_err(|error| error.to_string())?;
        }
    }
    outcome(&plain(&raw))
}

/// What the tool wrote, without what steers a terminal.
fn plain(raw: &str) -> String {
    static STEERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>78]")
            .expect("valid regex")
    });
    STEERS.replace_all(raw, " ").into_owned()
}

fn code(text: &str) -> Option<Code> {
    static CODE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"visit\s+(https://\S+)\s+and\s+enter\s+code\s+(\S+)\s").expect("valid regex")
    });
    let found = CODE.captures(text)?;
    Some(Code { address: found[1].to_owned(), code: found[2].to_owned() })
}

/// Who signed in, from all that the tool wrote.
fn outcome(text: &str) -> Result<String, String> {
    static DONE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"Signed in successfully as\s+(\S+?)\.(?:\s|$)").expect("valid regex")
    });
    if let Some(done) = DONE.captures(text) {
        return Ok(done[1].to_owned());
    }
    Err(if text.contains("access_denied") {
        "Sign-in was denied on GitHub.".to_owned()
    } else if text.contains("expired_token") {
        EXPIRED.to_owned()
    } else {
        let last = text.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or_default();
        format!("Copilot did not sign in: {last}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_copilot_writes() {
        let asked = "To authenticate, visit https://github.com/login/device and enter code ABCD-12";
        assert!(code(asked).is_none(), "half a code");
        let raw = format!("\x1b[?25l{asked}34\r\nWaiting…\r\n\x1b]52;c;QUJDRA==\x07\x1b[1G\x1b[0JSystem keychain unavailable. Store token in plaintext config file? (y/N) \x1b[74Gy\r\n");
        let text = plain(&raw);
        let found = code(&text).unwrap();
        assert_eq!(
            (found.code.as_str(), found.address.as_str()),
            ("ABCD-1234", "https://github.com/login/device")
        );
        assert!(text.contains("plaintext config file?") && !text.contains('\x1b'), "{text}");
        for (said, expected) in [
            ("Signed in successfully as some-one.\r\n", Ok("some-one".to_owned())),
            (
                "Login failed: Error: Unexpected error: access_denied\r\n",
                Err("Sign-in was denied on GitHub.".into()),
            ),
            ("Login failed: Error: Unexpected error: expired_token\r\n", Err(EXPIRED.into())),
            (
                "Login failed: no network\r\n\r\n",
                Err("Copilot did not sign in: Login failed: no network".into()),
            ),
        ] {
            assert_eq!(outcome(&format!("{text}{said}")), expected);
        }
    }

    #[test]
    fn chats_must_use_the_account_that_signed_in() {
        let account = |source: &str, name: &str, error: &str| ProviderAccount {
            source: source.into(),
            name: name.into(),
            error: error.into(),
            ..Default::default()
        };
        let signed_in = account("sign-in", "Some-One", "");
        assert_eq!(check("some-one", signed_in.clone()), Ok(signed_in));
        for (used, expected) in [
            (account("sign-in", "other", ""), "me signed in, but Copilot uses other."),
            (account("gh-cli", "me", ""), "me signed in, but Copilot uses me."),
            (account("", "", ""), "me signed in, but Copilot uses no account."),
            (account("", "", "no answer"), "me signed in, but Copilot can't use it: no answer"),
        ] {
            assert_eq!(check("me", used).unwrap_err(), expected);
        }
    }
}
