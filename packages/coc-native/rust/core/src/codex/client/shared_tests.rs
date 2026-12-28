//! A shared [`CodexClient`] on the fake app-server, with a second client in the
//! place of Codex's terminal (skipped when `node` is missing).

use std::net::TcpStream;

use tungstenite::client::{client, ClientRequestBuilder};
use tungstenite::WebSocket;

use super::tests::{approval_id, block, reply_text, start, start_under, Fake, Run};
use super::*;

const WAIT: Duration = Duration::from_secs(20);

/// Codex's terminal.
struct Terminal(WebSocket<TcpStream>);

impl Terminal {
    fn join(at: &SharedAt) -> Self {
        let stream = TcpStream::connect(at.url.trim_start_matches("ws://")).expect("a listener");
        stream.set_read_timeout(Some(WAIT)).unwrap();
        let request = ClientRequestBuilder::new(at.url.parse().unwrap())
            .with_header("Authorization", format!("Bearer {}", at.token));
        Self(client(request, stream).expect("let in").0)
    }

    fn send(&mut self, message: &str) {
        self.0.send(message.into()).unwrap();
    }

    fn turn(&mut self, text: &str) {
        let text = Json::Str(text.into()).stringify();
        self.send(&format!(
            r#"{{"id":1,"method":"turn/start","params":{{"threadId":"t","input":[{{"type":"text","text":{text}}}]}}}}"#
        ));
    }

    /// The next message of `method`.
    fn until(&mut self, method: &str) -> Json {
        loop {
            let message = self.0.read().expect("a message");
            let message = Json::parse(message.to_text().unwrap()).unwrap();
            if message.get("method").and_then(Json::as_str) == Some(method) {
                return message;
            }
        }
    }
}

/// A shared client with the thread `t` loaded, and what is said on it.
fn open(fake: &Fake) -> (CodexClient, Terminal, mpsc::Receiver<Said>) {
    let client = CodexClient::shared();
    assert_eq!(client.shared_at(), None);
    let load = client.load_thread(fake.spawn.clone(), "t".into(), ThreadOptions::default());
    assert_eq!(block(load), Ok(()));
    let (tx, said) = mpsc::channel();
    client.listen(Some(Box::new(move |message| {
        let _ = tx.send(message);
    })));
    let terminal = Terminal::join(&client.shared_at().expect("it listens"));
    (client, terminal, said)
}

fn adopt(client: &CodexClient, said: &Said, approval_policy: Option<&str>) -> Run {
    let (tx, rx) = mpsc::channel();
    let options =
        ThreadOptions { approval_policy: approval_policy.map(str::to_owned), ..Default::default() };
    let turn = said.starts.clone().expect("it starts a turn");
    let sink = Box::new(move |batch| {
        for output in batch {
            let _ = tx.send(output);
        }
    });
    Run::new(client.adopt_turn("t".into(), turn, options, sink), rx)
}

fn hear(said: &mpsc::Receiver<Said>) -> Said {
    said.recv_timeout(WAIT).expect("a message")
}

#[test]
fn a_turn_of_the_terminal_is_told_and_taken_over_whole() {
    let Some(fake) = Fake::new() else { return };
    let (client, mut terminal, said) = open(&fake);
    terminal.turn("hello there");
    let first = hear(&said);
    assert_eq!(first.text, "hello there");
    terminal.until("turn/completed");
    // Also when it is over by then, and only once.
    let (events, end) = adopt(&client, &first, None).finish();
    assert_eq!(end, Ok(()));
    assert_eq!(reply_text(&events), "echo: hello there");
    let again = adopt(&client, &first, None).finish().1;
    assert!(again.unwrap_err().contains("is gone"));
    // The client's own turns are not told as somebody's.
    let (events, end) = start(&client, &fake, Some("t"), "from the chat").finish();
    assert_eq!((reply_text(&events), end), ("echo: from the chat".into(), Ok(())));
    assert!(said.try_recv().is_err());
    assert_eq!(fake.count("spawn"), 1);
}

#[test]
fn a_turn_of_the_client_waits_for_the_terminals() {
    let Some(fake) = Fake::new() else { return };
    let (client, mut terminal, said) = open(&fake);
    terminal.turn("please wait");
    let first = hear(&said);
    let taken = adopt(&client, &first, None);
    while !client.has_active_turn("t") {
        std::thread::sleep(Duration::from_millis(5));
    }
    // The terminal's message into the turn that runs.
    let turn = first.starts.clone().unwrap();
    terminal.send(&format!(
        r#"{{"id":2,"method":"turn/steer","params":{{"threadId":"t","expectedTurnId":"{turn}","input":[{{"type":"text","text":"more"}}]}}}}"#
    ));
    let (events, end) = taken.finish();
    assert_eq!((reply_text(&events), end), ("steered: more".into(), Ok(())));
    let joined = hear(&said);
    assert_eq!((joined.text.as_str(), joined.starts), ("more", None));

    terminal.turn("please wait again");
    let second = hear(&said);
    let own = start(&client, &fake, Some("t"), "from the chat");
    let stopped = start(&client, &fake, Some("t"), "never sent");
    client.cancel(stopped.id);
    assert_eq!(stopped.finish().1, Err(ABORTED.into()));
    let taken = adopt(&client, &second, None);
    client.cancel(taken.id);
    assert_eq!(taken.finish().1, Err(ABORTED.into()));
    let (events, end) = own.finish();
    assert_eq!((reply_text(&events), end), ("echo: from the chat".into(), Ok(())));
    // Also while the terminal's turn is taken over.
    let lines = fake.lines();
    let last = |method: &str| lines.iter().rposition(|line| line == method);
    assert!(last("turn/start") > last("turn/interrupt"), "{lines:?}");
    assert_eq!(fake.count("turn/start"), 3);
}

#[test]
fn an_approval_is_answered_by_whoever_is_first() {
    let Some(fake) = Fake::new() else { return };
    let (client, mut terminal, said) = open(&fake);
    let own = start_under(&client, &fake.spawn, Some("t"), "approve this", Some(ASKING_POLICY));
    let id = approval_id(&own.approval());
    let request = terminal.until("item/commandExecution/requestApproval");
    let request = request.get("id").unwrap().stringify();
    terminal.send(&format!(r#"{{"id":{request},"result":{{"decision":"accept"}}}}"#));
    let events = {
        let (events, end) = own.finish_with_answers();
        assert_eq!(end, Ok(()));
        assert_eq!(events.1, [id]);
        events.0
    };
    assert_eq!(reply_text(&events), "decision:accept");

    // One of the terminal's own turn, asked before the client has the turn.
    terminal.turn("approve that");
    let first = hear(&said);
    terminal.until("item/commandExecution/requestApproval");
    let taken = adopt(&client, &first, Some(ASKING_POLICY));
    client.answer_approval(taken.id, approval_id(&taken.approval()), false);
    let resolved = terminal.until("serverRequest/resolved");
    assert!(resolved.get("params").is_some());
    assert_eq!(reply_text(&taken.finish().0), "decision:decline");
}

#[test]
fn closing_the_process_forgets_where_it_was() {
    let Some(fake) = Fake::new() else { return };
    let (client, mut terminal, said) = open(&fake);
    terminal.turn("please wait");
    hear(&said);
    let held = start(&client, &fake, Some("t"), "from the chat");
    client.close();
    assert!(held.finish().1.is_err());
    client.wait_closed().unwrap();
    assert_eq!(client.shared_at(), None);
    while terminal.0.read().is_ok() {}
}
