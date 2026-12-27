/**
 * Signing in to an MCP server on coc-server, over real config files and a
 * scripted Copilot tool. What it answers and tells the tool is in the snapshots.
 * Nothing leaves this machine, so no sign-in to Teams starts here: that is
 * tested with a made-up Microsoft in `rust/server/tests/mcp_sign_ins.rs`.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConnectError, type Client } from '@connectrpc/connect';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatService, ChatState, createCocClient, createCocTransport, ExtensionService, McpAuthStatus, ProjectService, type McpAuthRequest } from '@plusplusoneplusplus/coc-api';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const url = (name: string) => `https://${name}.example/mcp`;
const { COMPLETED, FAILED, PENDING } = McpAuthStatus;
const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 100 });

type Rpc = Client<typeof ExtensionService>;

describe.skipIf(why !== undefined)(`Rust front MCP sign-ins${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let front: RustFront;
    let client: Rpc;
    let chats: Client<typeof ChatService>;
    /** The answers of one test, for its snapshot. */
    const log: string[] = [];
    const signedInFile = () => path.join(dir, 'signed-in');
    const tokens = () => path.join(dir, 'home/.copilot/mcp-oauth-config');

    const toolLog = () => path.join(dir, 'cli.log');
    const lines = () => fs.existsSync(toolLog()) ? fs.readFileSync(toolLog(), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line.replace(UUID, '<id>')) as { method?: string; params?: Record<string, unknown> }) : [];
    /** What the tool was told, but how often its servers were looked at and when it was let go. */
    const told = () => lines().filter(line => !['connect', 'session.mcp.list', 'runtime.shutdown', 'session.detach', 'models.list'].includes(line.method ?? ''));

    const shape = (request: McpAuthRequest | undefined) => request && {
        ...request, id: request.id.replace(/^(oauth-.*-)\d+$/, '$1<now>'), createdAt: request.createdAt > 0n, updatedAt: request.updatedAt >= request.createdAt,
    };
    /** The answer, or its error's message. */
    async function ask<T>(call: (client: Rpc) => Promise<T>, shown: (answer: T) => unknown = answer => answer): Promise<T | string> {
        const answer = await call(client).catch((error: unknown) => ConnectError.from(error).message);
        const seen = typeof answer === 'string' ? answer : shown(answer);
        log.push(`answer ${JSON.stringify(seen, (key, value: unknown) => key === '$typeName' ? undefined : value)}`.replace(/queue_[0-9a-f-]+/g, '<chat>'));
        return answer;
    }
    const expectSnapshot = () => {
        expect([...log, ...told().map(one => JSON.stringify(one).replaceAll(JSON.stringify(dir).slice(1, -1), 'DIR'))]).toMatchSnapshot();
    };
    const create = (serverName: string, repoId = 'repo', force = false) =>
        ask(client => client.createMcpAuthRequest({ serverName, repoId, force }), answer => [answer.alreadyAuthenticated, shape(answer.request)]);
    /** But for those that CoC starts by itself for the servers of a chat. */
    const wanted = ({ id }: McpAuthRequest) => !id.startsWith('proactive-');
    const pending = async () => (await client.listMcpAuthRequests({})).requests.filter(wanted);
    const rested = (id: string) => until(async () => expect((await chats.getChat({ id })).chat!.state).not.toBe(ChatState.WORKING));
    /** A chat whose agent met a server that wants a sign-in, and the request for it. */
    const asking = async () => {
        const { chat } = await chats.createChat({ repoId: 'repo', text: 'sign in to mine' });
        const id = chat!.id;
        const request = await until(async () => {
            const found = (await pending()).find(one => one.chatId === id && one.serverName === 'mine');
            expect(found).toBeDefined();
            return found!;
        });
        await rested(id);
        return { chatId: id, request };
    };
    /** How often the chat's agent was asked to sign in. */
    const asked = () => lines().filter(line => line.method === 'session.send').length;

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-mcp-sign-ins-')));
        for (const folder of [tokens(), path.join(dir, 'repo/.vscode')]) {fs.mkdirSync(folder, { recursive: true });}
        const server = (name: string) => ({ type: 'http', url: url(name) });
        fs.writeFileSync(path.join(dir, 'home/.copilot/mcp-config.json'), JSON.stringify({ mcpServers: {
            everywhere: { ...server('everywhere'), tools: ['one'] }, cached: server('cached'),
        } }));
        fs.writeFileSync(path.join(dir, 'repo/.vscode/mcp.json'), JSON.stringify({ servers: {
            local: { command: 'true' }, ...Object.fromEntries(['mine', 'broken', 'refuses', 'silent', 'broker', 'asks'].map(name => [name, server(name)])),
        } }));
        // The account of this test is no real one, so no sign-in or config of this machine is read.
        front = await startWithoutNode(dir, 'repo', {}, 'mcpOauth:\n  enabled: true\n', { COPILOT_HOME: path.join(dir, 'copilot'), FAKE_COPILOT_SIGNED_IN: signedInFile() });
        const transport = createCocTransport({ baseUrl: front.url });
        client = createCocClient(ExtensionService, transport);
        chats = createCocClient(ChatService, transport);
        await createCocClient(ProjectService, transport).createRepo({ id: 'repo', name: 'repo', rootPath: path.join(dir, 'repo') });
        await until(() => expect(front.log()).toContain('[coc-server] ready'));
    }, 120_000);

    afterEach(async () => {
        fs.writeFileSync(signedInFile(), '');
        // Every tool that was started for a sign-in is stopped once it is over.
        const sessions = (method: string) => lines().filter(line => line.method === method).length;
        await until(async () => expect((await pending()).filter(one => one.status === PENDING && !one.chatId)).toEqual([]));
        for (const { id } of await pending()) {await client.deleteMcpAuthRequest({ id });}
        if (!lines().some(line => line.method === 'session.send')) {await until(() => expect(sessions('session.detach')).toBe(sessions('session.create')));}
        fs.rmSync(toolLog(), { force: true });
        log.length = 0;
        fs.rmSync(signedInFile());
    }, 60_000);

    afterAll(async () => {
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }, 60_000);

    it('starts a sign-in through Copilot and notices when it is done', async () => {
        const started = await create('mine');
        expect(started).toMatchObject({ alreadyAuthenticated: false, request: { serverName: 'mine', repoId: 'repo', authorizationUrl: 'https://sign-in.example/mine', status: PENDING } });
        expect(told().map(line => line.method)).toEqual(['session.create', 'session.mcp.oauth.login']);
        expect(lines().find(line => line.method === 'session.create')!.params!.workingDirectory).toBe(path.join(dir, 'repo'));
        const statuses = async () => (await pending()).map(entry => [entry.serverUrl, entry.status]);
        expect(await statuses()).toEqual([[url('mine'), PENDING]]);
        fs.writeFileSync(signedInFile(), '');
        await until(async () => expect(await statuses()).toEqual([[url('mine'), COMPLETED]]));
        expectSnapshot();
    }, 40_000);

    it('takes a server of the global config, and asks for a new sign-in', async () => {
        expect(await create('everywhere', '', true)).toMatchObject({ request: { authorizationUrl: 'https://sign-in.example/everywhere' } });
        expect(told()[1].params).toMatchObject({ serverName: 'everywhere', forceReauth: true });
        expectSnapshot();
    }, 40_000);

    it('needs no sign-in with a saved token, or when Copilot signed in by itself', async () => {
        const save = () => {
            fs.writeFileSync(path.join(tokens(), 'h.json'), JSON.stringify({ serverUrl: url('cached') }));
            fs.writeFileSync(path.join(tokens(), 'h.tokens.json'), JSON.stringify({ accessToken: 'fixture', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
        };
        save();
        expect(await create('cached')).toMatchObject({ alreadyAuthenticated: true });
        expect(told()).toEqual([]);
        // The saved token is forgotten first when a new sign-in is asked for.
        save();
        expect((await client.createMcpAuthRequest({ serverName: 'cached', force: true })).request?.status).toBe(PENDING);
        expect(fs.readdirSync(tokens())).toEqual([]);
        expect(await create('broker')).toMatchObject({ alreadyAuthenticated: true });
        expectSnapshot();
    }, 40_000);

    it('waits for one that only says that it needs a sign-in', async () => {
        expect(await create('asks')).toMatchObject({ request: { id: 'asked-1', authorizationUrl: '' } });
        expectSnapshot();
    }, 40_000);

    it('says why a sign-in cannot start', async () => {
        const errors: [name: string, repoId: string, error: string][] = [
            ['', 'repo', 'server_name is required'], ['mine', 'none', 'Workspace not found'], ['mine', '', 'MCP server "mine" not found in config'],
            ['nowhere', 'repo', 'not found in config'], ['local', 'repo', 'MCP server "local" is stdio; only HTTP/SSE servers use OAuth'],
            ['broken', 'repo', 'cannot start OAuth in state "failed"'], ['refuses', 'repo', 'OAuth login request failed: no sign-in here'],
            ['silent', 'repo', 'no valid token is cached'],
        ];
        for (const [name, repoId, error] of errors) {expect(await create(name, repoId)).toContain(error);}
        expect(await pending()).toEqual([]);
        expectSnapshot();
    }, 40_000);

    it('lists and reads the requests, a chat\'s only for that chat', async () => {
        const { chatId, request } = await asking();
        const other = (await client.createMcpAuthRequest({ serverName: 'everywhere' })).request!;
        await client.updateMcpAuthRequest({ id: other.id, status: FAILED, error: 'denied' });
        const list = async (filter: { status?: McpAuthStatus; repoId?: string; chatId?: string }) =>
            (await ask(client => client.listMcpAuthRequests(filter), answer => answer.requests.map(shape)) as { requests: McpAuthRequest[] }).requests.filter(one => wanted(one) && one.serverName !== 'asks').map(one => one.id).sort();
        expect(await list({})).toEqual([request.id, other.id].sort());
        expect(await list({ status: PENDING })).toEqual([request.id]);
        expect(await list({ status: FAILED })).toEqual([other.id]);
        expect(await list({ chatId })).toEqual([request.id]);
        expect(await list({ repoId: 'x' })).toEqual([]);
        const get = (id: string, repoId = '', chatId = '') => ask(client => client.getMcpAuthRequest({ id, repoId, chatId }), answer => shape(answer.request));
        expect(await get(request.id, 'repo', chatId)).toMatchObject({ request: { chatId, serverName: 'mine', serverUrl: url('mine') } });
        await get(other.id);
        for (const [id, repoId, chat] of [[request.id, 'repo', ''], [request.id, '', chatId], [request.id, 'repo', 'x'], ['none', '', '']]) {
            expect(await get(id, repoId, chat)).toBe('[not_found] Pending OAuth request not found');
        }
    }, 60_000);

    it('finishes a request, tells its chat and sends the message again', async () => {
        const update = (request: { id: string; status?: McpAuthStatus; error?: string; retry?: boolean; repoId?: string; chatId?: string }) =>
            ask(client => client.updateMcpAuthRequest(request), answer => [answer.retryEnqueued, shape(answer.request)]);
        const { chatId, request: { id } } = await asking();
        expect(await update({ id, retry: true, repoId: 'repo', chatId: 'other' })).toContain('not_found');
        expect(asked()).toBe(1);
        expect(await update({ id, retry: true, repoId: 'repo', chatId })).toMatchObject({ retryEnqueued: true, request: { status: COMPLETED } });
        await until(() => expect(asked()).toBe(2));
        await rested(chatId);

        // One that no message waits for.
        const alone = (await client.createMcpAuthRequest({ serverName: 'everywhere' })).request!.id;
        expect(await update({ id: alone })).toBe('[invalid_argument] status must be COMPLETED or FAILED');
        expect(await update({ id: alone, status: PENDING })).toContain('invalid_argument');
        expect(await update({ id: alone, status: FAILED, error: 'denied' })).toMatchObject({ request: { status: FAILED, error: 'denied' } });
        await update({ id: alone, status: COMPLETED, error: 'ignored' });
        expect(await update({ id: alone, retry: true })).toMatchObject({ retryEnqueued: false });
        expect(await update({ id: 'none', status: COMPLETED })).toContain('not_found');
        const remove = (one: string, repoId = '', chat = '') => ask(client => client.deleteMcpAuthRequest({ id: one, repoId, chatId: chat }));
        expect(await remove(id, 'repo', 'other')).toContain('not_found');
        expect(await remove(id, 'repo', chatId)).toEqual(expect.not.stringContaining('not_found'));
        expect(await remove(id)).toContain('not_found');
    }, 60_000);
});
