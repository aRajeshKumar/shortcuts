# packages/coc

The `coc` command, which starts `coc-server` (`packages/coc-native/rust/server`, the CoC server and all other commands), the browser control that the desktop app uses (`src/browser-control`), and the server's tests from outside (`test/conformance`, `test/e2e`). `resources/` holds the skills CoC ships. The rules below are those of the server. Follow the [root guidance](../../AGENTS.md) and read the matching [coc-knowledge](../../.github/skills/coc-knowledge/SKILL.md) page before editing. This file lists rules that are easy to break.

## Ownership and routing

- Support several workspaces and several servers in every feature.
- The storage origin (shared by clones) and the execution workspace (checkout and queue) are different things.
- Never let a call for a remote or unresolved owner fall through to local data.
- Store per-workspace files under `<dataDir>/repos/<workspaceId>`, and small records in the `documents` table (`store::documents`). Register new persisted data in core's `storage_snapshot`.
- Results sent to another server or chat carry no local paths, URLs or credentials.

## Chat execution

- Fresh session per turn. No session cache and no `sendFollowUp`; see [agent providers](../../.github/skills/coc-knowledge/references/sdk-wrapper.md).
- A follow-up keeps the chat's mode unless told otherwise. Never default it to Ask.
- Restored queues stay stopped until wiring and listening finish.
- Chat creation saves the conversation before answering; early messages wait behind its first turn. Waiting chats show their admitted prompt until execution prepares that turn.
- A sandbox chat prepares its workspace at admission and again before dispatch.
- One-off background AI calls go through `one_shot.rs`, with permissions denied and no MCP.

## Projects and delegation

- The orchestrator is read-only and starts work only in project-owned sandboxes. It never falls back to the user's checkout.
- Threads cannot start threads. They message the project chat or another thread.
- Record a delegated job before it runs. The first final result wins, and child output cannot change where it is delivered.
- A message to a project on another server, and its reply, go over the peer channel (`peer_links.rs`, `own_peers.rs`). An older server gives an error that says to update it.
- Only messages between projects are delivered from the job ledger. Rows of removed features (Sentinel hand-offs, delegated Ralph runs) in older ledgers are left as they are.

## Tools

- Register the same tools in every mode and gate them at call time.
- Unattended runs get no questions, and approval requests are denied.
- `ask_user` posts and returns; the answer wakes the chat.
- Never replay a write, query or send whose outcome is unknown.

## Settings

Declare a setting once in the [registry](../../.github/skills/coc-knowledge/references/admin-config.md). New experimental flags default to off and gate the server, tools and UI together.

## Security

- Lists, logs and status never expose tokens, environment values, headers or full arguments.
- Use the account selected for the repo or connection. Missing credentials are an error, not a reason to try another identity.
- Only a missing `accounts.json` means "no accounts". While it is damaged or unreadable, account and credential operations fail, nothing rewrites it, and agents' Git gets CoC's credential helper for every host so it can't use the machine's credentials. The server still starts.
- Connected accounts' GitHub tokens live in auth-sdk's token store, which renews them. Ask it for each use, never cache a token or read `accounts-secrets.json`. Tests set `COC_SECRET_STORE=file` so they never touch a real keychain.
- Serve files only from inside an allowed root, checked after resolving links.
- Messaging sends are account-pinned. The compliance check blocks when it cannot decide.
- Browser control needs its setting, an active turn and site approval. Reviewed demos never allow input.
- The server browser (`server_browser`) is off by default. It opens only loopback pages, in a separate context per chat with a temporary profile, and never downloads a browser. A chat's own app (`browserControl.appPreviewEnabled`, off by default) runs only in the chat's checkout, for writing chats only, and must stop with its chat. While a user comments on a page, the agent cannot use that page. While a person has taken a chat's pages over, its agent's commands wait (`control.rs`), and it must look at a page before it acts again. A sign-in shared from the desktop browser (`browserControl.shareSignInEnabled`, off by default) lives in its own context, known only to viewers that hold its key. Never expose that context to the `browser` tool, and never put cookie values in chats, logs, errors or storage. Outside websites (`browserControl.outsideSitesEnabled`, off by default) are for people only: they run in a second Chromium that the `browser` tool has no way to, and everything it does goes through `public_proxy.rs`, which reaches public addresses only. Never open one in the first Chromium, and never let the second reach this machine or its networks.

## Sentinel

Sentinel mode is retired: stored chats open as Ask. Leave its old tables untouched and add nothing to it.

## Build and test

```bash
npm run build -w packages/coc
npm run test:run -w packages/coc -- test/conformance/<name>.conformance.test.ts
```

Show a change to the dashboard with real pictures of it, at the size and theme that matter:

```bash
npm ci --ignore-scripts && npx playwright install chromium   # once per checkout
npm run screenshots -- --size desktop,phone --theme light,dark 'repos/{project}'
```

It runs this checkout's dashboard on a CoC of its own with sample data, so it needs no Rust build and never touches a running CoC. To open a menu or add other data first, pass `--script`; [screenshots.mjs](scripts/screenshots.mjs) says what a script gets. A change to the server needs its own build (`npm run build:coc-server -w packages/coc-native`).

`test:run` runs once; `test` watches. Tests read built output of other packages, so rebuild those first. Keep scripts cross-platform.
