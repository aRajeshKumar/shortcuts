//! The connection to a child that listens on a WebSocket on this computer
//! instead of its stdio, so that other clients can join it. The child picks
//! its port and says it on stderr; each text message is one line.

use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex, PoisonError};

use tungstenite::client::{client_with_config, ClientRequestBuilder};
use tungstenite::http::Uri;
use tungstenite::protocol::frame::coding::{Data, OpCode};
use tungstenite::protocol::frame::Frame;
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{Message, WebSocket};
use uuid::Uuid;

/// Runs the program of its arguments and ends it once stdin closes, which it
/// does when this process ends in any way: a program that listens on a socket
/// does not notice that itself.
#[cfg(unix)]
pub(super) const ENDS_WITH_STDIN: &str = r#"exec 3<&0
"$@" 3<&- </dev/null &
child=$!
{ cat <&3 >/dev/null; kill "$child"; } 2>/dev/null &
exec 3<&-
wait "$child""#;

/// The two ends of one socket. A write is all of its bytes, so messages of the
/// writer and answers of the reader (pongs) do not get mixed up.
pub(super) struct Shared {
    read: TcpStream,
    write: Arc<Mutex<TcpStream>>,
}

impl Read for Shared {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.read.read(buf)
    }
}

impl Write for Shared {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.write.lock().unwrap_or_else(PoisonError::into_inner).write_all(buf)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Finds `ws://<address>` in what the child writes to stderr.
#[derive(Default)]
pub(super) struct AddressFinder(String);

impl AddressFinder {
    /// The address, once its line is whole.
    pub fn push(&mut self, text: &str) -> Option<String> {
        self.0.push_str(text);
        while let Some(end) = self.0.find('\n') {
            let line: String = self.0.drain(..=end).collect();
            if let Some((_, address)) = line.split_once("listening on: ws://") {
                return Some(address.trim().to_owned());
            }
        }
        None
    }
}

/// Connect to the child at `address`: what to read from, and what to write to.
pub(super) fn connect(
    address: &str,
    token: &str,
) -> Result<(WebSocket<Shared>, Arc<Mutex<TcpStream>>), String> {
    let text = |error: &dyn std::fmt::Display| format!("no connection to {address}: {error}");
    let read = TcpStream::connect(address).map_err(|error| text(&error))?;
    read.set_nodelay(true).map_err(|error| text(&error))?;
    let write = Arc::new(Mutex::new(read.try_clone().map_err(|error| text(&error))?));
    let uri: Uri = format!("ws://{address}").parse().map_err(|error| text(&error))?;
    let request =
        ClientRequestBuilder::new(uri).with_header("Authorization", format!("Bearer {token}"));
    // A long thread's history is one message.
    let config = WebSocketConfig::default().max_message_size(None).max_frame_size(None);
    let shared = Shared { read, write: Arc::clone(&write) };
    let (socket, _) =
        client_with_config(request, shared, Some(config)).map_err(|error| text(&error))?;
    Ok((socket, write))
}

/// The next message, or `None` when the connection is over.
pub(super) fn next(socket: &mut WebSocket<Shared>) -> Option<String> {
    loop {
        match socket.read() {
            Ok(Message::Text(text)) => return Some(text.as_str().to_owned()),
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

/// `line` as one masked text message.
pub(super) fn message(line: Vec<u8>) -> Vec<u8> {
    let mut frame = Frame::message(line, OpCode::Data(Data::Text), true);
    let mask = Uuid::new_v4();
    frame.header_mut().mask = mask.as_bytes()[..4].try_into().ok();
    let mut bytes = Vec::new();
    frame.format(&mut bytes).expect("a vector takes every byte");
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_is_found_across_chunks() {
        let mut finder = AddressFinder::default();
        assert_eq!(finder.push("warning\ncodex app-server\n  listening on: ws://127.0"), None);
        assert_eq!(finder.push(".0.1:4500\n  readyz: x"), Some("127.0.0.1:4500".into()));
    }

    #[cfg(unix)]
    #[test]
    fn the_child_ends_with_its_stdin_and_its_exit_code_is_told() {
        use std::process::{Command, Stdio};
        let run = |program: &[&str]| {
            let mut command = Command::new("sh");
            command.args(["-c", ENDS_WITH_STDIN, "sh"]).args(program).stdin(Stdio::piped());
            command.spawn().unwrap()
        };
        let mut child = run(&["sh", "-c", "exit 7"]);
        // `wait` closes it, which ends the child.
        let _stdin = child.stdin.take();
        assert_eq!(child.wait().unwrap().code(), Some(7));
        let mut child = run(&["sleep", "60"]);
        let began = std::time::Instant::now();
        drop(child.stdin.take());
        child.wait().unwrap();
        assert!(began.elapsed().as_secs() < 30);
    }
}
