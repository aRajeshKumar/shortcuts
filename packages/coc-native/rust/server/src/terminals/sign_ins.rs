//! The terminals that a provider's own tool signs in in
//! ([`crate::provider_sign_ins`]). The person sees all that it writes, and what
//! they type goes to the tool alone: none of it is saved or logged here.
//! A page names the sign-in where it names the repo of another terminal.

use serde_json::Value;
use tokio::sync::oneshot;

use super::agents::App;
use super::{attach, error, reply, size, Program, Terminals, INHERITED_VARS};
use coc_native_core::terminal_sessions::{TerminalRegistry, DEFAULT_COLS, DEFAULT_ROWS};

pub(super) const SOCKET_PATH: &str = "/ws/provider-sign-in";

/// How the tool ended.
pub(crate) struct Ended {
    /// It did what it was started for.
    pub done: bool,
    /// All that it wrote, with what was typed.
    pub said: String,
}

impl Terminals {
    pub fn of_sign_ins() -> Self {
        Self { sign_ins: true, ..Self::default() }
    }

    /// Run `command` as the terminal of `sign_in`. Hears of its end.
    pub(crate) fn sign_in(
        &self,
        sign_in: &str,
        (file, args): (String, Vec<String>),
        mut env: Vec<(String, String)>,
    ) -> Result<oneshot::Receiver<Ended>, String> {
        let home = std::env::home_dir().ok_or("the home folder is not known")?;
        let cwd = home.to_string_lossy().into_owned();
        if !cfg!(windows) {
            env.retain(|(name, _)| {
                !INHERITED_VARS.contains(&name.as_str()) && name != "PWD" && name != "TERM"
            });
            env.push(("PWD".into(), cwd.clone()));
            env.push(("TERM".into(), "xterm-256color".into()));
        }
        let (over, ended) = oneshot::channel();
        let mut state = self.state();
        state.registry.get_or_insert_with(|| TerminalRegistry::new(None, None, None));
        let size = (DEFAULT_COLS as u16, DEFAULT_ROWS as u16);
        let id = self.start(&mut state, sign_in, Program { file, args, cwd, env }, size)?;
        state.apps.insert(id, App::of_sign_in(over));
        Ok(ended)
    }

    /// The running terminal of `sign_in`.
    fn of_sign_in(&self, sign_in: &str) -> Option<String> {
        let mut state = self.state();
        let sessions = state.registry.as_mut()?.by_workspace(sign_in);
        sessions.first().map(|session| session.id.clone())
    }

    /// End the terminal of `sign_in`. Not for an async thread.
    pub(crate) fn end_sign_in(&self, sign_in: &str) {
        if let Some(id) = self.of_sign_in(sign_in) {
            self.destroy(&id);
        }
    }

    /// Show `client` the terminal of `sign_in`, in the size that it asks for.
    pub(super) fn open_sign_in(&self, client: u64, sign_in: &str, asked: &Value) {
        let Some(id) = self.of_sign_in(sign_in) else {
            return reply(&self.state(), client, &error(None, "This sign-in is over."));
        };
        if let (Some(pty), Ok((cols, rows))) = (self.live(&id), size(asked, true)) {
            if pty.resize(cols, rows).is_ok() {
                if let Some(registry) = &mut self.state().registry {
                    registry.set_size(&id, cols.into(), rows.into());
                }
            }
        }
        let mut state = self.state();
        if let Some(app) = state.apps.get_mut(&id) {
            app.visits += 1;
        }
        attach(&mut state, client, &id, true);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::terminals::Client;
    use serde_json::json;

    fn sh(script: &str) -> (String, Vec<String>) {
        ("/bin/sh".into(), vec!["-c".into(), script.into()])
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_page_sees_the_tool_and_types_into_it() {
        let terminals = Terminals::of_sign_ins();
        let script = "echo visit; read code; echo \"got $code\"; exit 4";
        let ended = terminals.sign_in("one", sh(script), Vec::new()).unwrap();
        let more = terminals.sign_in("one more", sh("read x"), Vec::new()).unwrap();
        let good = terminals.sign_in("good", sh("echo fine"), Vec::new()).unwrap();
        assert!(good.await.unwrap().done);
        let (send, mut told) = tokio::sync::mpsc::unbounded_channel();
        terminals.state().clients.insert(1, Client { send, sessions: Default::default() });
        let page = terminals.clone();
        let opened = tokio::task::spawn_blocking(move || {
            page.open_sign_in(1, "one", &json!({ "cols": 100, "rows": 20 }));
            page.open_sign_in(1, "other", &json!({}));
        });
        opened.await.unwrap();
        let created: Value =
            serde_json::from_str(told.recv().await.unwrap().to_text().unwrap()).unwrap();
        assert_eq!(
            (&created["type"], &created["session"]["cols"]),
            (&json!("terminal-created"), &json!(100))
        );
        let id = created["session"]["id"].as_str().unwrap();
        terminals.live(id).unwrap().write(b"secret\r").unwrap();
        let ended = tokio::time::timeout(Duration::from_secs(20), ended).await.unwrap().unwrap();
        assert!(!ended.done);
        assert!(
            ended.said.contains("visit") && ended.said.contains("got secret"),
            "{}",
            ended.said
        );
        let mut said = Vec::new();
        while let Ok(message) = told.try_recv() {
            said.push(serde_json::from_str::<Value>(message.to_text().unwrap()).unwrap());
        }
        assert!(said.iter().any(|message| message["message"] == "This sign-in is over."));
        assert!(said.iter().any(|message| message["type"] == "terminal-exit"));
        assert!(terminals.of_sign_in("one").is_none(), "it is kept nowhere");
        let ending = terminals.clone();
        tokio::task::spawn_blocking(move || ending.end_sign_in("one more")).await.unwrap();
        assert!(terminals.of_sign_in("one more").is_none());
        assert!(!more.await.unwrap().done);
    }
}
