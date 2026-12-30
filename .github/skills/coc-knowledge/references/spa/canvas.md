# Dashboard: Artifacts and Canvas

Both are saved records linked to a chat. They open in the right panel, in a pop-out, or inline in the transcript.

| Kind | What it is |
|------|------------|
| Artifact | A document the chat produced: Markdown, code, SVG, Excalidraw, HTML or image |
| Kusto canvas | An editable query with a result table and chart |
| Extension canvas | A live page run by a Copilot extension; desktop app only |

Tools create and read them (see [LLM tools](../llm-tools.md)); `FileService` serves them. Records live in the owning workspace, so a thread's artifact belongs to its sandbox and references carry the server and workspace.

## Where an artifact opens

In the Projects view on desktop widths, an artifact opens over the window (`ArtifactPopup`): the chat's artifacts on the left, the chat that made it on the right. `MovableChat` moves the mounted chat into the pop-up, so a half-typed message stays. Phones show the artifact alone, and elsewhere it opens as a right-panel tab.

## Rules

- Every save checks the revision. When the AI writes a newer version while the user has unsaved edits, ask; never overwrite.
- Restoring an old version writes a new one.
- HTML artifacts run in an iframe with `sandbox="allow-scripts"` and no network. Never add `allow-same-origin`. SVG is sanitized before display.
- Resolve the owning server's client once and pass it down.
- Kusto queries run on the owning server with its credentials. An authentication failure is shown, never retried as another identity.

UI code is in [features/canvas](../../../../../packages/coc-dashboard/src/react/features/canvas/AGENTS.md).

## Extension canvases

With `canvasExtensions.enabled` (on by default), CoC runs Copilot canvas extensions from `.github/extensions/` in a repo or `~/.copilot/extensions/`. A chat can also generate one with `extension_canvas`.

- The server (`canvas_extensions*` in coc-native) runs each extension as a separate Node process per conversation and speaks the Copilot SDK protocol to it.
- The page shows in an isolated desktop guest that accepts only saved canvas ids.
- Each message tells the agent which canvases are open in the chat (id, instance and title). `read_canvas` returns the text the page shows now, read from the desktop window that shows it. With no such window, it returns `pageError`.
- Extensions can offer tools, commands and prompts. These follow the chat's tool policy.
- Reload stops only that conversation's extension, then reopens its saved instances.

## File previews

Local file links in a chat open in the panel as read-only source, notes or rendered HTML. The server checks that the path is inside a workspace the chat may read.
