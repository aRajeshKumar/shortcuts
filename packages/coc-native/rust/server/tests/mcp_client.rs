//! The MCP scopes of `mcp_client.rs`, with a plain `node` process for the
//! server (skipped when `node` is missing). What a scope does with real
//! servers is checked by coc's `rust-front-mcp-client.conformance.test.ts`.

use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use coc_native_core::mcp_client::{Endpoint, McpScope, ScopeOptions, Server};
use coc_native_core::transcripts::json::Json;
use coc_server::mcp_client::McpClients;
use tokio_util::sync::CancellationToken;

const WAIT: Duration = Duration::from_secs(20);

/// Answers everything but `slow`, and notes when it is cancelled and when it
/// ends.
const SERVER: &str = r#"
const fs = require('fs');
const lines = require('readline').createInterface({ input: process.stdin });
lines.on('close', () => { fs.writeFileSync('ended', process.env.MCP_TEST); process.exit(); });
lines.on('line', line => {
    const { id, method, params } = JSON.parse(line);
    const say = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    if (method === 'initialize') say({ protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: { name: 's', version: '1' } });
    if (method === 'tools/list') say({ tools: ['fast', 'slow'].map(name => ({ name, inputSchema: { type: 'object' } })) });
    if (method === 'tools/call' && params.name === 'fast') say({ content: [{ type: 'text', text: JSON.stringify(params.arguments) }] });
    if (method === 'tools/call' && params.name === 'slow') fs.writeFileSync('called', '1');
    if (method === 'notifications/cancelled') fs.writeFileSync('cancelled', params.reason);
});
"#;

async fn written(file: std::path::PathBuf) -> String {
    let read = async {
        loop {
            match std::fs::read_to_string(&file) {
                Ok(text) if !text.is_empty() => return text,
                _ => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    };
    tokio::time::timeout(WAIT, read).await.unwrap_or_else(|_| panic!("no {}", file.display()))
}

#[tokio::test]
async fn calls_and_servers_end_with_what_asked_for_them() {
    if !Command::new("node").arg("--version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("skipped: node not found");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let open = |name: &str| {
        McpScope::new(ScopeOptions {
            servers: vec![Server {
                name: "s".into(),
                endpoint: Endpoint::Stdio {
                    command: "node".into(),
                    args: vec!["-e".into(), SERVER.into()],
                    env: vec![("MCP_TEST".into(), name.into())],
                    cwd: dir.path().to_str().map(str::to_owned),
                },
                tools: None,
            }],
            excluded: vec!["s/hidden".into()],
            connect_timeout: Duration::from_secs(15),
            token_cache: dir.path().join("none"),
            complete_results: false,
        })
    };
    let args = || Json::parse(r#"{"b":1,"a":2}"#);
    let going = CancellationToken::new();
    let scope = Arc::new(open("one"));
    let fast = scope.call_tool("s", "fast", args(), &going).await;
    assert_eq!(fast.unwrap(), r#"{"b":1,"a":2}"#);
    let missing = scope.call_tool("s", "no", args(), &going).await;
    assert_eq!(missing.unwrap_err(), "unknown-tool: s/no");
    let hidden = scope.call_tool("s", "hidden", args(), &going).await;
    assert_eq!(hidden.unwrap_err(), "tool-not-allowed: s/hidden");

    let stop = CancellationToken::new();
    let (slow, cancel) = (scope.clone(), stop.clone());
    let slow = tokio::spawn(async move { slow.call_tool("s", "slow", None, &cancel).await });
    written(dir.path().join("called")).await;
    stop.cancel();
    let reason = written(dir.path().join("cancelled")).await;
    assert_eq!(reason, "AbortError: This operation was aborted");
    slow.await.unwrap().unwrap_err();

    // Its end, and this process stopping, end the servers before they return.
    scope.close().await;
    assert_eq!(std::fs::read_to_string(dir.path().join("ended")).unwrap(), "one");
    let closed = scope.call_tool("s", "fast", args(), &going).await;
    assert_eq!(closed.unwrap_err(), "MCP scope is closed");
    let two = open("two");
    two.call_tool("s", "fast", args(), &going).await.unwrap();
    let clients = McpClients::default();
    clients.hold("two", two);
    clients.stop().await;
    assert_eq!(std::fs::read_to_string(dir.path().join("ended")).unwrap(), "two");
}
