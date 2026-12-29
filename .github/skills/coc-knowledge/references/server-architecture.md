# Server Architecture

`coc-server` (`packages/coc-native/rust/server`) is one Rust program: the server that runs AI chats and queued work and serves the API and the dashboard, and every `coc` command. The desktop app starts it, and so does the `coc` command of `packages/coc`. Rules that need no server state are in `packages/coc-native/rust/core`.

## Core concepts

| Concept | Meaning |
|---------|---------|
| Process | One conversation or run, with its turns; the API calls it a chat |
| Workspace | A registered repo folder, or a virtual one: Global, My Work, a project, a sandbox |
| Project | A repo group with its own instructions, files, chats and settings |
| Orchestrator | A project's one read-only chat, which delegates work with `send_message` |
| Thread | A project chat that does work, normally in a sandbox |
| Sandbox | An isolated set of worktrees, exposed as hidden workspace `sandbox-<id>` |
| Queue task | One admitted turn or job, run by a per-workspace executor |

## Modules (`rust/server/src/`)

| Area | Files |
|------|-------|
| API | `services/` (one file or more per Connect service), `live.rs`, `page_sockets.rs`, `own_pages.rs` |
| Chat execution | `task_queues.rs`, `turn_*.rs`, `*_turns.rs`, `chat_delivery.rs`, `agent_tools*` |
| Projects and repos | `own_project*.rs`, `sandbox*.rs`, `services/git_*.rs`, `thread_*.rs` |
| Automation | `schedule_runs.rs`, `chat_timers.rs`, `pr_watches.rs`, `own_ralph.rs`, `turn_goal.rs`, `dreams.rs` |
| Content | `own_canvases*`, `canvas_extensions*`, `kusto/`, `notes_sync.rs`, `services/file_*.rs` |
| Extensions | `own_skills*`, `mcp_sign_ins*`, `language_servers.rs` |
| Connections | `accounts*`, `remote_servers*`, `peer_*.rs`, `messaging*`, `teams_*`, `whatsapp_*`, `voice.rs`, `terminals.rs`, `phone_ports.rs` |
| Platform | `command_line*`, `own_start.rs`, `own_stop*`, `settings.rs`, `chat_database*`, `server_logs.rs` |

## Life of a chat turn

1. An RPC, tool, schedule or connector admits a task to the workspace's queue. Each workspace has its own queue, so one paused or busy repo never blocks another. Chat creation saves the conversation before answering; messages sent before dispatch wait behind its first turn.
2. The executor builds the turn: tools, system message, model and effort, working directory. First turns and follow-ups share this path.
3. The [agent provider](sdk-wrapper.md) runs it in a fresh or resumed session. Output streams to the store and to subscribed clients.
4. The turn settles: usage, title, notifications, pending follow-ups, and any report to a parent chat.

Startup restores queues in a stopped state and starts them only after all services are wired and HTTP is listening.

## Rules

- **Model choice:** task or turn override, then the repo's per-mode default, the repo default, then the provider default.
- **Provider switch:** a session id never reaches another provider. Switching starts a new session with a bounded handoff from CoC's own transcript.
- **Question answers:** replies match both the batch and question IDs. A delivered answer prefix belongs to its claiming task; only a retry of that task may replay it. Later tasks take only newer answers.
- **Sandbox paths** must resolve inside that sandbox. A missing record, repo or branch blocks the turn instead of falling back to another folder.

## Projects, threads and sandboxes

- The orchestrator is read-only by tool removal, not only by instruction.
- `send_message` starts or continues a thread; the result returns to the orchestrator as a message. Delivery is recorded durably so a restart neither loses nor repeats it.
- Sandboxes are made and kept by `sandboxes::engine` in `coc-native`. Work that is not on a remote is never deleted: idle sandboxes holding work are parked with their branches kept.
- On Windows, `sandboxes.wslEnabled` puts new sandboxes in a WSL distribution (`sandboxes::wsl` in `coc-native`). The server keeps `\\wsl$` paths; Git, setup and deletes run in the distribution, and so do the agents of those sandboxes, see [agent providers](sdk-wrapper.md).
- A project can run its threads on another registered CoC server that hosts sandboxes (`sandboxes.hostEnabled`); see [remote servers](remote-servers.md).
- Servers send each other work and results as events on the peer channel (`peer_links.rs`). An event is kept across restarts for 24 hours and its handler is safe to run twice; a server too old for one gives an error that says to update it.
- Saved environments hold setup commands and variables. Secret values stay on their server; reads return names only.

## Messaging

CoC connects Microsoft Teams and WhatsApp to chats. The native SDK owns the connections; CoC owns binding a group or thread to a workspace, commands, question relay and answer delivery. The Messages view (`MessagingService`) also reads and writes the person's own Teams chats and one account each of Slack and Telegram (`account_chats/`: `networks.rs` holds what differs between the networks). Their conversation and team ids start with `slack/` or `telegram/`. No agent gets these chats: Telegram's terms forbid it.

- Sends are account-pinned and receipted. An uncertain send is never retried, and never falls back to another backend or account.
- Admission rechecks workspace ownership and authorization before anything runs.
- Logs and status carry no message content, identities or tokens.

## Data

Everything lives under the data directory (default `~/.coc`):

| Path | Holds |
|------|-------|
| `config.yaml` | Server settings; precedence is CLI, then file, then defaults |
| `processes.db` | Chats, workspaces, queue, schedules, comments, small records ([process store](process-store.md)) |
| `repos/<workspaceId>/` | Per-workspace files: preferences, notes, artifacts, Ralph journals, attachments |
| `skills/`, `plugins/` | Installed extensions |

State shared by clones of one upstream repo is keyed by canonical origin id (`coc-shared`), while a concrete workspace still selects the checkout and queue.
