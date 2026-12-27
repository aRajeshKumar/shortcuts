# Dashboard: Notes

Notes are Markdown files in a workspace's managed folder, in folders the user adds, or in task folders. `features/notes/` has the browser and editor; the server owns path checks.

## Editor

The rich editor comes from the external Tiptap packages, which own the editor, Markdown codec and embeds. CoC adds links, comments, side questions and saving. Keep all `@tiptap/*` versions aligned, and change shared editor behavior upstream.

- Loading a note must not mark it as edited.
- Saves carry the last known revision. A conflict offers both versions.
- Closing or switching waits for the pending save and keeps the text if it fails.
- Saved links to plans use absolute paths with forward slashes in angle brackets.

## Notes chat

A note, a folder or the whole workspace can have one bound chat. Moving or renaming the note keeps the binding. Selecting another note changes only the context of the next message.

## Sync

My Work notes can sync with a user-supplied Git remote. The server (`notes_sync.rs` in coc-native) keeps a mirror clone and runs ordered ticks. The order protects against data loss: a baseline is checked before local files are copied into the mirror, the first reconcile deletes nothing on either side, a baseline is recorded only after its push landed, and a note written during a tick survives the copy back. Failed ticks back off, and conflicts are resolved by AI with a simple fallback and an audit record.

Task files and their comments use the same editor and the shared comment service.
