/**
 * The chat tools and chat layout wrappers over the real addon; the rules
 * themselves are replayed in `rust/core/tests/chat_tools.rs`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    chatImageAttachments, chatImageIdsBlock, ChatLayout, ChatLayoutError, ChatSideNotesManager,
    initializeProcessDatabase, NativeDatabase,
} from '../src';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

let dir: string;
let db: NativeDatabase | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'coc-chat-tools-')); });
afterEach(() => {
    db?.close();
    db = undefined;
    rmSync(dir, { recursive: true, force: true });
});

/** A process database with its schema. */
function openDatabase(): NativeDatabase {
    db = new NativeDatabase(join(dir, 'processes.db'));
    initializeProcessDatabase(db);
    return db;
}

describe('side notes', () => {
    it('adds, follows up and deletes a note on disk', async () => {
        const notes = new ChatSideNotesManager(dir);
        const anchor = { selectedText: 'x', contextBefore: '', contextAfter: '', fingerprint: 'f' };
        const note = await notes.add('ws', 'chat', { turnIndex: 1, anchor, question: undefined, answer: 'a', label: 'x' });
        expect(note).toMatchObject({ processId: 'chat', anchor, answer: 'a' });
        expect(await notes.appendTurn('ws', 'chat', 'missing', { answer: 'b' })).toBeNull();
        expect((await notes.appendTurn('ws', 'chat', note.id, { question: 'q', answer: 'b' }))!.turns).toHaveLength(2);
        expect(await notes.list('ws', 'chat')).toHaveLength(1);
        expect(await notes.delete('ws', 'chat', note.id)).toBe(true);
        expect(await notes.list('ws', 'chat')).toEqual([]);
    });
});

describe('chat images', () => {
    it('hands out the images behind the ids it named, skipping values that are not text', () => {
        const id = /img_[0-9a-f]{10}/.exec(chatImageIdsBlock([42, PNG]))![0];
        expect(chatImageAttachments([id], [42, PNG])).toEqual({ attachments: [{ name: `${id}.png`, mimeType: 'image/png', size: expect.any(Number), dataUrl: PNG }] });
        expect(chatImageAttachments([id, 'img_0000000000'], [PNG])).toEqual({ error: expect.stringContaining('img_0000000000') });
    });
});

describe('ChatLayout', () => {
    it('files and pins groups, and refuses with a status', () => {
        const layout = new ChatLayout(openDatabase());
        const folder = layout.createFolder('ws', { name: ' Auth ' });
        expect(folder).toMatchObject({ id: expect.stringMatching(/^folder-/), name: 'Auth' });
        expect(layout.updateFolder('ws', folder.id, { color: 'green' })).toMatchObject({ name: 'Auth', color: 'green' });
        layout.fileGroup('ws', 'ralph-session', 'r:1', folder.id);
        expect(layout.pinGroup('ws', 'ralph-session', 'r:1', true)).toMatchObject({ folderId: folder.id, pinnedAt: expect.any(String) });
        expect(layout.setPinOrder('ws', [{ id: 'no-such-chat' }, { type: 'ralph-session', id: 'r:1' }])).toMatchObject({ chats: [], groups: [{ groupId: 'r:1' }] });
        expect(layout.folderOf('ws', 'chat')).toBeUndefined();
        expect(layout.deleteFolder('ws', folder.id)).toMatchObject({ chats: [], groups: [{ groupId: 'r:1' }] });

        const refusal = (run: () => unknown) => {
            try { run(); } catch (error) { return error instanceof ChatLayoutError ? error.status : error; }
            return undefined;
        };
        expect(refusal(() => layout.createFolder('ws', { name: '  ' }))).toBe(400);
        expect(refusal(() => layout.deleteFolder('ws', folder.id))).toBe(404);
        expect(refusal(() => layout.setPinOrder('ws', Array.from({ length: 501 }, (_, i) => ({ id: `c${i}` }))))).toBe(400);
    });
});
