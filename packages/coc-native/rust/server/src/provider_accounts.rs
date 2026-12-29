//! The account that chats use of each agent provider on this computer.
//!
//! It is the one that signed in here, or that was in use when a chat first
//! started. The provider's tool can go over to another one by itself (Copilot
//! takes GitHub CLI's when its own is gone), so a chat checks it before it
//! starts and stops for the person when it is another one or gone.
//!
//! Only names are kept, in `provider-accounts.json` of the data folder.

use std::collections::BTreeMap;
use std::fmt;
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use coc_api::v1::ProviderAccount;
use coc_native_core::settings_files::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::watch;

use crate::chat_database::ChatDatabase;
use crate::chat_turns::{Links, Prepared};
use crate::turn_guard::Decision;

pub const COPILOT: &str = "copilot";
pub const CODEX: &str = "codex";
pub const CLAUDE: &str = "claude";

const FILE: &str = "provider-accounts.json";

/// By provider; `None` after a sign-out, when no other account may be used
/// before the person says so.
type Chosen = BTreeMap<String, Option<String>>;

#[derive(Clone)]
pub struct ProviderAccounts(Arc<Inner>);

struct Inner {
    chats: ChatDatabase,
    file: Mutex<()>,
    changed: watch::Sender<()>,
}

/// Why a chat may not start: the account in use is not the chosen one.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Mismatch {
    pub provider: String,
    /// `None`: nobody is signed in.
    pub used: Option<String>,
    /// Where `used` comes from, as [`ProviderAccount::source`] says it.
    pub source: String,
    /// `None`: none is chosen, as the person signed out or never signed in.
    pub wanted: Option<String>,
}

/// What people call the provider `id`.
pub fn name_of(id: &str) -> &str {
    match id {
        COPILOT => "Copilot",
        CODEX => "Codex",
        CLAUDE => "Claude",
        _ => id,
    }
}

/// Why a chat has no process of its provider.
#[derive(Clone, Debug)]
pub enum StartError {
    /// The process has another account than the one that chats use.
    Account(Mismatch),
    /// The turn waited for its account and may not go on.
    Held(String),
    Failed(String),
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Account(mismatch) => {
                write!(
                    f,
                    "{mismatch} Sign in under AI providers, or send a message in a chat to choose."
                )
            }
            Self::Held(message) | Self::Failed(message) => f.write_str(message),
        }
    }
}

impl From<String> for StartError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl From<StartError> for String {
    fn from(error: StartError) -> Self {
        error.to_string()
    }
}

impl fmt::Display for Mismatch {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let name = name_of(&self.provider);
        match (&self.used, &self.wanted) {
            (Some(used), Some(wanted)) => {
                write!(f, "{name} now uses {used} on this computer, not {wanted}.")
            }
            (Some(used), None) => {
                write!(f, "{name} is signed out on this computer, but could use {used}.")
            }
            (None, Some(wanted)) => {
                write!(f, "{name} is signed out on this computer. Chats here use {wanted}.")
            }
            (None, None) => write!(f, "{name} is not signed in on this computer."),
        }
    }
}

impl ProviderAccounts {
    pub fn new(chats: ChatDatabase) -> Self {
        let changed = watch::Sender::new(());
        Self(Arc::new(Inner { chats, file: Mutex::new(()), changed }))
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        self.0.file.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn file(&self) -> Result<PathBuf, String> {
        let folder = self.0.chats.data_dir().ok_or("the chat database is not open")?;
        Ok(folder.join(FILE))
    }

    fn read(&self) -> Result<Chosen, String> {
        let file = self.file()?;
        let bad = |error: String| format!("{} can't be read: {error}", file.display());
        match std::fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str(&text).map_err(|error| bad(error.to_string())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Chosen::new()),
            Err(error) => Err(bad(error.to_string())),
        }
    }

    fn write(&self, mut all: Chosen, provider: &str, name: Option<&str>) -> Result<(), String> {
        all.insert(provider.to_owned(), name.map(str::to_owned));
        let text = serde_json::to_string_pretty(&all).map_err(|error| error.to_string())?;
        write_atomic(&self.file()?.to_string_lossy(), &text)
    }

    /// Chats use `name` from now on; `None`: none, until the person says so.
    pub fn choose(&self, provider: &str, name: Option<&str>) -> Result<(), String> {
        {
            let _one = self.lock();
            self.write(self.read()?, provider, name)?;
        }
        self.look_again();
        Ok(())
    }

    /// The account in use may have changed: chats that wait for one check it.
    pub fn look_again(&self) {
        self.0.changed.send_replace(());
    }

    /// Hears of every change from now on.
    pub fn changes(&self) -> watch::Receiver<()> {
        self.0.changed.subscribe()
    }

    /// Whether a chat may start with `account`, which its provider uses now. The
    /// first one becomes the chosen one.
    pub fn check(
        &self,
        provider: &str,
        account: &ProviderAccount,
    ) -> Result<Option<Mismatch>, String> {
        // Offline, a token does not say whose it is.
        let nameless = !account.source.is_empty() && account.name.is_empty();
        // The others are given to the tool, which then has no choice.
        if nameless || !["", "sign-in", "gh-cli"].contains(&account.source.as_str()) {
            return Ok(None);
        }
        let used = (!account.name.is_empty()).then(|| account.name.clone());
        let _one = self.lock();
        let all = self.read()?;
        let wanted = match (all.get(provider), &used) {
            (None, Some(name)) => {
                self.write(all, provider, Some(name))?;
                return Ok(None);
            }
            (wanted, _) => wanted.cloned().flatten(),
        };
        let same = |(used, wanted): (&String, &String)| used.eq_ignore_ascii_case(wanted);
        if used.as_ref().zip(wanted.as_ref()).is_some_and(same) {
            return Ok(None);
        }
        let (provider, source) = (provider.to_owned(), account.source.clone());
        Ok(Some(Mismatch { provider, used, source, wanted }))
    }

    /// What `start` gives `turn`, which keeps its message until its account is
    /// back, someone signed in, or the person picked another one on the card.
    pub async fn hold<T, F>(
        &self,
        turn: &Prepared,
        links: &Links,
        start: impl Fn() -> F,
    ) -> Result<T, StartError>
    where
        F: Future<Output = Result<T, StartError>>,
    {
        loop {
            // From before the look at the account, to miss no change after it.
            let changes = self.changes();
            let found = match start().await {
                Err(StartError::Account(found)) => found,
                started => return started,
            };
            self.settle(turn, found, changes, links).await.map_err(StartError::Held)?;
        }
    }

    /// Keep the message of `turn` until something changed after `changes` or the
    /// person said to go on; the error is why it may not.
    pub(crate) async fn settle(
        &self,
        turn: &Prepared,
        found: Mismatch,
        mut changes: watch::Receiver<()>,
        links: &Links,
    ) -> Result<(), String> {
        // A schedule's run would hold up its next ones.
        let scheduled = turn.ask.payload["context"]["scheduleId"].is_string();
        let Some(approver) = links.guard.approver.as_ref().filter(|_| !scheduled) else {
            return Err(StartError::Account(found).into());
        };
        let request = json!({
            "kind": "provider-account",
            "provider": found.provider,
            "name": name_of(&found.provider),
            "computer": coc_base::logging::hostname(),
            "used": found.used,
            "source": found.source,
            "wanted": found.wanted,
        });
        let said = tokio::select! {
            biased;
            () = links.cancel.cancelled() => return Err("Request aborted".into()),
            _ = changes.changed() => return Ok(()),
            said = approver.ask(&request) => said?,
        };
        match said {
            Decision::ApproveOnce => Ok(()),
            Decision::ApproveSession if found.used.is_some() => {
                self.choose(&found.provider, found.used.as_deref())
            }
            _ => Err(format!("{found} The message was not sent.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(source: &str, name: &str) -> ProviderAccount {
        ProviderAccount { source: source.into(), name: name.into(), ..Default::default() }
    }

    fn accounts() -> (ProviderAccounts, tempfile::TempDir) {
        let folder = tempfile::tempdir().unwrap();
        let chats = ChatDatabase::default();
        chats.open(&folder.path().to_string_lossy()).unwrap();
        (ProviderAccounts::new(chats), folder)
    }

    #[test]
    fn the_first_account_is_kept_until_another_is_chosen() {
        let (accounts, folder) = accounts();
        let check = |source: &str, name: &str| {
            let found = accounts.check("copilot", &account(source, name)).unwrap();
            found.map(|found| (found.used, found.wanted))
        };
        let name = |name: &str| Some(name.to_owned());
        assert_eq!(check("", ""), Some((None, None)), "nobody ever signed in");
        assert_eq!(check("gh-cli", "me"), None);
        assert_eq!(check("sign-in", "Me"), None, "the same one, wherever it comes from");
        assert_eq!(check("gh-cli", "work"), Some((name("work"), name("me"))));
        assert_eq!(check("", ""), Some((None, name("me"))));
        for given in ["environment", "api-key", "cloud"] {
            assert_eq!(check(given, "work"), None, "{given}");
        }
        assert_eq!(check("sign-in", ""), None, "it can't say whose it is");

        let changes = accounts.changes();
        accounts.choose("copilot", Some("work")).unwrap();
        assert!(changes.has_changed().unwrap());
        assert_eq!(check("gh-cli", "work"), None);
        accounts.choose("copilot", None).unwrap();
        assert_eq!(check("gh-cli", "work"), Some((name("work"), None)), "only an offer");
        let kept = std::fs::read_to_string(folder.path().join(FILE)).unwrap();
        assert_eq!(kept, "{\n  \"copilot\": null\n}");
    }

    #[test]
    fn a_file_that_can_t_be_read_stops_the_chat() {
        let (accounts, folder) = accounts();
        std::fs::write(folder.path().join(FILE), "{").unwrap();
        let error = accounts.check("copilot", &account("sign-in", "me")).unwrap_err();
        assert!(error.contains("provider-accounts.json can't be read"), "{error}");
    }
}
