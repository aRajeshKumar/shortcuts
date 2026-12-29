//! Signing in to an agent provider from CoC, and signing out of it. The person
//! approves it on the provider's own page.
//!
//! The provider's own tool signs in and keeps the sign-in where it always does.
//! Only the code, the address and the account's name come out of it.
//!
//! - Copilot: the runtime that its chats run on can't sign in, so that is its
//!   terminal app of the same version, in a terminal nobody sees.
//! - Codex: an app-server of its own. It stores the new account before it checks
//!   it, so one that failed may have changed the account too.
//! - Claude: Anthropic lets no other program sign people in, so that is Claude Code
//!   itself, in a terminal that the person sees and types the code into
//!   ([`crate::terminals`]). Until it is done the account of before stays.
//!
//! There is one sign-in per provider at a time, and it lives in this process.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use coc_api::v1::{AccountSignInState, ProviderAccount, ProviderSignIn};
use coc_native_core::codex::rpc as codex_rpc;
use coc_native_core::codex::rpc::SignInCode as Code;
use coc_native_core::pty::{PtyEvent, PtyProcess, PtySpawnOptions};
use regex::Regex;
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::agent_accounts::{self, CLAUDE_TOKEN_VARIABLES, CODEX_TOKEN_VARIABLE};
use crate::agent_catalog::{AgentCatalog, Launch};
use crate::claude_run::Runs;
use crate::codex_provider::CodexProvider;
use crate::copilot_cli;
use crate::copilot_provider::CopilotProvider;
use crate::prompt_completion::PromptCompletion;
use crate::provider_accounts::{name_of, ProviderAccounts, CLAUDE, CODEX, COPILOT};
use crate::services::pull_request_cache::now_ms;
use crate::terminals::sign_ins::Ended;
use crate::terminals::Terminals;

/// How long a code can be used: Codex's own limit, and GitHub's, which Copilot does
/// not say.
const CODE_LIFE: Duration = Duration::from_secs(15 * 60);
/// How long the tool gets for all of it.
const LIMIT: Duration = Duration::from_secs(17 * 60);
const CANCELLED: &str = "Sign-in was cancelled.";
const CLOSED: &str = "Claude's sign-in ended before it was done.";
const EXPIRED: &str = "The code expired. Start again.";
/// How long signing out may take, which also ends the sign-in at the provider.
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(30);
/// With one of these set, the provider uses it instead of a sign-in.
const COPILOT_TOKEN_VARIABLES: [&str; 4] =
    ["COPILOT_SDK_AUTH_TOKEN", "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/// What uses the sign-ins.
#[derive(Clone)]
struct Users {
    accounts: ProviderAccounts,
    copilot: Arc<CopilotProvider>,
    codex: Arc<CodexProvider>,
    claude: Runs,
}

impl Users {
    /// Let nothing that runs with the account of `provider` take another turn.
    async fn renew(&self, provider: &str, completion: Option<&PromptCompletion>) {
        match provider {
            CODEX => return self.codex.renew().await,
            CLAUDE => return self.claude.renew(),
            _ => {}
        }
        self.copilot.renew().await;
        if let Some(completion) = completion {
            completion.renew().await;
        }
    }
}

struct Entry {
    sign_in: ProviderSignIn,
    cancel: CancellationToken,
    ended: bool,
}

struct Inner {
    users: OnceLock<Users>,
    /// The ones that the person types into.
    terminals: Terminals,
    /// The last one of each provider.
    entries: Mutex<HashMap<String, Entry>>,
}

#[derive(Clone)]
pub struct ProviderSignIns(Arc<Inner>);

impl Default for ProviderSignIns {
    fn default() -> Self {
        let terminals = Terminals::of_sign_ins();
        Self(Arc::new(Inner { users: OnceLock::new(), terminals, entries: Mutex::default() }))
    }
}

impl ProviderSignIns {
    pub fn connect(
        &self,
        accounts: &ProviderAccounts,
        copilot: &Arc<CopilotProvider>,
        codex: &Arc<CodexProvider>,
        claude: &Runs,
    ) {
        let (copilot, codex) = (Arc::clone(copilot), Arc::clone(codex));
        let (accounts, claude) = (accounts.clone(), claude.clone());
        let _ = self.0.users.set(Users { accounts, copilot, codex, claude });
    }

    /// The terminals of the sign-ins that need one, by the sign-in's id.
    pub(crate) fn terminals(&self) -> &Terminals {
        &self.0.terminals
    }

    /// End the tools that still sign in.
    pub(crate) fn stop(&self) {
        self.0.terminals.stop();
    }

    fn users(&self) -> Result<Users, String> {
        self.0.users.get().cloned().ok_or_else(|| "CoC is still starting".to_owned())
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.0.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Start signing in to `provider` ([`COPILOT`], [`CODEX`] or [`CLAUDE`]), or answer the
    /// sign-in that runs. Chats use the account from then on, unless it is another
    /// one than `expected`: then they ask.
    pub(crate) fn start(
        &self,
        provider: &'static str,
        expected: String,
        launch: Launch,
        catalog: AgentCatalog,
        completion: Option<PromptCompletion>,
    ) -> Result<ProviderSignIn, String> {
        refuse_token(provider, &launch, "sign in")?;
        let users = self.users()?;
        let mut entries = self.entries();
        if let Some(running) = entries.get(provider).filter(|entry| !entry.ended) {
            return Ok(running.sign_in.clone());
        }
        let sign_in = ProviderSignIn {
            id: uuid::Uuid::new_v4().to_string(),
            provider: provider.to_owned(),
            state: AccountSignInState::Starting.into(),
            ..Default::default()
        };
        let cancel = CancellationToken::new();
        let entry = Entry { sign_in: sign_in.clone(), cancel: cancel.clone(), ended: false };
        entries.insert(provider.to_owned(), entry);
        drop(entries);
        let (sign_ins, id) = (self.clone(), sign_in.id.clone());
        tokio::spawn(async move {
            let signed_in = match provider {
                CODEX => sign_ins.codex(&launch, &cancel).await.map(|()| None),
                CLAUDE => {
                    let done = sign_ins.claude(&id, &expected, &launch, &cancel).await;
                    done.map(|()| None)
                }
                _ => sign_ins.copilot(&users, &launch, &cancel).await.map(Some),
            };
            if signed_in.is_ok() {
                sign_ins.checking(provider);
            }
            if signed_in.is_ok() || provider == CODEX {
                users.renew(provider, completion.as_ref()).await;
                catalog.forget_models(Some(provider));
            }
            let account = match signed_in {
                Ok(login) => {
                    let account = agent_accounts::read(provider, &launch).await;
                    check(provider, login.as_deref(), account.unwrap_or_default())
                }
                Err(error) => Err(error),
            };
            let chosen = account.as_ref().ok().map(|account| account.name.as_str());
            let chosen = chosen.filter(|name| {
                !name.is_empty() && (expected.is_empty() || expected.eq_ignore_ascii_case(name))
            });
            let account = match chosen {
                Some(name) => users.accounts.choose(provider, Some(name)).and(account),
                None => {
                    users.accounts.look_again();
                    account
                }
            };
            sign_ins.end(provider, account);
        });
        Ok(sign_in)
    }

    /// Answers who signed in.
    async fn copilot(
        &self,
        users: &Users,
        launch: &Launch,
        cancel: &CancellationToken,
    ) -> Result<String, String> {
        let work = async {
            let program = users.copilot.sign_in_program().await?;
            let login = login(&program, launch.env(), |code| self.waiting(COPILOT, code));
            timeout(LIMIT, login).await.map_err(|_| EXPIRED)?
        };
        tokio::select! {
            biased;
            () = cancel.cancelled() => Err(CANCELLED.to_owned()),
            login = work => login,
        }
    }

    async fn codex(&self, launch: &Launch, cancel: &CancellationToken) -> Result<(), String> {
        let (spawn, sign_ins, stop) = (launch.codex(), self.clone(), cancel.clone());
        // Waited for when it is cancelled too: the account may change until its end.
        let work = tokio::task::spawn_blocking(move || {
            let on_code = |code| sign_ins.waiting(CODEX, code);
            codex_rpc::sign_in(&spawn, LIMIT, on_code, || stop.is_cancelled())
        });
        let done = work.await.map_err(|error| error.to_string())?;
        done.map_err(|error| {
            if cancel.is_cancelled() {
                CANCELLED.to_owned()
            } else if error.contains("timed out") {
                EXPIRED.to_owned()
            } else {
                format!("Codex did not sign in: {error}")
            }
        })
    }

    /// Claude Code asks for the code in the terminal of the sign-in `id`.
    async fn claude(
        &self,
        id: &str,
        expected: &str,
        launch: &Launch,
        cancel: &CancellationToken,
    ) -> Result<(), String> {
        let mut args = launch.args.clone();
        args.extend(["auth", "login"].map(str::to_owned));
        if !expected.is_empty() {
            args.push(format!("--email={expected}"));
        }
        let started = self.0.terminals.sign_in(id, (launch.command.clone(), args), launch.env());
        let mut ended = started.map_err(|error| format!("Claude did not start: {error}"))?;
        self.waiting(CLAUDE, Code::default());
        let stopped = tokio::select! {
            biased;
            () = cancel.cancelled() => CANCELLED,
            () = tokio::time::sleep(LIMIT) => "The sign-in took too long. Start again.",
            ended = &mut ended => return claude_outcome(ended.ok()),
        };
        let (terminals, id) = (self.0.terminals.clone(), id.to_owned());
        let _ = tokio::task::spawn_blocking(move || terminals.end_sign_in(&id)).await;
        // The account may change until its end.
        let _ = ended.await;
        Err(stopped.to_owned())
    }

    /// Sign out of the account that `provider` signed in itself. Answers whose
    /// account it has after that, such as another one it knows or GitHub CLI's:
    /// chats ask before they use it.
    pub(crate) async fn sign_out(
        &self,
        provider: &'static str,
        launch: Launch,
        catalog: AgentCatalog,
        completion: Option<PromptCompletion>,
    ) -> Result<ProviderAccount, String> {
        refuse_token(provider, &launch, "sign out")?;
        let users = self.users()?;
        if self.entries().get(provider).is_some_and(|entry| !entry.ended) {
            let name = name_of(provider);
            return Err(format!("Someone is signing in to {name}. Cancel that first."));
        }
        // One that ends may write the account it had, so they end first.
        users.renew(provider, completion.as_ref()).await;
        if provider == CODEX {
            let spawn = launch.codex();
            let work = move || codex_rpc::sign_out(&spawn, SIGN_OUT_TIMEOUT);
            let done =
                tokio::task::spawn_blocking(work).await.map_err(|error| error.to_string())?;
            done.map_err(|error| format!("Codex did not sign out: {error}"))?;
        } else if provider == CLAUDE {
            claude_sign_out(&launch).await?;
        } else {
            copilot_cli::sign_out(&launch).await?;
        }
        users.accounts.choose(provider, None)?;
        // Those that started meanwhile.
        users.renew(provider, completion.as_ref()).await;
        catalog.forget_models(Some(provider));
        Ok(agent_accounts::read(provider, &launch).await.unwrap_or_default())
    }

    fn waiting(&self, provider: &str, code: Code) {
        if let Some(entry) = self.entries().get_mut(provider).filter(|entry| !entry.ended) {
            entry.sign_in.state = AccountSignInState::Waiting.into();
            entry.sign_in.user_code = code.code;
            entry.sign_in.verification_uri = code.address;
            let life = if provider == CLAUDE { LIMIT } else { CODE_LIFE };
            entry.sign_in.expires_at = now_ms() as i64 + life.as_millis() as i64;
        }
    }

    fn checking(&self, provider: &str) {
        if let Some(entry) = self.entries().get_mut(provider) {
            let ProviderSignIn { id, provider, .. } = std::mem::take(&mut entry.sign_in);
            let state = AccountSignInState::Checking.into();
            entry.sign_in = ProviderSignIn { id, provider, state, ..Default::default() };
        }
    }

    fn end(&self, provider: &str, result: Result<ProviderAccount, String>) {
        let mut entries = self.entries();
        let Some(entry) = entries.get_mut(provider) else { return };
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

fn refuse_token(provider: &str, launch: &Launch, to: &str) -> Result<(), String> {
    let env = launch.env();
    let set = |name: &&&str| env.iter().any(|(key, value)| key == **name && !value.is_empty());
    let variables: &[&str] = match provider {
        CODEX => &[CODEX_TOKEN_VARIABLE],
        CLAUDE => &CLAUDE_TOKEN_VARIABLES,
        _ => &COPILOT_TOKEN_VARIABLES,
    };
    match variables.iter().find(set) {
        Some(variable) => Err(format!(
            "{variable} in CoC's environment decides {}'s account. Remove it and restart CoC to {to}.",
            name_of(provider)
        )),
        None => Ok(()),
    }
}

/// The account that chats have now, which must be the one that signed in; `login`:
/// who that is, where the tool says it.
fn check(
    provider: &str,
    login: Option<&str>,
    account: ProviderAccount,
) -> Result<ProviderAccount, String> {
    let (name, who) = (name_of(provider), login.unwrap_or("The account"));
    if !account.error.is_empty() {
        return Err(format!("{who} signed in, but {name} can't use it: {}", account.error));
    }
    let same = login.is_none_or(|login| account.name.eq_ignore_ascii_case(login));
    if account.source != "sign-in" || !same {
        let used = if account.name.is_empty() { "no account" } else { &account.name };
        return Err(format!("{who} signed in, but {name} uses {used}."));
    }
    Ok(account)
}

/// How Claude Code's sign-in ended. Of what it wrote, only its reason goes on: the
/// rest holds the code that the person typed.
fn claude_outcome(ended: Option<Ended>) -> Result<(), String> {
    static WHY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"Couldn't log in: ([^\r\n]+)").expect("valid regex"));
    let Some(Ended { done, said }) = ended else { return Err(CLOSED.to_owned()) };
    if done {
        return Ok(());
    }
    let said = plain(&said);
    let why = WHY.captures_iter(&said).last();
    Err(why.map_or_else(
        || CLOSED.to_owned(),
        |why| format!("Claude did not sign in: {}", why[1].trim()),
    ))
}

async fn claude_sign_out(launch: &Launch) -> Result<(), String> {
    let mut command = agent_accounts::claude_command(launch, &["auth", "logout"]);
    let output = tokio::time::timeout(SIGN_OUT_TIMEOUT, command.output()).await;
    let output = output.map_err(|_| "Claude did not sign out in time.")?;
    let output = output.map_err(|error| format!("Claude did not start: {error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stdout);
    Err(format!("Claude did not sign out: {}", said.trim()))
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
    fn claude_s_reason_goes_on_without_the_code() {
        let ended = |done, said: &str| claude_outcome(Some(Ended { done, said: said.into() }));
        let typed = "Paste code here if prompted > secret#state\r\n";
        assert_eq!(ended(true, typed), Ok(()));
        assert_eq!(ended(false, typed), Err(CLOSED.to_owned()));
        assert_eq!(claude_outcome(None), Err(CLOSED.to_owned()));
        let failed = format!("{typed}\x1b[31mCouldn't log in: no network\r\n\x1b[0m");
        assert_eq!(ended(false, &failed), Err("Claude did not sign in: no network".to_owned()));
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
        assert_eq!(check(CODEX, None, signed_in.clone()), Ok(signed_in.clone()));
        assert_eq!(check(COPILOT, Some("some-one"), signed_in.clone()), Ok(signed_in));
        for (used, expected) in [
            (account("sign-in", "other", ""), "me signed in, but Copilot uses other."),
            (account("gh-cli", "me", ""), "me signed in, but Copilot uses me."),
            (account("", "", ""), "me signed in, but Copilot uses no account."),
            (account("", "", "no answer"), "me signed in, but Copilot can't use it: no answer"),
        ] {
            assert_eq!(check(COPILOT, Some("me"), used).unwrap_err(), expected);
        }
        assert_eq!(
            check(CODEX, None, account("", "", "offline")).unwrap_err(),
            "The account signed in, but Codex can't use it: offline"
        );
    }
}
