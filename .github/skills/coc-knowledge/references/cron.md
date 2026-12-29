# Automation: Crons, Wakeups, Schedules and Triggers

| Kind | What it does | Code (`packages/coc-native/rust/server/src/`) |
|------|--------------|------|
| Cron | Sends a follow-up to one chat at a fixed interval | `chat_timers.rs` |
| Wakeup | Sends one delayed follow-up to a chat | `chat_timers.rs` |
| Schedule | Starts a chat, script or Ralph run on a cron expression, repo event or external call | `schedule_runs.rs`, `repo_events.rs` |
| Trigger | Watches a pull request and wakes the chat that owns it to fix CI or conflicts, or when it merges | `pr_watches.rs`, `watch_checks.rs` |
| Goal loop | `/goal <condition>` keeps one turn going in rounds until a separate check says the condition holds | `goal/` |

`AutomationService` serves schedules, crons and triggers. Chats create crons and wakeups with the `cron` and `scheduleWakeup` tools, gated by `cron.enabled` (on by default).

## Behavior

- Entries persist in SQLite and are re-armed after a restart. Each chat has one pending user wakeup; scheduling another replaces it, including a wakeup message already waiting behind a running turn. An overdue wakeup fires once. Timers that are due together (those overdue at the start) hand their messages over earliest due first, each holding that order until the chat has its message, for 2 s at most (`timer_lane.rs`). A message reaches its chat exactly once across restarts (`chat_delivery.rs`).
- A trigger reads the pull request itself and writes the fix request to the chat. After every turn the server also binds the pull requests that the chat opened, and arms auto-fix for a project thread's (`services/opened_pull_requests.rs`).
- A cron tick is skipped while its chat is running. The cron pauses when the chat failed or was cancelled, or after repeated failures.
- Crons expire after three days by default and are capped per server.
- Repo schedules are YAML files in `.github/schedules/`; personal ones live in the data directory. Each run is recorded.
- Project threads get pull request auto-fix by default. Turning it off for a pull request sticks.
- A provider usage limit pauses the chat and, if enabled, retries when the limit resets.
