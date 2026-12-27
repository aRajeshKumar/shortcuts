//! `mock-chat-apps slack|telegram`: one mock network on loopback, for as long
//! as stdin stays open.
//!
//! The first line on stdout says how to reach it. Then each line on stdin is a
//! call, `["postAs", "U0ANA", "D0ANA", "hi"]`, answered in order by a line
//! `{"ok": …}` or `{"error": "…"}`. The methods ending in `As` act as another
//! person. coc's `test/helpers/mock-chat-apps.ts` is the other end.

use std::future::Future;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};

mod slack_app;
mod telegram_app;

/// Longest wait for a live connection.
const CONNECTED: Duration = Duration::from_secs(30);

type Answer = Result<Value, String>;

enum App {
    Slack(slack_app::App),
    Telegram(telegram_app::App),
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let (app, about) = match std::env::args().nth(1).as_deref() {
        Some("slack") => {
            let app = slack_app::App::start().await;
            let about = app.about();
            (App::Slack(app), about)
        }
        Some("telegram") => {
            let app = telegram_app::App::start().await;
            let about = app.about();
            (App::Telegram(app), about)
        }
        _ => return Err(std::io::Error::other("usage: mock-chat-apps slack|telegram")),
    };
    println!("{about}");
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        let answer = match serde_json::from_str::<Vec<Value>>(&line).as_deref() {
            Ok([Value::String(method), args @ ..]) => {
                let args = Args(args);
                match &app {
                    App::Slack(app) => app.call(method, &args).await,
                    App::Telegram(app) => app.call(method, &args).await,
                }
            }
            _ => Err("a call is a JSON array that starts with the method's name".into()),
        };
        println!(
            "{}",
            answer.map_or_else(|error| json!({ "error": error }), |ok| json!({ "ok": ok }))
        );
    }
    Ok(())
}

/// Reads a call's arguments by position.
struct Args<'a>(&'a [Value]);

impl Args<'_> {
    fn text(&self, at: usize) -> Result<&str, String> {
        self.0.get(at).and_then(Value::as_str).ok_or(format!("argument {at} is no text"))
    }

    fn number(&self, at: usize) -> Result<i64, String> {
        self.0.get(at).and_then(Value::as_i64).ok_or(format!("argument {at} is no number"))
    }

    fn flag(&self, at: usize) -> Result<bool, String> {
        self.0.get(at).and_then(Value::as_bool).ok_or(format!("argument {at} is no flag"))
    }

    fn list(&self, at: usize) -> Result<&[Value], String> {
        let list = self.0.get(at).and_then(Value::as_array);
        list.map(Vec::as_slice).ok_or(format!("argument {at} is no list"))
    }
}

/// Waits for a live connection, up to a time limit.
async fn connected(wait: impl Future<Output = ()>) -> Answer {
    let waited = tokio::time::timeout(CONNECTED, wait).await;
    waited.map(|()| Value::Null).map_err(|_| "nothing connected in time".into())
}

fn unknown(method: &str) -> Answer {
    Err(format!("no method {method}"))
}
