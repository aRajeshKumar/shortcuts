//! Questions asked in WhatsApp or Teams, and the replies to them
//! (`fixtures/whatsapp-questions.json`). Teams is made up here, to try threads. Nothing here reaches
//! WhatsApp or Teams.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};

use async_trait::async_trait;
use coc_native_core::messaging::teams::Question;
use coc_native_core::messaging::whatsapp_receipts::{Receipt, Receipts};
use coc_native_core::ralph::json::Js;
use coc_server::messaging_channel::{MessagingChannel, SendFailure};
use coc_server::question_relay::{
    AskingChats, Handled, Origin, Place, QuestionRelay, QuestionTransport, Reply, Request,
};
use coc_server::whatsapp_answers::{Chats, WhatsAppAnswers};
use tokio::sync::mpsc;

/// The made-up WhatsApp, Teams and chats.
#[derive(Default)]
struct World {
    now: HashMap<String, Js>,
    sends: VecDeque<Js>,
    last: HashMap<&'static str, String>,
    count: u32,
    sent: Vec<Js>,
    submitted: Vec<Js>,
}

fn list(value: &Js) -> Vec<Js> {
    match value {
        Js::Arr(items) => items.clone(),
        _ => Vec::new(),
    }
}

fn some(value: &Js) -> Option<String> {
    match value {
        Js::Str(text) if !text.is_empty() => Some(text.clone()),
        _ => None,
    }
}

fn string(value: &Js) -> String {
    some(value).unwrap_or_default()
}

impl World {
    fn set(&mut self, change: &Js) {
        for (key, value) in change.js_entries() {
            if key == "sends" {
                self.sends = list(value).into();
            } else {
                self.now.insert(key.clone(), value.clone());
            }
        }
    }

    fn get(&self, key: &str) -> Js {
        self.now.get(key).cloned().unwrap_or_default()
    }

    fn next(&mut self, kind: &str) -> String {
        self.count += 1;
        format!("{kind}{}", self.count)
    }
}

#[derive(Clone, Default)]
struct Shared(Arc<Mutex<World>>);

impl Shared {
    fn world(&self) -> MutexGuard<'_, World> {
        self.0.lock().unwrap()
    }
}

#[async_trait]
impl MessagingChannel for Shared {
    async fn react(&self, _message_id: &str) -> Result<(), SendFailure> {
        Ok(())
    }

    fn enabled(&self) -> bool {
        true
    }

    fn connected(&self) -> bool {
        self.world().get("connected").truthy()
    }

    fn chat_key(&self) -> Option<String> {
        some(&self.world().get("group"))
    }

    async fn send(&self, text: &str, reply_to: Option<&str>) -> Result<String, SendFailure> {
        let mut world = self.world();
        world.sent.push(Js::Arr(vec![Js::str(text), reply_to.map_or(Js::Null, Js::str)]));
        let planned = world.sends.pop_front();
        let id = match &planned {
            None => world.next("S"),
            Some(planned) => match &*string(&planned.prop("fail")) {
                "" => string(&planned.prop("id")),
                "not-connected" => return Err(SendFailure::NotConnected),
                other => return Err(SendFailure::Failed(other.into())),
            },
        };
        world.set(&planned.unwrap_or_default().prop("then"));
        if !id.is_empty() {
            if let Some(before) = world.last.insert("LAST", id.clone()) {
                world.last.insert("S-PREV", before);
            }
        }
        Ok(id)
    }
}

#[async_trait]
impl Chats for Shared {
    fn task(&self, _id: &str) -> Option<Js> {
        None
    }

    async fn chat(&self, _id: &str) -> Result<Option<Js>, String> {
        Ok(None)
    }

    async fn workspaces(&self) -> Result<Vec<Js>, String> {
        Ok(vec![Js::obj(vec![("id", Js::str("w1"))])])
    }
}

#[async_trait]
impl AskingChats for Shared {
    async fn open_questions(&self, chat_id: &str) -> Result<Vec<String>, String> {
        let world = self.world();
        if list(&world.get("broken")).contains(&Js::str(chat_id)) {
            return Err("unreadable".into());
        }
        Ok(list(&world.get("open").prop(chat_id)).iter().map(string).collect())
    }

    async fn submit(&self, chat: &str, batch: &str, answers: Vec<Js>) -> Result<bool, String> {
        let mut world = self.world();
        world.submitted.push(Js::Arr(vec![Js::str(chat), Js::str(batch), Js::Arr(answers)]));
        match world.get("accept") {
            Js::Str(error) => Err(error),
            accept => Ok(accept != Js::Bool(false)),
        }
    }
}

struct Teams(Shared);

#[async_trait]
impl QuestionTransport for Teams {
    fn platform(&self) -> &'static str {
        "teams"
    }

    fn locate(&self, request: &Request) -> Option<Place> {
        if let Some(origin) = &request.origin {
            return Some(origin.place.clone());
        }
        let thread = some(&self.0.world().get("threads").prop(&request.chat_id))?;
        Some(Place { chat_key: "T".into(), thread_id: Some(thread) })
    }

    async fn post(&self, place: &Place, asked: &Question, _: &Request) -> Result<String, String> {
        let mut world = self.0.world();
        let thread = place.thread_id.as_deref().unwrap();
        world.sent.push(Js::Arr(vec![Js::str(&asked.question), Js::str(thread)]));
        let id = world.next("U");
        world.last.insert("U-LAST", id.clone());
        Ok(id)
    }

    fn is_past_question(&self, message_id: &str) -> bool {
        message_id == "past"
    }
}

struct Bridge {
    world: Shared,
    data_dir: String,
    answers: WhatsAppAnswers,
    relay: QuestionRelay,
}

impl Bridge {
    fn open(world: &Shared, data_dir: &str) -> Self {
        let shared = Arc::new(world.clone());
        let receipts = Receipts::open(data_dir).unwrap();
        let (settled, _) = mpsc::unbounded_channel();
        let answers = WhatsAppAnswers::new(receipts, shared.clone(), shared.clone(), settled);
        let transports: Vec<Arc<dyn QuestionTransport>> =
            vec![Arc::new(answers.clone()), Arc::new(Teams(world.clone()))];
        let relay = QuestionRelay::new(transports, shared);
        Self { world: world.clone(), data_dir: data_dir.into(), answers, relay }
    }

    fn ask(&self, step: &Js) -> Js {
        let origin = step.prop("origin");
        let request = Request {
            chat_id: string(&step.prop("chat")),
            request_id: string(&step.prop("request")),
            origin: some(&origin.prop("connector")).map(|platform| {
                let thread_id = some(&origin.prop("threadId"));
                let place = Place { chat_key: string(&origin.prop("chatKey")), thread_id };
                Origin { platform, place }
            }),
        };
        let questions = list(&step.prop("questions"));
        let from = self.relay.origin(&request);
        assert_eq!(self.relay.ask(request, questions).is_some(), from.is_some());
        let Some(Origin { platform, place }) = from else { return Js::Bool(false) };
        let mut from = vec![("connector", Js::Str(platform)), ("chatKey", Js::Str(place.chat_key))];
        from.extend(place.thread_id.map(|thread| ("threadId", Js::Str(thread))));
        Js::obj(from)
    }

    async fn run(&mut self, name: &str, step: &Js) -> Js {
        let value = step.prop(name);
        match name {
            "world" => self.world.world().set(&value),
            "restart" => {
                *self = Self::open(&self.world, &self.data_dir);
                self.answers.restore().await.unwrap();
            }
            "add" => {
                let added = self.answers.receipts().add(Receipt(value)).unwrap();
                return Js::Bool(added.is_some());
            }
            "release" => {
                let mut receipts = self.answers.receipts();
                let (key, _) = receipts.find(&string(&value)).unwrap();
                receipts.change(key, |row| row.set("releaseState", "released")).unwrap();
            }
            "ask" => return self.ask(&value),
            "pending" => return Js::Num(self.relay.waiting() as f64),
            "reply" => {
                let to = some(&value.prop("to"));
                let last = &self.world.world().last.clone();
                let reply = Reply {
                    chat_key: string(&step.prop("chat")),
                    message_id: string(&value.prop("id")),
                    reply_to: to.map(|to| last.get(&*to).cloned().unwrap_or(to)),
                    text: string(&value.prop("text")),
                };
                return match self.relay.answer(&string(&step.prop("platform")), &reply).await {
                    Handled::No => Js::Null,
                    Handled::Before => Js::str("(before)"),
                    Handled::Answered => Js::str("(answered)"),
                    Handled::Say(text) => Js::Str(text),
                };
            }
            other => panic!("no step `{other}`"),
        }
        Js::Null
    }
}

#[tokio::test]
async fn questions_and_replies_follow_the_script() {
    let script = include_str!("fixtures/whatsapp-questions.json");
    let steps = list(&Js::parse(script).unwrap().prop("steps"));
    let directory = tempfile::tempdir().unwrap();
    let world = Shared::default();
    let mut bridge = Bridge::open(&world, directory.path().to_str().unwrap());
    assert!(steps.len() > 150);
    for entry in steps {
        let step = entry.prop("step");
        let name = step.js_entries()[0].0.clone();
        let answer = bridge.run(&name, &step).await;
        // One thread runs everything, so what the step started gets its turns.
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
        let mut world = world.world();
        let outcome = Js::obj(vec![
            ("answer", answer),
            ("sent", Js::Arr(std::mem::take(&mut world.sent))),
            ("submitted", Js::Arr(std::mem::take(&mut world.submitted))),
        ]);
        assert_eq!(outcome.to_json(), entry.prop("outcome").to_json(), "{}", step.to_json());
    }
}
