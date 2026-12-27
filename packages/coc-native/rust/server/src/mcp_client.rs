//! The MCP connections of `run_tool_script`: one [`McpScope`]
//! (`coc_native_core::mcp_client`) per chat turn or script run, which
//! `agent_tools/scripts.rs` uses. An access token is read from the Copilot CLI's
//! cache when a server needs one.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use coc_native_core::mcp_client::{Endpoint, McpScope, Server};
use coc_native_core::ralph::json::Js;
use serde::Deserialize;

pub(crate) const CLOSED: &str = "MCP scope is closed";

#[derive(Deserialize)]
struct ServerConfig {
    name: String,
    tools: Option<Vec<String>>,
    #[serde(flatten)]
    endpoint: EndpointConfig,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum EndpointConfig {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: HashMap<String, String>,
        cwd: Option<String>,
    },
    Http {
        url: String,
        #[serde(default)]
        headers: HashMap<String, String>,
    },
    Sse {
        url: String,
        #[serde(default)]
        headers: HashMap<String, String>,
    },
}

impl From<ServerConfig> for Server {
    fn from(config: ServerConfig) -> Self {
        let endpoint = match config.endpoint {
            EndpointConfig::Stdio { command, args, env, cwd } => {
                Endpoint::Stdio { command, args, env: env.into_iter().collect(), cwd }
            }
            EndpointConfig::Http { url, headers } => {
                Endpoint::Http { url, headers: headers.into_iter().collect() }
            }
            EndpointConfig::Sse { url, headers } => {
                Endpoint::Sse { url, headers: headers.into_iter().collect() }
            }
        };
        Server { name: config.name, endpoint, tools: config.tools }
    }
}

/// The servers of a chat's MCP settings that are on. One that can't be read is
/// left out.
pub(crate) fn servers_of(settings: &Js) -> Vec<Server> {
    let servers = settings.js_entries().into_iter();
    let on = servers.filter(|(_, server)| server.prop("enabled") != Js::Bool(false));
    on.filter_map(|(name, server)| {
        let kind = match server.prop("type") {
            _ if server.get("command").is_some() => "stdio",
            kind if kind == Js::str("sse") => "sse",
            _ => "http",
        };
        let config = server.spread(vec![("name", Js::str(name)), ("type", Js::str(kind))]);
        let config = serde_json::from_str::<ServerConfig>(&config.stringify()?);
        config
            .map(Server::from)
            // The error could quote the settings, which may hold a token.
            .map_err(|_| {
                eprintln!("[coc-server] the settings of the MCP server {name} can't be read")
            })
            .ok()
    })
    .collect()
}

/// The open scopes, by Node's scope id.
#[derive(Clone, Default)]
pub struct McpClients(Arc<Mutex<HashMap<String, Arc<McpScope>>>>);

impl McpClients {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Arc<McpScope>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// An open scope.
    pub(crate) fn get(&self, id: &str) -> Option<Arc<McpScope>> {
        self.lock().get(id).cloned()
    }

    /// Keeps a scope of this process until [`Self::end`].
    pub fn hold(&self, id: &str, scope: McpScope) {
        self.lock().insert(id.to_owned(), Arc::new(scope));
    }

    /// Ends the servers of a scope, if it is open.
    pub(crate) async fn end(&self, id: &str) {
        let scope = self.lock().remove(id);
        if let Some(scope) = scope {
            scope.close().await;
        }
    }

    /// Ends every scope's servers.
    pub async fn stop(&self) {
        let scopes: Vec<_> = self.lock().drain().map(|(_, scope)| scope).collect();
        let closing: Vec<_> = scopes
            .into_iter()
            .map(|scope| tokio::spawn(async move { scope.close().await }))
            .collect();
        for closing in closing {
            let _ = closing.await;
        }
    }
}
