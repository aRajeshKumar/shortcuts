//! Telegram with only the account on it, signed in as user 1000 until
//! `revoke`. Chats go by the ids a session uses: `u7`, `g8` or `c9`.

use serde_json::{json, Value};
use telegram_user::mock::{
    Controller, Fault, MockServer, SentMessage, API_HASH, API_ID, CODE, PHONE,
};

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
        // `code` is the one every sign-in gets.
        json!({ "address": self.server.address(), "apiId": API_ID, "apiHash": API_HASH, "phone": PHONE, "code": CODE })
    }

    pub async fn call(&self, method: &str, args: &Args<'_>) -> Answer {
        let control = &self.control;
        match method {
            "signedIn" => return Ok(json!(control.is_signed_in())),
            // Later sign-ins need this password too.
            "setPassword" => control.set_password(args.text(0)?),
            // A person and the chat with them, `u<id>`.
            "addUser" => control.add_user(args.number(0)?, args.text(1)?),
            // `g<id>` is a small group, `c<id>` a large one.
            "addGroup" => {
                let members: Vec<_> = args.list(2)?.iter().filter_map(Value::as_i64).collect();
                control.add_group(args.text(0)?, args.text(1)?, &members);
            }
            // Pinned, archived, muted.
            "arrange" => {
                control.arrange(self.chat(args, 0)?, args.flag(1)?, args.flag(2)?, args.flag(3)?);
            }
            "postAs" => {
                return Ok(json!(control.post(
                    self.chat(args, 1)?,
                    args.number(0)?,
                    args.text(2)?
                )));
            }
            "typeAs" => control.type_in(self.chat(args, 1)?, args.number(0)?),
            // Oldest first.
            "messages" => {
                return Ok(control.sent(self.chat(args, 0)?).into_iter().map(shown).collect());
            }
            "readUpTo" => return Ok(json!(control.read_up_to(self.chat(args, 0)?))),
            // How often the account showed as typing.
            "typingCount" => return Ok(json!(control.typed(self.chat(args, 0)?))),
            // Ends the sign-in, as from the list of devices on a phone.
            "revoke" => control.revoke(),
            // The next call of a method, such as `messages.sendMessage`, fails.
            "refuseNext" => {
                let fault = Fault::error(args.number(1)? as i32, args.text(2)?);
                control.fail_next(&[args.text(0)?], fault);
            }
            // Until the account asked this often in total where its live events
            // stand, which it does whenever they start.
            "connected" => {
                let times = args.number(0)? as usize;
                return connected(control.wait_for("updates.getState", times)).await;
            }
            _ => return unknown(method),
        }
        Ok(Value::Null)
    }

    fn chat<'a>(&self, args: &'a Args<'_>, at: usize) -> Result<&'a str, String> {
        let chat = args.text(at)?;
        if !self.control.has_chat(chat) {
            return Err(format!("no chat {chat}"));
        }
        Ok(chat)
    }
}

fn shown(message: SentMessage) -> Value {
    json!({
        "id": message.id,
        "fromSelf": message.from_self,
        "text": message.text,
        "replyTo": message.reply_to,
        "hasFile": message.file.is_some(),
        "reactions": message.reactions.into_iter().map(|(emoji, _)| emoji).collect::<Vec<_>>(),
    })
}
