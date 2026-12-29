//! What is asked of a remote CoC over HTTP.

use std::error::Error;
use std::time::Duration;

use coc_native_core::ralph::json::Js;
use coc_native_core::remote_connectors::health::HealthWait;
use serde_json::Value;

use super::{filled, now, RemoteServers};

const REQUEST: Duration = Duration::from_secs(5);

/// Why a remote did not answer well. `late` when it only did not answer in
/// time: the line or the remote is slow, which says nothing about it being
/// down.
pub(super) struct Unanswered {
    pub(super) message: String,
    pub(super) late: bool,
}

impl From<reqwest::Error> for Unanswered {
    fn from(error: reqwest::Error) -> Self {
        Self { late: error.is_timeout(), message: describe(error) }
    }
}

impl From<String> for Unanswered {
    fn from(message: String) -> Self {
        Self { message, late: false }
    }
}

/// What went wrong, down to its cause (`connection refused`).
pub(super) fn describe(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "This operation was aborted".into();
    }
    let mut cause: &dyn Error = &error;
    while let Some(next) = cause.source() {
        cause = next;
    }
    format!("fetch failed: {cause}")
}

impl RemoteServers {
    /// Calls a `ServerService` method without arguments; answers its body.
    pub(super) async fn ask(&self, url: &str, method: &str) -> Result<String, Unanswered> {
        let answer = self
            .inner
            .http
            .post(format!("{url}/rpc/coc.v1.ServerService/{method}"))
            .header("Content-Type", "application/json")
            .body("{}")
            .timeout(self.inner.options.answer)
            .send()
            .await?;
        if !answer.status().is_success() {
            return Err(format!("HTTP {}", answer.status().as_u16()).into());
        }
        Ok(answer.text().await?)
    }

    /// Asks a remote's `GetServer` how it is. A health that is only late
    /// says `late: true`.
    pub(super) async fn check_health(&self, target: Js) -> Js {
        let mut op = Js::obj(vec![("op", Js::str("healthReport"))]);
        let mut late = false;
        if let Some(url) = filled(&target, "baseUrl") {
            let answer = self.ask(&url, "GetServer").await.and_then(|body| {
                serde_json::from_str::<Value>(&body).map_err(|error| error.to_string().into())
            });
            match answer {
                Ok(body) => op.set("server", Js::from_value(&body["server"])),
                Err(error) => {
                    late = error.late;
                    op.set("error", Js::Str(error.message));
                }
            }
        }
        op.set("target", target);
        op.set("now", Js::Num(now()));
        let mut health = coc_native_core::remote_servers::run(&op).expect("a known operation");
        if late {
            health.set("late", Js::Bool(true));
        }
        health
    }

    /// The durable identity of the CoC at `url`, or why none answered.
    pub(super) async fn identity_at(&self, url: &str) -> Result<String, Unanswered> {
        let target = Js::obj(vec![("baseUrl", Js::str(url)), ("kind", Js::str("ssh"))]);
        let health = self.check_health(target).await;
        filled(&health, "serverIdentity").ok_or_else(|| Unanswered {
            message: filled(&health, "error")
                .unwrap_or_else(|| "Remote CoC did not report its server identity".into()),
            late: health.prop("late") == Js::Bool(true),
        })
    }

    /// Asks `/api/health` until `accept` takes an answer (whether it was
    /// healthy); the error says why it never did.
    pub(super) async fn wait_healthy(
        &self,
        url: &str,
        label: &str,
        limit: Duration,
        mut accept: impl FnMut(bool) -> bool,
    ) -> Result<(), String> {
        let ms = |duration: Duration| duration.as_millis() as f64;
        let mut wait = HealthWait::new(label, ms(limit), ms(REQUEST), now());
        while let Some(budget) = wait.next_attempt(now()) {
            let budget = Duration::from_millis(budget as u64);
            let request = self.inner.http.get(format!("{url}/api/health")).timeout(budget);
            let healthy = match request.send().await {
                Ok(answer) => answer.status().is_success(),
                Err(error) => {
                    wait.record_error(&describe(error));
                    false
                }
            };
            if accept(healthy) {
                return Ok(());
            }
            if !wait.should_poll_again(now()) {
                break;
            }
            tokio::time::sleep(self.inner.options.poll).await;
        }
        Err(wait.timeout_message())
    }
}
