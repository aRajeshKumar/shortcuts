//! Codex's own terminal (`codex resume --remote`) on a chat's process
//! ([`CodexClient::shared`](coc_native_core::codex::client::CodexClient::shared)).

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use coc_native_core::codex::client::Said;
use tokio::runtime::Handle;
use tokio::sync::mpsc;

use super::clients::{Lease, Thread};
use crate::chat_turns::{Heard, TerminalApp, Written};

/// The variable the terminal reads the process's token from.
const TOKEN_VAR: &str = "COC_CODEX_REMOTE_TOKEN";
/// How many messages may wait for their chats.
const MAX_WAITING: usize = 64;

/// The messages written in terminals that their chats have not had yet, each with
/// its thread: a terminal may go on to other threads, of other chats.
#[derive(Clone, Default)]
pub(super) struct Terminals(Arc<Mutex<Vec<Said>>>);

/// Whether `text`, as the chat gives it on, is the message `said`: open
/// questions may be put before it.
fn is_it(said: &Said, text: &str) -> bool {
    let text = text.trim();
    let before = text.strip_suffix(said.text.as_str());
    before.is_some_and(|before| before.is_empty() || before.ends_with("\n\n"))
}

impl Terminals {
    fn waiting(&self) -> MutexGuard<'_, Vec<Said>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn is_there(&self, thread: &str, text: &str) -> bool {
        self.waiting().iter().any(|said| said.thread == thread && is_it(said, text))
    }

    /// The message `text`, once: with `starts`, only one that started a turn of
    /// its own, or did not.
    pub fn take(&self, thread: &str, text: &str, starts: Option<bool>) -> Option<Said> {
        let mut waiting = self.waiting();
        let at = waiting.iter().position(|said| {
            let wanted = starts.is_none_or(|starts| said.starts.is_some() == starts);
            said.thread == thread && wanted && is_it(said, text)
        })?;
        Some(waiting.remove(at))
    }

    fn put(&self, said: Said) {
        let mut waiting = self.waiting();
        if waiting.len() == MAX_WAITING {
            waiting.remove(0);
        }
        waiting.push(said);
    }

    /// The terminal for the thread that `lease` has loaded.
    pub fn app(&self, lease: Lease, heard: Heard) -> Result<TerminalApp, String> {
        let client = lease.client();
        let held = Held { lease: Some(lease), runtime: Handle::current() };
        let lease = held.lease.as_ref().expect("just put there");
        let starting = "Codex is still starting. Try again in a moment.";
        let Thread { id, spawn, options } = lease.thread().ok_or(starting)?;
        let (thread, at) = id.zip(client.shared_at()).ok_or(starting)?;
        let (told, mut messages) = mpsc::unbounded_channel::<Said>();
        let terminals = self.clone();
        client.listen(Some(Box::new(move |said: Said| {
            terminals.put(said.clone());
            let _ = told.send(said);
        })));
        let terminals = self.clone();
        tokio::spawn(async move {
            while let Some(Said { id, thread, text, .. }) = messages.recv().await {
                let written = Written { name: id, session: thread.clone(), text: text.clone() };
                if !heard(written).await {
                    terminals.take(&thread, &text, None);
                }
            }
        });

        // The thread's model, approvals and sandbox are what the process says.
        let mut args = spawn.prefix_args;
        let own = ["resume", &thread, "--remote", &at.url, "--remote-auth-token-env", TOKEN_VAR];
        args.extend(own.map(str::to_owned));
        args.extend(["-c", "check_for_update_on_startup=false"].map(str::to_owned));
        let cwd = options.working_directory.unwrap_or_default();
        if !cwd.is_empty() {
            args.extend(["-C".to_owned(), cwd.clone()]);
        }
        let mut env = spawn.env.unwrap_or_default();
        env.push((TOKEN_VAR.to_owned(), at.token));
        Ok(TerminalApp { command: spawn.command, args, env, cwd, held: Box::new(held) })
    }
}

/// Keeps the process while the terminal runs.
struct Held {
    lease: Option<Lease>,
    runtime: Handle,
}

impl Drop for Held {
    fn drop(&mut self) {
        let Some(lease) = self.lease.take() else { return };
        lease.client().listen(None);
        self.runtime.spawn(lease.release(true));
    }
}
