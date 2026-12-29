# Dashboard: Chat

Code is in `packages/coc-dashboard/src/react/features/chat/`. `ChatDetail` hosts one conversation; `ChatListPane` and the Projects sidebar list them.

## Conversation

- History loads one page at a time and merges with the live stream by revision. Server state always wins over local state.
- A turn shows text, tool calls, images, usage and provider. Tool names are normalized across providers before rendering.
- Steering a running turn splits its display, not the turn itself.
- Messages between chats appear as compact rows that link to the other chat.
- Questions (`ask_user`), decisions, checklists and artifacts have their own cards. Drafts survive a reload; sensitive answers are never stored.
- Stopped, failed and usage-limited chats offer the actions that are valid for their saved session.
- Stop in the chat puts the user's waiting messages back in the composer. Cancel from a list, the queue panel, the browser control or a tool sends StopChat's `keep_queued`: they stay waiting in the chat and run after its next turn.
- Side questions stay beside their source. Replying to a text selection adds a removable quote to the main composer and sends a normal follow-up.

Read-only Markdown has one engine, `shared/markdown/`. The Tiptap editor is only for notes. Untrusted text uses the safe flavor.

## List

One grouping engine nests child runs such as Ralph iterations. Pins, folders, read state and archive are stored on the server. A thread's stage (working, waiting on you, ready for review, resolved) comes from one shared rule, so every surface agrees.

## Composer

New-chat, follow-up and review composers share `composerCore` for keys, menus, mentions and paste.

- Selectors: provider, mode (Ask, Autopilot, Ralph), model, effort and style.
- Toolbar controls collapse by composer width from the first paint; effort and style move into More actions before Send can be clipped.
- Attachments: files, images, and context dragged from chats, commits or diffs.
- Suggestions: ghost-text completion (Tab), prompt history (Up and Down at the text edges), slash commands, file and repo mentions, voice dictation.
- Escape stops active voice dictation without dismissing the composer or losing its text; pending transcription finishes normally.
- A send that fails puts the message back in the composer, files included. Retry sends that same message, with its model, effort and key, so one that did arrive is not sent twice. Only a provider picked since then wins; it changes nothing else, not even the key. An uncertain send is never repeated automatically.

Prompt history and completion stay within the workspace. Archived and deleted chats never feed them.

## Review chat

A commit or pull request has one bound chat, shown as a floating lens or side panel. "New chat" clears the binding and keeps the old conversation.
