//! N-API addon exposing CoC's native capabilities to Node.
//!
//! One module per capability, each registering its own classes and functions:
//! adding a capability means adding a module here and nothing else. Every
//! method that touches the filesystem or scans a large in-memory structure
//! returns a real promise backed by an `AsyncTask`, so the work happens on a
//! libuv worker and the Node event loop is never blocked.
//!
//! The logic lives in `coc-native-core`; everything here is marshalling.

#![deny(clippy::all)]
// `cargo clippy --workspace --all-targets` builds this cdylib as a test crate,
// where the N-API proc macro's exported entry points look unused to rustc.
#![cfg_attr(test, allow(dead_code))]

mod agent_rules;
mod api_core;
mod base;
mod canvas_extension_host;
mod canvas_extensions;
mod canvas_publication;
mod canvas_store;
mod chat_bindings;
mod chat_pads;
mod chat_tools;
mod comments;
mod config_file;
mod connector;
mod cron;
mod delegation;
mod devtunnel;
mod dreams;
mod executor_decisions;
mod executor_policies;
mod forge_ai;
mod forge_git_repo;
mod forge_git_services;
mod forge_queue;
mod forge_skills;
mod forge_utils;
mod git;
mod git_reads;
mod language_server_host;
mod language_server_runtimes;
mod language_servers;
mod live_relays;
mod llm_tool_registry;
mod llm_tools;
mod messaging;
mod messaging_commands;
mod messaging_state;
mod notes_files;
mod notes_roots;
mod notes_sync;
mod plugin_store;
mod plugins;
mod preferences;
mod process_store;
mod pull_requests;
mod queue_scheduler;
mod queue_state;
mod queue_store;
mod ralph;
mod ralph_grilling;
mod ralph_session_store;
mod remote_servers;
mod repo_groups;
mod sandbox_manager;
mod sandboxes;
mod schedules;
mod server_browser;
mod server_git;
mod shared_chat;
mod shared_editor;
mod shared_git;
mod shared_helpers;
mod shared_reference;
mod shared_runtime;
mod sqlite;
mod storage_stores;
mod task;
mod task_files;
mod task_group_store;
mod teams_requests;
mod trigger_store;
mod workspace_execution;
mod workspaces;
mod worktrees;
