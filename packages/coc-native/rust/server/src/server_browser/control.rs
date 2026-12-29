//! Who has a chat's pages: its agent, or a person who took over. The agent's
//! commands wait while somebody has them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::watch;

pub struct Control {
    /// How many viewers have a chat's pages. A chat stays here until its agent
    /// has looked at a page again.
    chats: Mutex<HashMap<String, usize>>,
    returned: watch::Sender<()>,
}

/// A person has the chat's pages until this is dropped.
pub struct Hold {
    control: Arc<Control>,
    chat: String,
}

impl Drop for Hold {
    fn drop(&mut self) {
        if let Some(holders) = self.control.chats().get_mut(&self.chat) {
            *holders -= 1;
        }
        self.control.returned.send_replace(());
    }
}

impl Default for Control {
    fn default() -> Self {
        Self { chats: Mutex::default(), returned: watch::Sender::new(()) }
    }
}

impl Control {
    fn chats(&self) -> MutexGuard<'_, HashMap<String, usize>> {
        self.chats.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn take(self: &Arc<Self>, chat: &str) -> Hold {
        *self.chats().entry(chat.to_owned()).or_default() += 1;
        Hold { control: Arc::clone(self), chat: chat.to_owned() }
    }

    /// Waits until nobody has the pages. False when the agent must look at a
    /// page before it acts; `looks` says that it is about to.
    pub async fn turn(&self, chat: &str, looks: bool) -> bool {
        let mut returned = self.returned.subscribe();
        loop {
            {
                let mut chats = self.chats();
                match chats.get(chat) {
                    None => return true,
                    Some(0) => {
                        if looks {
                            chats.remove(chat);
                        }
                        return looks;
                    }
                    Some(_) => {}
                }
            }
            if returned.changed().await.is_err() {
                return true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn an_agent_waits_for_everybody_and_then_looks_first() {
        let control = Arc::new(Control::default());
        assert!(control.turn("a", false).await);
        let holds = [control.take("a"), control.take("a")];
        assert!(control.turn("b", false).await);
        let mut waiting = Box::pin(control.turn("a", false));
        let [first, second] = holds;
        drop(first);
        assert_eq!((&mut waiting).now_or_never(), None);
        drop(second);
        assert!(!waiting.await);
        assert!(!control.turn("a", false).await);
        assert!(control.turn("a", true).await);
        assert!(control.turn("a", false).await);
    }
}
