/**
 * Quick Ask: listing, asking, following up and deleting side notes, and the
 * answers that are not kept. What coc-server answers, asks the model (made up
 * by the scripted Copilot CLI, `side-note-answers.cjs`), tells that CLI and
 * stores is kept as snapshots.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatSideNotesManager } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { addChat, ended } from './front-chats';
import { oneAnswer, type ChatMethod } from './front-parity';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

type Loose = Record<string, any>;

const why = rustFrontUnavailable();
const CHAT = 'chat';
const WS = 'ws-notes';
/** Without ids, times and the names of temporary folders. */
const alike = (value: unknown) => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID')
    .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/[^"]*coc-images-\w+(?:[\\/]+)/g, 'IMAGES/')) as Loose;
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const anchor = { selectedText: '  a dangling pointer 😀 ', contextBefore: `${'b'.repeat(500)}😀`, contextAfter: `😀${'a'.repeat(500)}` };

describe.skipIf(why !== undefined)(`Rust front side notes${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let notes: ChatSideNotesManager;
    let logs: string;
    let log: string;
    /** The servers' own temp folder. */
    let temp: string;

    beforeAll(async () => {
        logs = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-side-notes-'));
        log = path.join(logs, 'log');
        temp = path.join(logs, 'temp');
        fs.mkdirSync(temp);
        front = await startWithoutNode(logs, WS, {}, 'copilot:\n  transformTransport: sdk\n', {
            FAKE_COPILOT_ANSWERS: path.join(__dirname, 'side-note-answers.cjs'), SIDE_NOTE_ASKED: log, TMPDIR: temp, TEMP: temp,
        });
        notes = new ChatSideNotesManager(front.dataDir);
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        await store.registerWorkspace({ id: WS, name: 'Notes', rootPath: path.join(logs, 'repo') });
        await addChat(store, CHAT, WS, ended);
    }, 180_000);
    beforeEach(() => {
        useModel(undefined);
        fs.writeFileSync(log, '');
        fs.rmSync(`${log}.open`, { force: true });
    });
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(logs, { recursive: true, force: true });
    });

    function useModel(quickAsk: string | undefined): void {
        fs.writeFileSync(path.join(front.dataDir, 'repos', WS, 'preferences.json'), JSON.stringify(quickAsk ? { defaultModels: { quickAsk } } : {}));
    }

    /** The answer to a request, what the model was asked for it and the notes stored then. */
    async function said(method: ChatMethod, request: object): Promise<{ status: number; body: Loose; asked: Loose[] }> {
        fs.writeFileSync(log, '');
        const { status, body } = await oneAnswer(front.url, method, request);
        const asked = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Loose);
        expect(alike({ status, body, asked, stored: await notes.list(WS, CHAT) })).toMatchSnapshot();
        return { status, body: body as Loose, asked };
    }

    const ask = (sideNote: object, over: object = {}) => said('sendMessage', { chatId: CHAT, workspaceId: WS, sideNote, ...over });
    const quick = (sideNote: object, over: object = {}) => said('sendMessage', { workspaceId: WS, sideNote, ...over });
    const list = (chat: string, workspaceId = WS) => said('listMessages', { chatId: chat, workspaceId, sideNotesOnly: true });

    it('keeps a note, its follow-ups and their limit', async () => {
        const plain = await ask({ turnIndex: 1, anchor });
        expect(plain.body.message).toMatchObject({ role: 'ROLE_SIDE_NOTE', sideNote: { turnIndex: 1, anchor: { selectedText: 'a dangling pointer 😀' } } });
        expect(plain.asked).toHaveLength(1);
        await ask({ turnIndex: 0, anchor: { selectedText: 'ok' } }, { text: '  Why? \n' });
        const ids = (await notes.list(WS, CHAT)).map(note => note.id);
        const reply = (text: string, id?: string) => said('sendMessage', { chatId: CHAT, workspaceId: WS, text, sideNote: { sideNoteId: id ?? ids[0] } });
        for (let turn = 2; turn <= 10; turn++) {expect((await reply(` And ${turn}? `)).status).toBe(200);}
        const full = await reply('One more?');
        expect([full.body.code, full.asked]).toEqual(['resource_exhausted', []]);
        expect((await reply('  ')).body.code).toBe('invalid_argument');
        expect((await reply('Hi', 'gone')).body.code).toBe('not_found');
        for (const chat of [CHAT, 'none', '']) {await list(chat);}
        expect((await list(CHAT)).body.messages).toHaveLength(2);
        for (const workspace of ['', '../x']) {await list(CHAT, workspace);}

        const remove = (id?: string) => said('deleteMessage', { chatId: CHAT, workspaceId: WS, messageId: id ?? ids[0] });
        expect((await remove()).status).toBe(200);
        expect((await notes.list(WS, CHAT)).map(note => note.id)).toEqual([ids[1]]);
        expect((await remove()).status).toBe(404);
        expect((await remove('gone')).status).toBe(404);
    }, 60_000);

    it('refuses other questions', async () => {
        for (const [sideNote, over] of [
            [{ turnIndex: -1, anchor }], [{ anchor: { selectedText: ' x ' } }], [{}], [{ anchor: { selectedText: '😀' } }],
            [{ anchor }, { workspaceId: '' }], [{ anchor }, { workspaceId: 'a/b' }], [{ anchor }, { workspaceId: 'elsewhere' }], [{ anchor }, { chatId: 'none' }],
            [{ sideNoteId: 'x' }, { text: 'Hi', workspaceId: '..' }],
        ] as [object, object?][]) {await ask(sideNote, over);}
        for (const text of ['NO ANSWER', 'EMPTY ANSWER']) {
            await ask({ anchor }, { text });
            await quick({ anchor }, { text });
            await quick({ image: PNG }, { text });
        }
    }, 60_000);

    it('answers without a chat', async () => {
        const history = Array.from({ length: 12 }, (_, at) => ({ question: at % 2 ? ` Q${at} ` : undefined, answer: at === 5 ? '  ' : `A${at}` }));
        const shown = await quick({ anchor, history }, { text: ' Why? ' });
        expect(shown.body.message.sideNote.question).toBe(' Why? ');
        expect(shown.asked[0].prompt).not.toContain('A0');
        await quick({ anchor }, { text: ' ' });
        const seen = await quick({ image: PNG, anchor: { contextBefore: 'x', contextAfter: 'y' } }, { text: 'What?' });
        expect(seen.body.message.sideNote.usedVision).toBe(true);
        expect(seen.asked[0].images).toEqual([{ displayName: 'region-0.png', bytes: 'iVBORw0KGgo=' }]);
        for (const image of ['nope', 'data:image/svg+xml;base64,aGk=', `data:image/png;base64,${'A'.repeat(15 * 1024 * 1024)}`]) {await quick({ image });}
        expect(fs.readdirSync(temp).filter(name => name.startsWith('coc-images-'))).toEqual([]);
    }, 60_000);

    it.each(['gpt-chosen', 'gone-model'])('asks the repo model %s', async model => {
        useModel(model);
        const { body, asked } = await ask({ anchor });
        // The CLI does not have the other one.
        if (model === 'gone-model') {
            expect(asked).toEqual([]);
        } else {
            expect([body.message.sideNote.model, asked.map(({ model: used }) => used as string)]).toEqual([model, [model]]);
        }
        await quick({ anchor });
        await quick({ image: PNG });
    }, 60_000);

    it('does not bring back a note that is deleted while its follow-up is answered', async () => {
        const { body } = await oneAnswer(front.url, 'sendMessage', { chatId: CHAT, workspaceId: WS, sideNote: { anchor } }) as { body: Loose };
        const id = body.message.id as string;
        const reply = oneAnswer(front.url, 'sendMessage', { chatId: CHAT, workspaceId: WS, text: 'GATE', sideNote: { sideNoteId: id } });
        await vi.waitFor(() => expect(fs.readFileSync(log, 'utf8')).toContain('GATE'), { timeout: 20_000 });
        await oneAnswer(front.url, 'deleteMessage', { chatId: CHAT, workspaceId: WS, messageId: id });
        fs.writeFileSync(`${log}.open`, '');
        expect(await reply).toMatchObject({ status: 404, body: { message: 'Side-note not found' } });
        expect((await notes.list(WS, CHAT)).some(note => note.id === id)).toBe(false);
    }, 60_000);
});

describe.skipIf(why !== undefined).each(['sdk', 'direct'])('Rust front side notes that coc-server asks Copilot for, transport %s', transport => {
    let front: RustFront;
    let logs: string;
    const log = () => path.join(logs, 'log');

    beforeAll(async () => {
        logs = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-side-notes-'));
        front = await startWithoutNode(logs, WS, {}, `copilot:\n  transformTransport: ${transport}\n`, {
            // Signed in nowhere, so nothing goes to the network.
            COPILOT_HOME: path.join(logs, 'copilot'), COPILOT_GITHUB_TOKEN: '', FAKE_COPILOT_LOG: log(), FAKE_COPILOT_LAST_LINE: '',
        });
    }, 180_000);
    afterAll(async () => {
        await front?.close();
        fs.rmSync(logs, { recursive: true, force: true });
    });

    /** The answer, and what the CLI got for it. */
    async function said(quickAsk: string | undefined, request: object): Promise<{ status: number; body: Loose; told: Loose[] }> {
        fs.writeFileSync(path.join(front.dataDir, 'repos', WS, 'preferences.json'), JSON.stringify(quickAsk ? { defaultModels: { quickAsk } } : {}));
        fs.writeFileSync(log(), '');
        const { status, body } = await oneAnswer(front.url, 'sendMessage', { workspaceId: WS, ...request });
        const told = fs.readFileSync(log(), 'utf8').split('\n').filter(Boolean).map(line => alike(JSON.parse(line)))
            // How a client says hello has its own tests, and it says goodbye when it likes.
            .filter(({ method }) => ['session.create', 'session.send', 'session.model.switchTo'].includes(method as string));
        expect({ status, body: alike(body), told }).toMatchSnapshot();
        return { status, body: body as Loose, told };
    }
    const sent = (told: Loose[]) => told.filter(({ method }) => method === 'session.send').map(({ params }) => params as Loose);

    it.each([undefined, ' gpt-chosen ', 'claude-chosen', 'gone-model'])('asks about text with the repo model %s', async model => {
        const { status, body, told } = await said(model, { sideNote: { anchor }, text: 'Why?' });
        if (transport === 'direct') {
            // Asked once more with the default model, which gets as far as the missing sign-in.
            expect([status === 200, body.message, told]).toEqual([false, 'Selected Copilot credential could not be read.', []]);
            return;
        }
        expect(sent(told)[0].prompt).toContain('Question: Why?');
        if (model !== 'gone-model') {
            expect(status).toBe(200);
            expect(JSON.stringify(told)).toContain(model?.trim() ?? 'gpt-6-luna');
        }
    }, 60_000);

    it.each([undefined, 'gpt-chosen'])('asks about a picture with the repo model %s', async model => {
        const { status, body, told } = await said(model, { sideNote: { image: PNG }, text: 'What?' });
        expect([status, body.message.sideNote.usedVision]).toEqual([200, true]);
        expect(sent(told)[0].attachments).toMatchObject([{ type: 'file', displayName: 'region-0.png' }]);
    }, 60_000);
});
