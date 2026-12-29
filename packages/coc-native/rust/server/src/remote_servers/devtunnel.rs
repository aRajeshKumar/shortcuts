//! `devtunnel connect <id>` children for the Dev Tunnel servers.
//! `remote_connectors::devtunnel` owns the states, the parsing and the texts;
//! this runs what it asks for, the retries after a failure too.

use std::io::Read;
use std::process::Stdio;
use std::sync::{mpsc, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use coc_api_core::tunnel_routing::{check_identity, forwarding_port, IdentityCheck, PortStep};
use coc_native_core::child_process::{
    command, exit_code_and_signal, spawn_error_code, spawn_error_message, Supervised,
};
use coc_native_core::devtunnel::cli::{cli_candidates, is_file};
use coc_native_core::ralph::json::Js;
use coc_native_core::remote_connectors::devtunnel::{
    DevTunnelConnectorCore, DevTunnelFailure, DevTunnelPortList, CANCELLED_ERROR,
};
use coc_native_core::remote_connectors::ConnectorEffect;

use super::{ended, filled, now, text, RemoteServers, Shell};

const DRAIN: Duration = Duration::from_millis(500);

#[derive(Default)]
pub(super) struct State {
    core: DevTunnelConnectorCore,
    shell: Shell,
}

fn failure(message: impl Into<String>) -> DevTunnelFailure {
    DevTunnelFailure { message: message.into(), ..Default::default() }
}

fn resolve_program(configured: &str, path: &str, home: &str, windows: bool) -> String {
    if configured != "devtunnel" {
        return configured.to_owned();
    }
    cli_candidates(path, home, windows)
        .into_iter()
        .find(|candidate| is_file(candidate))
        .unwrap_or_else(|| configured.to_owned())
}

impl RemoteServers {
    fn tunnel_program(&self) -> String {
        let Some(home) = std::env::home_dir() else {
            return self.inner.options.devtunnel.clone();
        };
        resolve_program(
            &self.inner.options.devtunnel,
            &std::env::var("PATH").unwrap_or_default(),
            &home.to_string_lossy(),
            cfg!(windows),
        )
    }

    fn tunnels(&self) -> MutexGuard<'_, State> {
        self.inner.tunnels.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn tunnel_state(&self, tunnel: &str) -> Js {
        let Some(state) = self.tunnels().core.peek_state(tunnel) else { return Js::Undef };
        Js::obj(vec![
            ("status", Js::str(&state.status)),
            ("port", Js::opt_num(state.port)),
            ("effectiveUrl", Js::opt_str(state.effective_url.as_deref())),
            ("publicUrl", Js::opt_str(state.public_url.as_deref())),
            ("lastChecked", Js::opt_num(state.last_checked)),
            ("lastError", Js::opt_str(state.last_error.as_deref())),
        ])
    }

    /// Starts the tunnel, or joins the attempt in progress.
    pub(super) async fn connect_tunnel(&self, tunnel: &str) {
        let wait = {
            let mut tunnels = self.tunnels();
            self.connect_tunnel_now(&mut tunnels, tunnel);
            tunnels.shell.running(tunnel)
        };
        ended(wait).await;
    }

    fn connect_tunnel_now(&self, tunnels: &mut State, tunnel: &str) {
        let running = tunnels.shell.running(tunnel).is_some();
        // Refused only once this process is stopping.
        let Ok(step) = tunnels.core.connect(tunnel, running) else { return };
        if step.action != "start" {
            return;
        }
        tunnels.core.begin_attempt(tunnel, now());
        let (servers, id, generation) = (self.clone(), tunnel.to_owned(), step.generation);
        let next = tunnels.shell.last_attempt + 1;
        tunnels.shell.start(tunnel, async move {
            servers.attempt_tunnel(&id, generation).await;
            servers.tunnels().shell.ended(&id, next);
            servers.moved();
        });
        self.moved();
    }

    /// Connects again now; shares an attempt already in progress.
    pub(super) async fn reconnect_tunnel(&self, tunnel: &str) {
        let running = self.tunnels().shell.running(tunnel);
        if running.is_some() {
            return ended(running).await;
        }
        self.disconnect_tunnel(tunnel);
        self.connect_tunnel(tunnel).await;
    }

    pub(super) fn disconnect_tunnel(&self, tunnel: &str) {
        let mut tunnels = self.tunnels();
        let Ok(outcome) = tunnels.core.disconnect(tunnel, now()) else { return };
        tunnels.shell.pending.remove(tunnel);
        self.apply_tunnel(&mut tunnels, outcome.effects);
    }

    /// Ends every timer; answers the children, for `stop` to end.
    pub(super) fn stop_tunnels(&self) -> Vec<Supervised> {
        let mut tunnels = self.tunnels();
        tunnels.core.dispose(now());
        tunnels.shell.timers.drain().for_each(|(_, timer)| timer.abort());
        tunnels.shell.children.drain().map(|(_, child)| child).collect()
    }

    async fn attempt_tunnel(&self, tunnel: &str, generation: u32) {
        let reached = self.reach_tunnel(tunnel, generation).await;
        let mut tunnels = self.tunnels();
        let outcome = match reached {
            Ok((port, url)) => tunnels.core.attempt_succeeded(tunnel, generation, port, url, now()),
            Err(failure) => tunnels.core.attempt_failed(tunnel, generation, failure, now()),
        };
        // Otherwise something replaced the attempt and owns the state.
        if outcome.current {
            self.apply_tunnel(&mut tunnels, outcome.effects);
        }
    }

    /// The local port of a tunnel that answers, and its public URL.
    async fn reach_tunnel(
        &self,
        tunnel: &str,
        generation: u32,
    ) -> Result<(f64, Option<String>), DevTunnelFailure> {
        let (stdout, stderr) = self.list_ports(tunnel).await?;
        let (public_url, token) = {
            let mut tunnels = self.tunnels();
            let list = tunnels.core.port_list(tunnel, generation, &stdout, &stderr);
            if !list.current {
                return Err(failure(CANCELLED_ERROR));
            }
            if let Some(error) = list.error {
                let port_list_error = Some(error.clone());
                return Err(DevTunnelFailure { port_list_error, ..failure(error) });
            }
            let port = list.port.unwrap_or_default();
            self.spawn_tunnel(&mut tunnels, tunnel, &list, port);
            (list.public_url, tunnels.core.child(tunnel))
        };
        let local = self.reach_forwarded_tunnel(tunnel, generation, token).await?;
        Ok((local, public_url))
    }

    async fn reach_forwarded_tunnel(
        &self,
        tunnel: &str,
        generation: u32,
        token: Option<u32>,
    ) -> Result<f64, DevTunnelFailure> {
        let options = &self.inner.options;
        let deadline = Instant::now() + options.forward_ready;
        let local = loop {
            let (current, reported) = {
                let tunnels = self.tunnels();
                let current = tunnels.core.is_current(tunnel, generation)
                    && token.is_some()
                    && tunnels.core.child(tunnel) == token;
                let reported = tunnels.core.forward(tunnel, token).port.map(|port| port as u16);
                (current, reported)
            };
            match forwarding_port(current, reported, Instant::now() >= deadline) {
                PortStep::Use(port) => break port,
                PortStep::Refuse if !current => return Err(failure(CANCELLED_ERROR)),
                PortStep::Refuse => {
                    return Err(failure("Dev Tunnel did not report its local forwarding port"));
                }
                PortStep::Wait => {}
            }
            tokio::time::sleep(options.poll).await;
        };
        let url = format!("http://127.0.0.1:{local}");
        let accept = |healthy| healthy || !self.tunnels().core.is_current(tunnel, generation);
        self.wait_healthy(&url, "DevTunnel", options.tunnel_ready, accept)
            .await
            .map_err(failure)?;
        let identity = self.identity_at(&url).await.map_err(|error| failure(error.message))?;
        self.verify_tunnel_identity(tunnel, Some(&identity)).map_err(failure)?;
        let tunnels = self.tunnels();
        if !tunnels.core.is_current(tunnel, generation) || tunnels.core.child(tunnel) != token {
            return Err(failure(CANCELLED_ERROR));
        }
        Ok(f64::from(local))
    }

    pub(super) fn verify_tunnel_identity(
        &self,
        tunnel: &str,
        identity: Option<&str>,
    ) -> Result<(), String> {
        let records = self.records();
        let matching = records.iter().filter(|server| {
            text(server, "kind") == "devtunnel" && text(server, "tunnelId") == tunnel
        });
        let mut known = false;
        let mut matches = true;
        for server in matching {
            if let Some(saved) = filled(server, "knownIdentity") {
                known = true;
                matches &= identity == Some(saved.as_str());
            }
        }
        match check_identity(identity.is_some(), known, matches) {
            IdentityCheck::Accept => Ok(()),
            IdentityCheck::Missing => Err("Remote CoC did not report its server identity".into()),
            IdentityCheck::Changed => Err(
                "Dev Tunnel server identity does not match the saved destination. Check the tunnel configuration."
                    .into(),
            ),
        }
    }

    pub(super) fn reject_tunnel(&self, tunnel: &str, url: &Js, message: &str) {
        let mut tunnels = self.tunnels();
        let Some(state) = tunnels.core.peek_state(tunnel) else { return };
        if state.status != "online" || Js::opt_str(state.effective_url.as_deref()) != *url {
            return;
        }
        let Ok(step) = tunnels.core.connect(tunnel, false) else { return };
        let failed = tunnels.core.attempt_failed(tunnel, step.generation, failure(message), now());
        self.apply_tunnel(&mut tunnels, failed.effects);
    }

    /// What `devtunnel port list` prints.
    async fn list_ports(&self, tunnel: &str) -> Result<(String, String), DevTunnelFailure> {
        let program = self.tunnel_program();
        let args = ["port", "list", tunnel].map(str::to_owned).to_vec();
        let shown = format!("devtunnel {}", args.join(" "));
        let run = move || command(&program, &args, Stdio::null()).output();
        let done = tokio::task::spawn_blocking(run).await;
        let ran = done.map_err(|error| failure(error.to_string()))?;
        let ran = ran.map_err(|error| DevTunnelFailure {
            code: spawn_error_code(&error),
            ..failure(spawn_error_message("devtunnel", &error))
        })?;
        let stdout = String::from_utf8_lossy(&ran.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&ran.stderr).into_owned();
        if !ran.status.success() {
            let message = format!("Command failed: {shown}\n{stderr}");
            return Err(DevTunnelFailure { stdout, stderr, ..failure(message) });
        }
        Ok((stdout, stderr))
    }

    /// Starts `devtunnel connect` when the list asks for it.
    fn spawn_tunnel(&self, tunnels: &mut State, tunnel: &str, list: &DevTunnelPortList, port: f64) {
        let Some(token) = list.child else { return };
        let program = self.tunnel_program();
        let mut child = match command(&program, &list.args, Stdio::null()).spawn() {
            Ok(child) => child,
            Err(error) => {
                let message = spawn_error_message(&list.command, &error);
                let effects = tunnels.core.child_error(tunnel, token, message, now());
                self.apply_tunnel(tunnels, effects);
                return;
            }
        };
        let (read, reads) = mpsc::channel();
        let pipes = [
            child.stdout.take().map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
            child.stderr.take().map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
        ];
        for mut pipe in pipes.into_iter().flatten() {
            let (servers, tunnel, read) = (self.clone(), tunnel.to_owned(), read.clone());
            std::thread::spawn(move || {
                let mut chunk = [0; 4096];
                while let Ok(size @ 1..) = pipe.read(&mut chunk) {
                    let said = String::from_utf8_lossy(&chunk[..size]);
                    servers.tunnels().core.child_output(&tunnel, token, &said, port);
                }
                let _ = read.send(());
            });
        }
        let runtime = tokio::runtime::Handle::current();
        let (servers, tunnel) = (self.clone(), tunnel.to_owned());
        let exited = move |status| {
            let (code, signal) = exit_code_and_signal(status);
            // Timers need the runtime.
            runtime.spawn(async move {
                let mut tunnels = servers.tunnels();
                tunnels.shell.children.remove(&token);
                let code = code.map(f64::from);
                let effects = tunnels.core.child_exit(&tunnel, token, code, signal, now());
                servers.apply_tunnel(&mut tunnels, effects);
                drop(tunnels);
                servers.moved();
            });
        };
        match Supervised::watch(child, "coc-devtunnel", reads, 2, DRAIN, exited) {
            Ok(child) => {
                tunnels.shell.children.insert(token, child);
            }
            Err(error) => eprintln!("[coc-server] cannot watch devtunnel: {error}"),
        }
    }

    fn apply_tunnel(&self, tunnels: &mut State, effects: Vec<ConnectorEffect>) {
        for ConnectorEffect { kind, token, generation, delay_ms, id, message, .. } in effects {
            match kind.as_str() {
                "setTimer" => {
                    let (token, generation) = (token.unwrap_or(0), generation.unwrap_or(0));
                    let delay = Duration::from_millis(delay_ms.unwrap_or(0.0) as u64);
                    let (servers, tunnel) = (self.clone(), id.unwrap_or_default());
                    let timer = tokio::spawn(async move {
                        tokio::time::sleep(delay).await;
                        let due = {
                            let mut tunnels = servers.tunnels();
                            tunnels.shell.timers.remove(&token);
                            let running = tunnels.shell.running(&tunnel).is_some();
                            tunnels.core.timer_due(&tunnel, token, generation, running)
                        };
                        match due.as_str() {
                            "renew" => servers.reconnect_tunnel(&tunnel).await,
                            "retry" => servers.connect_tunnel(&tunnel).await,
                            _ => {}
                        }
                    });
                    tunnels.shell.timers.insert(token, timer.abort_handle());
                }
                "clearTimer" => tunnels.shell.clear_timer(token),
                "kill" => tunnels.shell.kill(token),
                "log" => eprintln!("[coc-server] {}", message.unwrap_or_default()),
                other => unreachable!("a Dev Tunnel connector effect {other}"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_database::ChatDatabase;
    use crate::remote_servers::Options;
    use axum::{routing::get, routing::post, Json, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    struct MockCoc {
        port: u16,
        identity: Arc<Mutex<Option<&'static str>>>,
        requests: Arc<AtomicUsize>,
        task: tokio::task::JoinHandle<()>,
    }

    impl MockCoc {
        async fn start(identity: Option<&'static str>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let identity = Arc::new(Mutex::new(identity));
            let requests = Arc::new(AtomicUsize::new(0));
            let (seen, counted) = (identity.clone(), requests.clone());
            let app = Router::new().route("/api/health", get(|| async { "ok" })).route(
                "/rpc/coc.v1.ServerService/GetServer",
                post(move || {
                    let (seen, counted) = (seen.clone(), counted.clone());
                    async move {
                        counted.fetch_add(1, Ordering::SeqCst);
                        Json(serde_json::json!({ "server": { "identity": *seen.lock().unwrap() } }))
                    }
                }),
            );
            let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            Self { port, identity, requests, task }
        }
    }

    impl Drop for MockCoc {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    fn setup() -> RemoteServers {
        let options = Options {
            forward_ready: Duration::from_millis(100),
            poll: Duration::from_millis(1),
            ..Options::default()
        };
        RemoteServers::new(ChatDatabase::default(), options)
    }

    fn begin(
        servers: &RemoteServers,
        tunnel: &str,
        host: u16,
        identity: Option<&str>,
    ) -> (u32, u32) {
        servers.records().push(Js::obj(vec![
            ("id", Js::str(tunnel)),
            ("kind", Js::str("devtunnel")),
            ("tunnelId", Js::str(tunnel)),
            ("knownIdentity", Js::opt_str(identity)),
        ]));
        let mut tunnels = servers.tunnels();
        let generation = tunnels.core.connect(tunnel, false).unwrap().generation;
        tunnels.core.begin_attempt(tunnel, now());
        let child = tunnels
            .core
            .port_list(tunnel, generation, &format!("{host} http coc"), "")
            .child
            .unwrap();
        (generation, child)
    }

    fn forward(servers: &RemoteServers, tunnel: &str, child: u32, host: u16, local: u16) {
        let output = format!("Forwarding from 127.0.0.1:{local} to host port {host}\n");
        servers.tunnels().core.child_output(tunnel, child, &output, f64::from(host));
    }

    #[tokio::test]
    async fn a_missing_forward_never_uses_another_tunnels_healthy_host_port() {
        let remote = MockCoc::start(Some("server-alpha")).await;
        let servers = setup();
        let (generation, child) =
            begin(&servers, "tunnel-alpha", remote.port, Some("server-alpha"));
        forward(&servers, "tunnel-alpha", child, remote.port, remote.port);
        assert_eq!(
            servers.reach_forwarded_tunnel("tunnel-alpha", generation, Some(child)).await.unwrap(),
            f64::from(remote.port)
        );
        let requests = remote.requests.load(Ordering::SeqCst);
        let (generation, child) = begin(&servers, "tunnel-beta", remote.port, None);
        let error = servers
            .reach_forwarded_tunnel("tunnel-beta", generation, Some(child))
            .await
            .unwrap_err();
        assert_eq!(error.message, "Dev Tunnel did not report its local forwarding port");
        assert_eq!(remote.requests.load(Ordering::SeqCst), requests);
        let other = MockCoc::start(Some("server-beta")).await;
        forward(&servers, "tunnel-beta", child, remote.port, other.port);
        assert_eq!(
            servers.reach_forwarded_tunnel("tunnel-beta", generation, Some(child)).await.unwrap(),
            f64::from(other.port)
        );
        assert_eq!(other.requests.load(Ordering::SeqCst), 1);
        assert_eq!(remote.requests.load(Ordering::SeqCst), requests);
    }

    #[tokio::test]
    async fn delayed_forwarding_output_selects_the_local_port_and_checks_its_identity() {
        let remote = MockCoc::start(Some("server-alpha")).await;
        for known in [None, Some("server-alpha")] {
            let servers = setup();
            let (generation, child) = begin(&servers, "tunnel-alpha", 1, known);
            let output = async {
                tokio::task::yield_now().await;
                forward(&servers, "tunnel-alpha", child, 1, remote.port);
            };
            let (reached, ()) = tokio::join!(
                servers.reach_forwarded_tunnel("tunnel-alpha", generation, Some(child)),
                output
            );
            assert_eq!(reached.unwrap(), f64::from(remote.port));
        }
        assert_eq!(remote.requests.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_healthy_forward_requires_an_identity_and_rejects_a_different_destination() {
        for (identity, known, error) in [
            (None, None, "identity"),
            (Some("server-beta"), Some("server-alpha"), "does not match"),
        ] {
            let remote = MockCoc::start(identity).await;
            let servers = setup();
            let (generation, child) = begin(&servers, "tunnel-alpha", 1, known);
            forward(&servers, "tunnel-alpha", child, 1, remote.port);
            let refused = servers
                .reach_forwarded_tunnel("tunnel-alpha", generation, Some(child))
                .await
                .unwrap_err();
            assert!(refused.message.contains(error), "{}", refused.message);
            assert_ne!(servers.tunnel_state("tunnel-alpha").prop("status"), Js::str("online"));
        }
    }

    #[tokio::test]
    async fn a_health_probe_cannot_replace_the_saved_tunnel_identity() {
        let remote = MockCoc::start(Some("server-alpha")).await;
        for identity in [Some("server-beta"), None] {
            let servers = setup();
            let (generation, _) =
                begin(&servers, "tunnel-alpha", remote.port, Some("server-alpha"));
            servers.tunnels().core.attempt_succeeded(
                "tunnel-alpha",
                generation,
                f64::from(remote.port),
                None,
                now(),
            );
            *remote.identity.lock().unwrap() = identity;
            let server = servers.get("tunnel-alpha").unwrap();
            let probe = servers.runtime().begin_probe("tunnel-alpha");
            let health = servers.check(&server, probe, false).await;
            assert_eq!(health.prop("status"), Js::str("offline"));
            assert!(health.prop("error").js_string().contains("identity"));
            assert!(!servers.tunnel_state("tunnel-alpha").prop("effectiveUrl").truthy());
            assert_eq!(
                servers.get("tunnel-alpha").unwrap().prop("knownIdentity"),
                Js::str("server-alpha")
            );
            servers.stop();
        }
    }

    #[tokio::test]
    async fn a_replaced_attempt_does_not_use_its_old_forward() {
        let remote = MockCoc::start(Some("server-alpha")).await;
        let servers = setup();
        let (generation, child) = begin(&servers, "tunnel-alpha", 1, None);
        forward(&servers, "tunnel-alpha", child, 1, remote.port);
        servers.disconnect_tunnel("tunnel-alpha");
        let error = servers
            .reach_forwarded_tunnel("tunnel-alpha", generation, Some(child))
            .await
            .unwrap_err();
        assert_eq!(error.message, CANCELLED_ERROR);
        assert_eq!(remote.requests.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn finds_a_cli_installed_after_startup_without_overriding_an_explicit_program() {
        let home = tempfile::tempdir().unwrap();
        let home_text = home.path().to_str().unwrap();
        assert_eq!(resolve_program("devtunnel", "", home_text, cfg!(windows)), "devtunnel");
        let directory = home.path().join(".coc").join("bin");
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join(if cfg!(windows) { "devtunnel.exe" } else { "devtunnel" });
        std::fs::write(&file, "").unwrap();
        assert_eq!(
            resolve_program("devtunnel", "", home_text, cfg!(windows)),
            file.to_string_lossy()
        );
        assert_eq!(resolve_program("custom-cli", "", home_text, cfg!(windows)), "custom-cli");
        let path_cli = home.path().join(if cfg!(windows) { "devtunnel.exe" } else { "devtunnel" });
        std::fs::write(&path_cli, "").unwrap();
        assert_eq!(
            resolve_program("devtunnel", home_text, home_text, cfg!(windows)),
            path_cli.to_string_lossy()
        );
    }

    /// One thread, so the check that listing starts only runs once this waits.
    #[tokio::test]
    async fn a_tunnel_lost_while_the_servers_are_listed_waits_for_its_retry() {
        let options = Options { devtunnel: "no-such-devtunnel".into(), ..Options::default() };
        let servers = RemoteServers::new(ChatDatabase::default(), options);
        let text = |key, value| (key, Js::str(value));
        let box_of = vec![text("id", "one"), text("kind", "devtunnel"), text("tunnelId", "box")];
        servers.records().push(Js::obj(box_of));
        let child = {
            let core = &mut servers.tunnels().core;
            let generation = core.connect("box", false).unwrap().generation;
            core.begin_attempt("box", now());
            let list = core.port_list("box", generation, "1 http coc", "");
            assert!(core.attempt_succeeded("box", generation, 1.0, None, now()).current);
            list.child.unwrap()
        };

        assert_eq!(servers.list()[0].prop("status"), Js::str("online"));
        servers.tunnels().core.child_exit("box", child, Some(1.0), None, now());
        while !servers.runtime().claim_listed_probe("one", now(), 0.0) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let state = servers.tunnel_state("box");
        assert_eq!(state.prop("status"), Js::str("failed"));
        let error = state.prop("lastError").js_string();
        assert!(error.starts_with("devtunnel connect exited"), "{error}");
    }
}
