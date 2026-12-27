/**
 * The dashboard's `/ws`: what every page gets and what an agent is answered,
 * whose commands and questions go to the pages. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ChatService, ProjectService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable } from './targets';
import { startWithoutNode } from './without-node';

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front' : rustFrontUnavailable();

type Message = Record<string, any>;
interface Page {
    got: Message[];
    send(message: unknown): void;
    /** The newest message of a type, once one more than last time is there. */
    next(type: string): Promise<Message>;
    close(): Promise<void>;
}
interface Server {
    page(origin?: string): Promise<Page>;
    /** A chat of the repo `w` whose turn has begun. */
    chat(text: string): Promise<{ id: string; turn: ScriptedTurn }>;
    stop(id: string): Promise<unknown>;
    remove(id: string): Promise<unknown>;
    configure(values: Message): Promise<unknown>;
    dataDir: string;
    close(): Promise<void>;
}

const frame = { id: 'f-one', origin: 'https://fixture.test', name: '', document: 'd-one', status: 'ready', depth: 0 };
const framed = { frame: 'f-one', document: 'd-one', frames: [frame] };

async function start(): Promise<Server> {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-pages-')));
    const agent = await ScriptedAgent.start();
    const front = await startWithoutNode(dir, 'w', {}, '', agent.env);
    const sockets: WebSocket[] = [];
    const chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));
    await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: 'w', rootPath: path.join(dir, 'repo'), name: 'pages' });
    return {
        dataDir: front.dataDir,
        async page(origin = 'http://localhost:3000') {
            const socket = new WebSocket(`${front.url.replace('http', 'ws')}/ws`, { origin });
            sockets.push(socket);
            const got: Message[] = [];
            const seen: Record<string, number> = {};
            socket.on('message', data => { got.push(JSON.parse(String(data))); });
            await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
            const next = async (type: string) => {
                const wanted = seen[type] = (seen[type] ?? 0) + 1;
                await expect.poll(() => got.filter(message => message.type === type).length, { timeout: 20_000, message: `${type} in ${JSON.stringify(got)}` }).toBeGreaterThanOrEqual(wanted);
                return got.filter(message => message.type === type)[wanted - 1];
            };
            await next('welcome');
            return {
                got, next,
                send: message => socket.send(typeof message === 'string' ? message : JSON.stringify(message)),
                close: async () => {
                    const closed = new Promise(resolve => socket.once('close', resolve));
                    socket.close();
                    await closed;
                },
            };
        },
        chat: async text => {
            const { chat } = await chats.createChat({ repoId: 'w', text, title: text });
            return { id: chat!.id, turn: await agent.turn(text) };
        },
        stop: id => chats.stopChat({ id }),
        remove: async id => {
            // A chat whose turn just ended still counts as running for a moment.
            await vi.waitFor(() => chats.deleteChat({ id }), 10_000);
        },
        configure: values => fetch(`${front.url}/rpc/coc.v1.SettingService/UpdateSettings`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: { kind: 'SETTING_SCOPE_KIND_SERVER' }, values }),
        }).then(res => { expect(res.status).toBe(200); }),
        async close() {
            for (const socket of sockets) {socket.terminate();}
            await front.close();
            agent.close();
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        },
    };
}

/** What happened, with made-up ids and times numbered in the order they first show. */
function normalized(events: unknown): unknown {
    const ids = new Map<string, string>();
    return JSON.parse(JSON.stringify(events)
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, id => ids.get(id) ?? ids.set(id, `id-${ids.size}`).get(id)!)
        .replace(/"timestamp":\d{13}/g, '"timestamp":0'));
}

describe.skipIf(why !== undefined)(`Rust front page sockets${why ? ` [skipped: ${why}]` : ''}`, () => {
    let server: Server;
    beforeAll(async () => { server = await start(); });
    afterAll(() => server?.close());

    /** What a scenario returns, as recorded. */
    async function recorded(scenario: () => Promise<unknown>): Promise<any> {
        const got = normalized(await scenario());
        expect(got).toMatchSnapshot();
        return got;
    }
    /** Every message sent before this one has been taken up. */
    const taken = async (page: Page) => { page.send({ type: 'ping' }); await page.next('pong'); };

    it('greets a page, answers its ping and passes over what it does not know', async () => {
        const got = await recorded(async () => {
            const page = await server.page();
            for (const message of ['no json', 'null', '7', '[]', { type: 'nothing' }, { type: 5 }, { type: 'browser-capability' }]) {page.send(message);}
            await taken(page);
            await page.close();
            return page.got;
        });
        expect(got).toEqual([{ type: 'welcome', clientId: 'id-0', timestamp: 0 }, { type: 'pong' }]);
    });

    it('lets in only its own pages', async () => {
        await expect(server.page('http://evil.example')).rejects.toThrow('403');
        const page = await server.page('http://127.0.0.1:3000');
        await taken(page);
        await page.close();
    });

    /** Without what an agent's tools add to an error for the model. */
    const said = ({ text }: { text: string }) => { try { return JSON.parse(text) as Message; } catch { return text; } };

    it('asks the most recently focused dashboard and checks its answer', async () => {
        const { id, turn } = await server.chat('what is open');
        const listed = () => turn.call('list_workspaces', { source: 'dashboard' }).then(said);
        const found = (args: object) => turn.call('search_conversations', { source: 'dashboard', ...args }).then(said);
        const answers = await recorded(async () => {
            const [first, second] = [await server.page(), await server.page()];
            const out: unknown[] = [await listed()];
            for (const page of [first, second]) {
                page.send({ type: 'dashboard-discovery-capability', workspaceId: 'w', revision: 'r1', focused: true });
                await taken(page);
            }
            const workspaces = [{ serverIdentity: 's', serverLabel: 'Mac', serverKind: 'local', workspaceId: 'w', workspaceLabel: 'Repo', type: 'repo', online: true }];
            const list = listed();
            const { request } = await second.next('dashboard-workspaces-request');
            // Another page's answer does not count.
            first.send({ type: 'dashboard-workspaces-result', reply: { id: request.id, ok: true, workspaces: [] } });
            await taken(first);
            second.send({ type: 'dashboard-workspaces-result', reply: { id: request.id, ok: true, workspaces } });
            out.push(await list);

            const query = { target: { serverIdentity: 's', workspaceId: 'w' }, title: 'fix' };
            const answer = { target: query.target, serverLabel: 'Mac', workspaceLabel: 'Repo', serverKind: 'local', verification: 'verified', total: 1, conversations: [{ processId: 'p', title: 'Fix "it" 😀' }] };
            for (const result of [answer, { ...answer, total: 5 }]) {
                const search = found(query);
                const { request } = await second.next('dashboard-chats-request');
                second.send({ type: 'dashboard-chats-result', reply: { id: request.id, ok: true, result } });
                out.push(await search);
            }
            out.push(await found({ title: '' }));
            const lost = listed();
            await second.next('dashboard-workspaces-request');
            await second.close();
            out.push(await lost);
            await first.close();
            const sent = (page: Page) => page.got.filter(({ type }) => /^dashboard/.test(type));
            return [out, sent(first), sent(second)];
        });
        turn.end();
        await server.remove(id);
        expect(answers[0][1].workspaces).toMatchObject([{ serverLabel: 'Mac', workspaceLabel: 'Repo' }]);
        expect(answers[0][2].results).toMatchObject([{ title: 'Fix "it" 😀' }]);
    });

    it('runs an agent\'s browser commands in one window under the live settings', async () => {
        // A turn has the tool when the browser is on as it begins.
        await server.configure({ 'browserControl.enabled': true });
        const { id: chat, turn } = await server.chat('browse');
        const answers = await recorded(async () => {
            const execute = (command: Message) => turn.call('browser', command).then(said);
            const out: unknown[] = [];
            const page = await server.page();
            await server.configure({ 'browserControl.enabled': false });
            out.push(await execute({ action: 'snapshot' }));
            await server.configure({ 'browserControl.enabled': true });
            out.push(await execute({ action: 'snapshot' }));
           
            page.send({ type: 'browser-capability', workspaceId: 'w', focused: true, humanTakeoverSupported: true });
            await taken(page);
            const reply = (request: Message, rest: Message) => page.send({ type: 'browser-command-result', reply: { id: request.id, ...rest } });

            const text = 'line\n"quoted" \u2028 😀 1.50';
            const typed = execute({ action: 'type', ref: 'e1', text });
            const { request } = await page.next('browser-command');
            const { turnId } = request;
            reply(request, { ok: true, result: { ...framed, elements: [], text, value: { ratio: 1.5, big: 1e21, empty: null } } });
            out.push(await typed);
            for (const rest of [{ ok: false, error: 'No such element' }, { ok: true, result: { text: 'no frames' } }]) {
                const failed = execute({ action: 'click', ref: 'e1' });
                reply((await page.next('browser-command')).request, rest);
                out.push(await failed);
            }

            // The agent opens a site nobody approved; the user allows it once.
            const open = execute({ action: 'open', url: 'https://example.test/' });
            const opened = (await page.next('browser-command')).request;
            const check = (checkId: string, url: string) => page.send({ type: 'browser-navigation-check', checkId, workspaceId: 'w', processId: chat, turnId, url });
            check('c1', 'https://a.example.test/');
            await page.next('browser-navigation-prompt');
            page.send({ type: 'browser-navigation-answer', checkId: 'c1', answer: 'once' });
            await page.next('browser-navigation-decision');
            check('c2', 'https://b.example.test/');
            check('c3', 'https://github.com/');
            await page.next('browser-navigation-decision');
            await page.next('browser-navigation-decision');
            check('c4', 'https://always.test/');
            await page.next('browser-navigation-prompt');
            page.send({ type: 'browser-navigation-answer', checkId: 'c4', answer: 'always' });
            await page.next('browser-navigation-decision');
            check('c5', 'https://denied.test/');
            await page.next('browser-navigation-prompt');
            page.send({ type: 'browser-navigation-answer', checkId: 'c5', answer: 'deny' });
            out.push(await open, opened.command);
            out.push(JSON.parse(fs.readFileSync(path.join(server.dataDir, 'browser-approved-sites.json'), 'utf8')).sites.includes('always.test'));

            // The user takes the browser over: the agent's next command waits for it back.
            await server.configure({ 'browserControl.humanTakeoverEnabled': true });
            const takeover = (status: string) => page.send({ type: 'browser-takeover-state', state: { workspaceId: 'w', processId: chat, turnId, status } });
            takeover('human');
            await taken(page);
            takeover('agent');
            await taken(page);

            const waiting = execute({ action: 'wait', ms: 1000 });
            await page.next('browser-command');
            await server.configure({ 'browserControl.enabled': false });
            out.push(await waiting);
            await page.next('browser-command-cancel');
            await server.configure({ 'browserControl.enabled': true });

            // A stopped turn gives up its command, and a deleted chat's sites are no longer allowed.
            page.send({ type: 'browser-capability', workspaceId: 'w', focused: true, humanTakeoverSupported: true });
            await taken(page);
            const left = execute({ action: 'snapshot' }).catch(() => 'gone');
            await page.next('browser-command');
            await server.stop(chat);
            await page.next('browser-command-cancel');
            await left;
            check('c6', 'https://b.example.test/');
            await page.next('browser-navigation-decision');
            await server.remove(chat);
            await expect.poll(async () => { check('c7', 'https://b.example.test/'); await taken(page); return page.got.at(-2)?.allow; }, { timeout: 10_000 }).toBe(false);
            await page.close();
            const kept = page.got.filter(({ type, checkId }) => /^browser/.test(type) && checkId !== 'c7');
            return JSON.parse(JSON.stringify([out, kept]).replaceAll(chat, 'CHAT').replaceAll(turnId, 'TURN')) as unknown;
        });
        expect(answers[0].filter((answer: unknown) => typeof answer === 'string')).toEqual(expect.arrayContaining([
            'Browser control is disabled', 'No CoC desktop window is open for this workspace', 'No such element',
        ]));
    });
});
