/**
 * Ask AI and `ResolveComments`: what they answer, what they ask of a made-up
 * AI model, what they put in the queue, which is paused, and what they store.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatService, CommentService, createCocClient, createCocTransport, encodeCommentId } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { CanvasStore } from '../helpers/stores/canvas-store';
import { addChat, ended } from './front-chats';
import { oneServiceAnswer } from './front-parity';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const WS = 'ws-comment-ai';
type Loose = Record<string, any>;

const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64')}`;
const place = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 9 };
const page = { url: 'http://localhost:5173/', title: 'T', viewport: { width: 8, height: 6, devicePixelRatio: 1 } };

/** The made-up model, for the fake Copilot CLI: notes each prompt in `prompts`. */
const MODEL = `
module.exports = async prompt => {
    require('fs').appendFileSync(require('path').join(__dirname, 'prompts'), JSON.stringify({ prompt }) + '\\n');
    if (prompt.includes('NO MODEL')) {process.exit(1);}
    if (prompt.includes('NO ANSWER')) {return { error: 'The model said no' };}
    return { text: prompt.includes('EMPTY ANSWER') ? '' : 'Because "so" \\u2028 😀' };
};
`;

/** A path in JSON text through a temporary folder: which one, and what follows it. */
const TEMP_PATH = /(?:[A-Za-z]:)?(?:(?:\/|\\\\)[\w.~+-]+)*(?:\/|\\\\)coc-(attach|comment-ai)-[\w-]+((?:(?:\/|\\\\)[\w.-]+)*)/g;

describe.skipIf(why !== undefined)(`Rust front comments and the AI${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let canvases: CanvasStore;
    let logs: string;

    beforeAll(async () => {
        logs = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-comment-ai-')));
        fs.writeFileSync(path.join(logs, 'prompts'), '');
        fs.writeFileSync(path.join(logs, 'model.cjs'), MODEL);
        front = await startWithoutNode(logs, WS, {}, 'copilot:\n  transformTransport: sdk\n', { FAKE_COPILOT_ANSWERS: path.join(logs, 'model.cjs'), FAKE_COPILOT_LAST_LINE: '' });
        canvases = new CanvasStore(front.dataDir);
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        const rootPath = path.join(front.dataDir, 'checkout');
        fs.mkdirSync(rootPath);
        await store.registerWorkspace({ id: WS, name: 'Comments', rootPath });
        await addChat(store, 'new-1', WS, ended);
        await createCocClient(ChatService, createCocTransport({ baseUrl: front.url })).updateQueue({ repoId: WS, controls: { paused: true }, updateMask: { paths: ['paused'] } });
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(logs, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    /** The tasks put in the queue since the last call. */
    const known = new Set<string>();
    function queued(): string[] {
        const tasks = store.getDatabase().prepare('SELECT id, type, priority, display_name, process_id, payload, config FROM queue_tasks ORDER BY created_at, rowid').all() as Loose[];
        return tasks.filter(({ id }) => !known.has(id) && known.add(id)).map(({ type, priority, display_name: name, process_id: chat, payload, config }) => JSON.stringify({ queued: { type, priority, name, chat, payload: JSON.parse(payload), config: JSON.parse(config) } }));
    }

    /** Run `steps`; what came of each call is as recorded. */
    async function recorded(kind: string, key: (n: number) => string | undefined, steps: (call: (method: string, request: object) => Promise<Loose>, target: Loose) => Promise<void>): Promise<string[]> {
        const file = path.join(logs, 'prompts'), log: string[] = [];
        const target = { repoId: WS, kind, key: key(1) };
        const call = async (method: string, request: object): Promise<Loose> => {
            fs.writeFileSync(file, '');
            const { status, body } = await oneServiceAnswer(front.url, CommentService, method, JSON.parse(JSON.stringify(request).replaceAll('NEW', 'new-1')));
            // An empty answer does not show who sent it.
            const seen = new Map<string, string>();
            const text = `${method} ${JSON.stringify(request)}\n${status} ${JSON.stringify(body)}\n${fs.readFileSync(file, 'utf8')}${queued().join('\n')}`
                .replace(/"([A-Za-z0-9_-]{60,})"/g, (all, value: string) => /^[0-9a-f]{64}$/.test(value) ? all : Buffer.from(value, 'base64url').toString())
                .replaceAll(target.key ?? '\0', 'KEY').replaceAll('new-1', 'NEW')
                .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/g, id => seen.get(id) ?? (seen.set(id, `#${seen.size}`), seen.get(id)!))
                .replace(/\b\d{13}-[a-z0-9]{5,8}\b/g, 'TASK')
                .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'TIME')
                // A folder of this run's own, whose path each system writes its own way.
                .replace(TEMP_PATH, (_all, name: string, rest: string) => `${name === 'attach' ? 'TEMP' : 'DATA'}${rest.replace(/\\+/g, '/')}`);
            log.push(text.split('\n').map(line => (line.length > 2000 ? `${line.slice(0, 1200)}... ${line.length} characters, ${createHash('sha256').update(line).digest('hex')}` : line)).join('\n'));
            return body as Loose;
        };
        await steps(call, target);
        expect(log).toMatchSnapshot();
        return log;
    }

    const selection = { ...place, diffLineStart: 1, diffLineEnd: 1, side: 'added' };
    const context = { repositoryId: 'r', filePath: 'src/NEW.ts', oldRef: 'main', newRef: 'NEW' };
    const KINDS: Record<string, { key: (n: number) => string | undefined; data: Loose; resolve: Loose }> = {
        file: { key: n => `plans/new-${n}.md`, data: { filePath: 'plans/NEW.md' }, resolve: { documentContent: '# Doc\nx' } },
        diff: { key: () => undefined, data: { context }, resolve: { oldRef: 'main', newRef: 'NEW' } },
        note: { key: n => `plans/new-${n}.md`, data: { anchor: { quotedText: 'x', prefix: '', suffix: '' } }, resolve: { documentContent: '# Doc\nx 😀' } },
        artifact: { key: n => canvases.createCanvas({ workspaceId: WS, title: `Art ${n}`, content: 'x' }).id, data: {}, resolve: {} },
    };

    it.each(Object.entries(KINDS))('ask the AI about %s comments', async (kind, { key, data }) => {
        const log = await recorded(kind, key, async (call, target) => {
            const create = async (comment: string) => (await call('createComment', { target, data: { selection, selectedText: 'x "y"', comment, ...data } })).comment.id as string;
            const parentId = await create('Why?');
            const ask = (own: Loose = {}, id = parentId) => call('createComment', { parentId: id, askAi: true, ...own });
            const answered = await ask();
            expect(answered).toMatchObject({ answer: 'Because "so" \u2028 😀', comment: { isAi: true, text: 'Because "so" \u2028 😀' } });
            for (const own of [
                { question: 'What is it?' }, { question: '' }, { question: 0 }, { question: 7 }, { question: null }, { commandId: 'clarify' }, { commandId: 'go-deeper', question: 'x' },
                { commandId: 'custom', customQuestion: 'In {{file}}: {{selection}}?' }, { customQuestion: 'Mine' }, { commandId: 'other' },
                { question: 'x', documentContext: { surroundingLines: 'a\nb', nearestHeading: 'H', allHeadings: ['H', 'I'] } },
                { question: 'NO ANSWER' }, { question: 'NO MODEL' }, { question: 'EMPTY ANSWER' },
            ]) {await ask({ data: own });}
            await ask({}, answered.comment.id);
            await call('deleteComment', { id: parentId });
            await ask({}, parentId);
        });
        expect(log[1]).toContain('Please explain this section');
        expect(log.map(line => line.split('\n')[1].slice(0, 3))).toEqual(['200', ...Array(12).fill('200'), '500', '500', '500', '400', '200', '404']);
    }, 60_000);

    it.each(Object.entries(KINDS))('send %s comments to a chat', async (kind, { key, data, resolve }) => {
        const log = await recorded(kind, key, async (call, target) => {
            const at = { ...target, key: target.key };
            const send = (own: Loose = {}, to: Loose = at) => call('resolveComments', { target: to, data: { ...resolve, ...own } });
            await send();
            const ids: string[] = [];
            for (const comment of ['One', 'Two 😀', 'Done']) {
                const made = await call('createComment', { target, data: { selection, selectedText: 'x', comment, ...data } });
                ids.push(JSON.parse(Buffer.from(made.comment.id, 'base64url').toString())[4]);
                if (comment === 'Done') {await call('updateComment', { comment: { id: made.comment.id, data: { status: 'resolved' } }, updateMask: 'data' });}
            }
            await send();
            for (const id of [ids[0], ids[2]]) {await call('resolveComments', { target: at, data: { ...resolve, commentId: id } });}
            for (const own of [
                { commentId: 'none' }, { commentId: '' }, { commentId: 5 }, { userContext: 'Be brief' }, { userContext: 5 }, { skills: ['a', 'b'] }, { skills: 'a' }, 
                { documentContent: '' }, { documentContent: ' ' }, { documentContent: 5 }, { oldRef: '' }, { newRef: 'none' }, { filePath: 'src/NEW.ts' }, { filePath: 'other.ts' },
            ]) {await send(own);}
            await call('resolveComments', { target: at });
            for (const over of [{ key: undefined }, { key: '../x' }, { repoId: 'ws-unknown' }, { repoId: 'a/b' }]) {await send({}, { ...at, ...over });}
        });
        const sent = log.filter(line => /^resolveComments .*\n200 /.test(line));
        if (kind === 'artifact') {expect(sent).toEqual([]);} else {
            expect(sent.length).toBeGreaterThan(5);
            expect(sent[0]).toContain('"queued"');
        }
    }, 60_000);

    it('send page comments to their chat', async () => {
        const log = await recorded('page', n => `new-${n}`, async (call, target) => {
            const send = (data?: Loose, over: Loose = {}) => call('resolveComments', { target: { ...target, ...over }, data });
            await send();
            const make = async (comment: string, over: Loose = {}) => (await call('createComment', { target, data: { comment, selection: { kind: 'area', rect: { x: 1, y: 2, width: 3, height: 4 }, page }, ...over } })).comment.id as string;
            const first = await make('Wider 😀', { image: PNG });
            await make('Bluer');
            await call('createComment', { parentId: first, askAi: true });
            for (const data of [{ commentIds: 'x' }, { commentIds: null }, { commentIds: [] }, { commentIds: ['none', 5] }]) {await send(data);}
            for (const over of [{ key: undefined }, { key: 'a.b' }, { key: 'none' }, { repoId: 'a/b' }]) {await send({}, over);}
            await send({ commentIds: [JSON.parse(Buffer.from(first, 'base64url').toString())[4]] });
            await call('listComments', { target });
            await send();
            await send();
            await call('listComments', { target });
        });
        const sent = log.filter(line => /^resolveComments .*\n200 /.test(line));
        expect(sent).toHaveLength(2);
        expect(sent[0]).toContain('"totalCount":1');
        expect(sent[0]).toContain('"queued"');
    }, 60_000);

    it('refuse page comments of a chat that is gone', async () => {
        const log = await recorded('page', n => `gone-${n}`, async (call, target) => {
            await call('createComment', { target, data: { comment: 'x', selection: { kind: 'area', rect: { x: 1, y: 2, width: 3, height: 4 }, page } } });
            await call('resolveComments', { target });
            await call('listComments', { target });
        });
        expect(log[1]).toMatch(/\n404 /);
        expect(log[2]).toContain('"status":"open"');
    });

    it('refuse requests about no comment', async () => {
        await recorded('note', () => 'a.md', async (call, target) => {
            await call('createComment', { target, askAi: true });
            for (const over of [{ repoId: 'a/b' }, { repoId: 'ws-unknown' }]) {
                await call('createComment', { askAi: true, parentId: encodeCommentId({ workspaceId: over.repoId, kind: 'note', key: 'a.md', params: {}, commentId: 'x' }) });
            }
            await call('resolveComments', {});
            await call('resolveComments', { target: { ...target, kind: undefined } });
        });
    });
});
