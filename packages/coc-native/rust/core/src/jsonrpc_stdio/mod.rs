//! JSON-RPC 2.0 over a child process's stdio, shared by the agent wire
//! protocols ([`crate::acp`], [`crate::codex`], [`crate::copilot`]).
//!
//! - [`wire`]: line or `Content-Length` framing, message classification, raw
//!   JSON member access with `JSON.parse`'s semantics, and
//!   `JSON.stringify`-identical outbound messages, sans IO.
//! - `socket`: a child that listens on a WebSocket instead, for more than one
//!   client.
//! - [`connection`]: the child process: spawn (own process group on Unix, no
//!   window on Windows), a writer thread, request ids and their responses,
//!   peer→client requests, one ordered batched event stream, close-on-exit
//!   with captured stderr, and dispose with a whole-tree kill.
//!
//! A [`Protocol`] supplies what differs: framing, message classification,
//! stderr capture and the close-reason text.

pub mod connection;
mod socket;
pub mod wire;

pub use connection::{
    CallError, Classified, Connection, Event, Protocol, SpawnOptions, StderrCapture,
};
pub use wire::Framing;
