//! A Slack workspace with only the signed-in account, `U0ME`, in it.

use serde_json::{json, Value};
use slack::mock::{Controller, MockServer, APP_TOKEN, TOKEN};

use crate::{connected, unknown, Answer, Args};

pub struct App {
    server: MockServer,
    control: Controller,
}

impl App {
    pub async fn start() -> Self {
        let server = MockServer::start().await;
        Self { control: server.controller(), server }
    }

    pub fn about(&self) -> Value {
        json!({ "baseUrl": self.server.base_url(), "token": TOKEN, "appToken": APP_TOKEN })
    }

    pub async fn call(&self, method: &str, args: &Args<'_>) -> Answer {
        let control = &self.control;
        match method {
            "addUser" => control.add_user(args.text(0)?, args.text(1)?),
            // With the account and the people of the third argument in it.
            "addChannel" => {
                let others: Vec<_> = args.list(2)?.iter().filter_map(Value::as_str).collect();
                control.add_channel(args.text(0)?, args.text(1)?, &others);
            }
            "addDirectMessage" => control.add_direct_message(args.text(0)?, args.text(1)?),
            // The text is in Slack's markup, so `<@U0ME>` mentions the account.
            "postAs" => {
                let (user, channel, text) = (args.text(0)?, self.channel(args, 1)?, args.text(2)?);
                return Ok(json!(match args.text(3) {
                    Ok(root) => control.reply(channel, root, user, text),
                    Err(_) => control.post(channel, user, text),
                }));
            }
            // Oldest first, thread replies included.
            "messages" => {
                let messages = control.messages(self.channel(args, 0)?);
                return Ok(messages.into_iter().map(|posted| shown(posted.message)).collect());
            }
            "readUpTo" => return Ok(json!(control.read_up_to(self.channel(args, 0)?))),
            "revoke" => control.revoke(),
            // Until this many live connections were made in total.
            "connected" => return connected(control.connected(args.number(0)? as usize)).await,
            _ => return unknown(method),
        }
        Ok(Value::Null)
    }

    fn channel<'a>(&self, args: &'a Args<'_>, at: usize) -> Result<&'a str, String> {
        let channel = args.text(at)?;
        if self.control.members(channel).is_empty() {
            return Err(format!("no channel {channel}"));
        }
        Ok(channel)
    }
}

fn shown(message: slack::wire::Message) -> Value {
    json!({
        "ts": message.ts,
        "userId": message.user,
        "text": message.text,
        "threadTs": message.thread_ts,
        "fileNames": message.files.into_iter().filter_map(|file| file.name).collect::<Vec<_>>(),
        "reactions": message.reactions.into_iter().map(|reaction| reaction.name).collect::<Vec<_>>(),
    })
}
