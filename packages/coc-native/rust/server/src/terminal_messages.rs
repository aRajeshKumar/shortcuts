//! What people wrote in the agents' own terminals, until the turns of their chats
//! take it: the agent has it already, so it is not sent again.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use coc_native_core::codex::client::Said;

/// How many messages may wait for their chats.
const MAX_WAITING: usize = 64;

/// The messages written in terminals that their chats have not had yet, each with
/// its thread: a terminal may go on to other threads, of other chats.
#[derive(Clone, Default)]
pub(crate) struct Messages(Arc<Mutex<Vec<Said>>>);

/// Whether `text`, as the chat gives it on, is the message `said`: open
/// questions may be put before it.
fn is_it(said: &Said, text: &str) -> bool {
    let text = text.trim();
    let before = text.strip_suffix(said.text.as_str());
    before.is_some_and(|before| before.is_empty() || before.ends_with("\n\n"))
}

impl Messages {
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

    pub fn put(&self, said: Said) {
        let mut waiting = self.waiting();
        if waiting.len() == MAX_WAITING {
            waiting.remove(0);
        }
        waiting.push(said);
    }
}
