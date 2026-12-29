//! Codex's own terminal (`codex resume --remote`) on a chat's process
//! ([`CodexClient::shared`](coc_native_core::codex::client::CodexClient::shared)).

use coc_native_core::codex::client::Said;
use tokio::runtime::Handle;
use tokio::sync::mpsc;

use super::clients::{Lease, Thread};
use crate::chat_turns::{Heard, TerminalApp, Written};
use crate::terminal_messages::Messages;

/// The variable the terminal reads the process's token from.
const TOKEN_VAR: &str = "COC_CODEX_REMOTE_TOKEN";

/// The terminal for the thread that `lease` has loaded. What is written there waits
/// in `messages`.
pub(super) fn app(messages: &Messages, lease: Lease, heard: Heard) -> Result<TerminalApp, String> {
    let client = lease.client();
    let held = Held { lease: Some(lease), runtime: Handle::current() };
    let lease = held.lease.as_ref().expect("just put there");
    let starting = "Codex is still starting. Try again in a moment.";
    let Thread { id, spawn, options } = lease.thread().ok_or(starting)?;
    let (thread, at) = id.zip(client.shared_at()).ok_or(starting)?;
    let (told, mut heard_there) = mpsc::unbounded_channel::<Said>();
    let waiting = messages.clone();
    client.listen(Some(Box::new(move |said: Said| {
        waiting.put(said.clone());
        let _ = told.send(said);
    })));
    let messages = messages.clone();
    tokio::spawn(async move {
        while let Some(Said { id, thread, text, .. }) = heard_there.recv().await {
            let written = Written { name: id, session: thread.clone(), text: text.clone() };
            if !heard(written).await {
                messages.take(&thread, &text, None);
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
    Ok(TerminalApp {
        command: spawn.command,
        args,
        env,
        cwd,
        held: Box::new(held),
        end: None,
        keys: None,
    })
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
