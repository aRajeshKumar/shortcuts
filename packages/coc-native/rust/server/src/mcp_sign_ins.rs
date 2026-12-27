//! The sign-ins to MCP servers that somebody still has to finish, in memory.
//! ExtensionService's sign-in calls (`services/mcp_auth.rs`) work on them.
//! [`login`] starts one through Copilot's CLI, and [`teams`] one to the Microsoft
//! Teams server with CoC's own account. [`refresh`] keeps Copilot's sign-ins
//! alive.
//!
//! An entry has the page to open and the message to send again, never a token.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use auth::microsoft::Dependencies;
use coc_native_core::mcp_oauth::{
    now_ms, McpOauthManager, PendingMcpOAuth, PendingMcpOAuthStatus as Status,
    RegisterMcpOAuthInput,
};
use serde::Deserialize;

pub mod login;
pub(crate) mod refresh;
pub(crate) mod session;
pub mod teams;

#[derive(Clone)]
pub struct McpSignIns {
    entries: Arc<Mutex<McpOauthManager>>,
    teams: Arc<teams::Teams>,
}

impl Default for McpSignIns {
    fn default() -> Self {
        Self::new(None)
    }
}

/// Which sign-ins a list shows: those that match all that is given.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Filter {
    pub status: Option<Status>,
    pub process_id: Option<String>,
    pub workspace_id: Option<String>,
}

impl McpSignIns {
    /// `network` replaces Microsoft and the credential store in tests.
    pub fn new(network: Option<Arc<Dependencies>>) -> Self {
        Self {
            entries: Arc::new(Mutex::new(McpOauthManager::new(None, now_ms()))),
            teams: Arc::new(teams::Teams::new(network)),
        }
    }

    fn lock(&self) -> MutexGuard<'_, McpOauthManager> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn add(&self, sign_in: RegisterMcpOAuthInput) -> PendingMcpOAuth {
        self.lock().add_pending(sign_in, now_ms())
    }

    pub fn get(&self, id: &str) -> Option<PendingMcpOAuth> {
        self.lock().get_pending(id, now_ms())
    }

    pub fn list(&self, filter: &Filter) -> Vec<PendingMcpOAuth> {
        let (chat, repo) = (filter.process_id.as_deref(), filter.workspace_id.as_deref());
        self.lock().list_pending(filter.status, chat, repo, now_ms())
    }

    pub fn resolve(
        &self,
        id: &str,
        status: Status,
        error: Option<String>,
    ) -> Option<PendingMcpOAuth> {
        self.lock().resolve(id, status, error, now_ms())
    }

    pub fn remove(&self, id: &str) -> bool {
        self.lock().remove(id)
    }
}
