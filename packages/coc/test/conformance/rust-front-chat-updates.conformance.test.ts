/**
 * What a change of a chat's record answers, stores and tells the open pages.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ChatLayout, createRepoGroup } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { onAnyMachine } from './answer-log';
import { CHATS, addChat, ended, iso, reply, type Loose } from './front-chats';
import { oneAnswer, type ChatMethod } from './front-parity';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();
const REFUSED = { id: 'dec_2', kind: 'not-authorized', question: 'No', options: [], recommended: 0, state: 'open', createdAt: iso(5) };

describe.skipIf(why !== undefined)(`Rust front chat changes${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let project: string;
    let folder: string;
    let page: WebSocket;
    const events: Loose[] = [];
    let made = 0;
    let marker: string;
    let marks = 0;

    beforeAll(async () => {
        front = await startRustFront('127.0.0.1');
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        project = (await createRepoGroup(front.dataDir, store, { name: 'P', members: [] })).id;
        folder = new ChatLayout(store.getDatabase()).createFolder(project, { name: 'F' }).id;
        marker = await addChat(store, 'marker', project, ended);
        page = new WebSocket(`${front.url.replace('http', 'ws')}/ws`);
        page.on('message', data => { events.push(JSON.parse(String(data)) as Loose); });
        await new Promise((resolve, reject) => { page.once('open', resolve); page.once('error', reject); });
    }, 180_000);
    afterAll(async () => {
        page?.close();
        store?.close();
        await front?.close();
    });

    /** Without the chat's own id and with every time of now as one word. */
    const plain = (value: unknown, id: string) => JSON.parse(JSON.stringify(value ?? null)
        .replaceAll(id, 'ID').replace(/"20(?!26-01-02)\d\d-\d\d-\d\dT[\d:.]+Z"/g, '"NOW"')) as unknown;

    /** Until the page has heard everything so far: updates come in order, so a later one is the last. */
    async function heard(): Promise<void> {
        const before = events.length;
        await oneAnswer(front.url, 'updateChat', { chat: { id: marker, title: `Mark ${++marks}` }, updateMask: 'title' });
        await vi.waitFor(() => expect(JSON.stringify(events.slice(before))).toContain('"marker"'), { timeout: 10_000, interval: 5 });
    }

    /** Make the changes to a chat; what came of them is as recorded. */
    async function recorded(chat: Loose, changes: { method?: ChatMethod; request: (id: string) => object }[]): Promise<Loose> {
        const id = await addChat(store, `chat-${++made}-changed`, project, chat);
        const answers = [];
        const pages: Loose[] = [];
        for (const { method = 'updateChat', request } of changes) {
            events.length = 0;
            answers.push(await oneAnswer(front.url, method, request(id)));
            await heard();
            pages.push(...events.filter(event => JSON.stringify(event).includes(id)));
        }
        const seen = JSON.parse(JSON.stringify(plain({ answers, record: await store.getProcess(id), seen: store.getSeenMap(project)[id], pages }, id))
            .replaceAll(project, 'PROJECT').replaceAll(folder, 'FOLDER')) as Loose;
        expect(onAnyMachine(seen)).toMatchSnapshot();
        return seen;
    }
    const change = (updateMask: string, fields: Loose = {}) => ({ request: (id: string) => ({ chat: { id, ...fields }, updateMask }) });

    it.each(Object.keys(CHATS))('makes changes to a chat: %s', async name => {
        await recorded(CHATS[name], [
            change('title,pinned', { title: '  Mine  ', pinned: true }), change('archived', { archived: true }), change('pinned', { pinned: true }), change('unread'),
            change('unread', { unread: true }), change('state', { state: 'CHAT_STATE_DONE' }), change('state', { state: 'CHAT_STATE_IDLE' }),
            change('title,pinned,archived', { archived: true }), change('archived'),
        ]);
    }, 60_000);

    it('tells the open pages about a rename and an archive, not about a pin', async () => {
        const named = await recorded(ended, [change('title', { title: 'New' }), change('archived', { archived: true })]);
        expect(named.pages).toEqual([expect.objectContaining({ type: 'process-updated' }), expect.objectContaining({ type: 'process-updated' })]);
        expect((await recorded(ended, [change('pinned', { pinned: true })])).pages).toEqual([]);
    });

    it('files a chat in a folder and takes it out', async () => {
        const { answers } = await recorded(ended, [change('folderId', { folderId: folder }), change('folderId')]) as { answers: { body: { chat: Loose } }[] };
        expect(answers.map(({ body }) => body.chat.folderId)).toEqual(['FOLDER', undefined]);
    });

    it('closes a refused push when the chat is resolved', async () => {
        const { record } = await recorded({ ...ended, decisions: [REFUSED, { ...REFUSED, id: 'dec_3', kind: undefined }] }, [change('state', { state: 'CHAT_STATE_DONE' })]) as { record: Loose };
        expect(record.decisions).toMatchObject([{ state: 'closed', settledAt: 'NOW' }, { state: 'open' }]);
    });

    it('refuses changes', async () => {
        const { answers } = await recorded(ended, [
            change('title', { title: 'x'.repeat(81) }), change('state', { state: 'CHAT_STATE_FAILED' }), change('folderId', { folderId: 'none' }),
            { request: () => ({ updateMask: 'title' }) },
        ]) as { answers: { status: number }[] };
        expect(answers.map(({ status }) => status)).toEqual([400, 400, 404, 400]);
    });

    it('keeps nothing of a refused change', async () => {
        const id = await addChat(store, 'whole', project, ended);
        expect(await oneAnswer(front.url, 'updateChat', { chat: { id, title: 'New', folderId: 'none' }, updateMask: 'title,folderId' })).toMatchObject({ status: 404 });
        expect((await store.getProcess(id))?.customTitle).toBeUndefined();
    });

    it('makes the other changes too', async () => {
        await recorded(ended, [
            change('metadata', { metadata: { a: 1 } }), change('title,metadata', { title: 'x', metadata: { a: 1 } }), change('autoCompact', { autoCompact: { enabled: true, thresholdTokens: '50000' } }),
            change('nothing'), { request: () => ({ chat: { id: 'none' }, updateMask: 'title' }) },
        ]);
    });

    it('marks messages', async () => {
        const mark = (updateMask: string, fields: Loose = {}) => ({ method: 'updateMessage' as const, request: (chatId: string) => ({ message: { chatId, id: 't1.2', ...fields }, updateMask }) });
        await recorded({ ...ended, conversationTurns: [reply({ content: 'Yes' })] }, [
            mark('pinned', { pinned: true }), mark('archived', { archived: true }), mark('pinned,archived', { pinned: true, archived: true }), mark('pinned'), mark('archived'),
            mark('pinned', { id: 't9' }), mark('pinned', { id: 'x' }), mark('pinned', { chatId: 'none' }), mark(''),
        ]);
    });
});
