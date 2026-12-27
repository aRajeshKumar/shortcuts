//! The rules for CoC's Teams connection that `coc-server` links: requests to
//! Graph and Teams chat, live message frames, credentials and notification
//! timing. They do no I/O.

#![deny(clippy::all)]

pub mod credentials;
pub mod graph_images;
pub mod graph_policy;
pub mod graph_request;
pub mod ic3_client;
pub mod ic3_policy;
pub mod notification_scheduler;
pub mod trouter_rules;
