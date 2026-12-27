/**
 * The MCP servers that an agent's scripts call: over a program's input and output, over HTTP and over
 * the older HTTP+SSE, also when a server does what it should not. The agent is a scripted one.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatMode, ChatService, createCocClient, createCocTransport, ProjectService } from '@plusplusoneplusplus/coc-api';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const REPO = 'ws-mcp-client';
const FAKE = path.resolve(__dirname, '../server/llm-tools/fixtures/fake-mcp-server.cjs');

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
type Handler = (message: Message | undefined, req: http.IncomingMessage, res: http.ServerResponse) => void;

const TOOLS = [
    { name: 'one', inputSchema: { type: 'object' } },
    { name: 'typed', inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] } },
    { name: 'task', inputSchema: { type: 'object' }, execution: { taskSupport: 'required' } },
];
const HANDSHAKE = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'raw', version: '1' } };
/** Answers the handshake and tools/list, whose tools come in two pages; `undefined` for anything else. */
const basics = (message: Message): object | undefined => {
    if (message.method === 'initialize') {return HANDSHAKE;}
    if (message.method !== 'tools/list') {return undefined;}
    return message.params?.cursor === 'next' ? { tools: TOOLS.slice(1) } : { tools: TOOLS.slice(0, 1), nextCursor: 'next' };
};
const json = (res: http.ServerResponse, id: number | undefined, result: object) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
const text = (id: number | undefined, said: string) =>
    `data: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: said }] } })}\n\n`;
/** A server that leaves `tools/call` (and the GETs that resume) to `call`. */
const raw = (call: Handler): Handler => (message, req, res) => {
    const answer = message && basics(message);
    if (answer) {json(res, message.id, answer);}
    else if (message?.method === 'notifications/initialized') {res.writeHead(202).end();}
    else if (req.method === 'GET' && !req.headers['last-event-id']) {res.writeHead(405).end();}
    else {call(message, req, res);}
};

describe.skipIf(why !== undefined)(`MCP servers of an agent's scripts${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let front: RustFront;
    let agent: ScriptedAgent;
    let server: http.Server;
    let turn: ScriptedTurn;
    let chat: string;
    let turns = 0;
    const handlers = new Map<string, Handler>();

    const client = <T extends Parameters<typeof createCocClient>[0]>(service: T) => createCocClient(service, createCocTransport({ baseUrl: front.url }));

    /** What a script of the agent returns, or the error that ended it. */
    async function script(code: string): Promise<unknown> {
        const answer = (await turn.call('run_tool_script', { code })).text;
        const { result, error } = JSON.parse(answer.slice(answer.indexOf('{'))) as { result?: unknown; error?: { message: string } };
        return error ? { error: error.message } : result;
    }
    const call = (name: string, tool: string, args: object = {}) => script(`return await tools.mcp_call(${JSON.stringify({ server: name, tool, args })});`);
    const list = (name: string) => script(`return (await tools.mcp_list_tools({ server: ${JSON.stringify(name)} })).tools;`);
    const fails = (message: string | RegExp) => ({ error: typeof message === 'string' ? message : expect.stringMatching(message) as unknown });

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-mcp-client-')));
        server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', chunk => chunks.push(chunk as Buffer));
            req.on('end', () => handlers.get(req.url!.split(/[/?]/)[1])!(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Message : undefined, req, res));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const program = (...args: string[]) => ({ command: process.execPath, args });
        const remote = (name: string, headers?: object) => ({ type: 'http', url: `${url}/${name}`, headers });
        const quits = `require('readline').createInterface({ input: process.stdin }).on('line', line => {
            const { id, method } = JSON.parse(line);
            const say = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
            if (method === 'initialize') say(${JSON.stringify(HANDSHAKE)});
            if (method === 'tools/list') say({ tools: [{ name: 'quit', inputSchema: { type: 'object' } }] });
            if (method === 'tools/call') process.exit(1);
        });`;
        fs.mkdirSync(path.join(dir, 'repo/.vscode'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'repo/.vscode/mcp.json'), JSON.stringify({ servers: {
            fake: program(FAKE), quits: program('-e', quits), gone: { command: path.join(dir, 'no-such-server') },
            key: remote('key', { 'x-api-key': 'static' }), cached: remote('cached'), expired: remote('expired'), unknown: remote('unknown'),
            raw: remote('raw', { authorization: 'x' }), session: remote('session', { authorization: 'x' }),
            closed: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: { authorization: 'x' } },
            old: { type: 'sse', url: `${url}/old`, headers: { 'x-api-key': 'k' } }, 'old-refused': { type: 'sse', url: `${url}/old-refused`, headers: { 'x-api-key': 'k' } },
        } }));
        const tokens = path.join(dir, 'home/.copilot/mcp-oauth-config');
        fs.mkdirSync(tokens, { recursive: true });
        for (const [name, seconds] of [['cached', 3600], ['expired', -60]] as const) {
            fs.writeFileSync(path.join(tokens, `${name}.json`), JSON.stringify({ serverUrl: `${url}/${name}`, clientId: 'c' }));
            fs.writeFileSync(path.join(tokens, `${name}.tokens.json`), JSON.stringify({ accessToken: 'good-token', expiresAt: Math.floor(Date.now() / 1000) + seconds, refreshToken: 'r' }));
        }
        agent = await ScriptedAgent.start();
        front = await startWithoutNode(dir, REPO, { disabledLlmTools: [] }, '', agent.env);
        await client(ProjectService).createRepo({ id: REPO, rootPath: path.join(dir, 'repo'), name: 'mcp' });
        chat = (await client(ChatService).createChat({ repoId: REPO, text: 'turn 0', mode: ChatMode.ASK, title: 'Scripts' })).chat!.id;
        turn = await agent.turn('turn 0');
    }, 180_000);

    afterAll(async () => {
        agent?.close();
        await front?.close();
        server?.closeAllConnections();
        server?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    /** The turn ends, and with it its servers; the next one begins. */
    async function next(): Promise<void> {
        turn.say('Done.');
        turn.end();
        const said = `turn ${++turns}`;
        await vi.waitFor(async () => expect((await client(ChatService).listMessages({ chatId: chat })).messages).toHaveLength(turns * 2), { timeout: 20_000 });
        await client(ChatService).sendMessage({ chatId: chat, text: said });
        turn = await agent.turn(said);
    }

    it('shares one program between the calls of a turn, and ends it with the turn', async () => {
        expect(await list('fake')).toMatchObject(['echo', 'pid', 'fail', 'secret'].map(name => ({ name })));
        expect(await call('fake', 'echo', { text: 'hi' })).toBe('echo:hi');
        const pids = await script("return await Promise.all([1, 2].map(() => tools.mcp_call({ server: 'fake', tool: 'pid' })));") as string[];
        expect(pids[0]).toBe(pids[1]);
        expect(await call('fake', 'pid')).toBe(pids[0]);
        process.kill(Number(pids[0]), 0);
        await next();
        await vi.waitFor(() => expect(() => process.kill(Number(pids[0]), 0)).toThrow(), { timeout: 10_000 });
        expect(await call('fake', 'pid')).not.toBe(pids[0]);
    }, 90_000);

    it('says which server or tool is unknown, and what a tool or program said', async () => {
        expect(await list('nope')).toEqual(fails('unknown-server: nope'));
        expect(await call('toString', 'echo')).toEqual(fails('unknown-server: toString'));
        expect(await call('fake', 'missing')).toEqual(fails('unknown-tool: fake/missing'));
        expect(await call('fake', 'fail')).toEqual(fails('boom from fail'));
        expect(await list('gone')).toEqual(fails(/^spawn .*no-such-server ENOENT$/));
        expect(await call('quits', 'quit')).toEqual(fails('MCP error -32000: Connection closed'));
        // A failed connection is tried again on the next call.
        for (let i = 0; i < 2; i++) {expect(await list('closed')).toEqual(fails('fetch failed'));}
        expect(await script(`
            const failure = await tools.mcp_call({ server: 'fake', tool: 'fail' }).catch(e => e.name + ':' + e.message);
            return [failure, await tools.mcp_call({ server: 'fake', tool: 'echo', args: { text: 'after' } })];`,
        )).toEqual(['ToolCallError:boom from fail', 'echo:after']);
    }, 90_000);

    it('signs in with the headers or the stored token of a server, and never changes that token', async () => {
        const folder = path.join(dir, 'home/.copilot/mcp-oauth-config');
        const stored = () => fs.readdirSync(folder).sort().map(name => [name, fs.readFileSync(path.join(folder, name), 'utf8')]);
        const before = stored();
        const guarded: Handler = (message, req, res) => {
            if (req.headers.authorization !== 'Bearer good-token' && req.headers['x-api-key'] !== 'static') {res.writeHead(401).end('unauthorized');}
            else {raw((asked, _req, answer) => json(answer, asked?.id, { content: [{ type: 'text', text: 'in' }] }))(message, req, res);}
        };
        for (const name of ['key', 'cached', 'expired', 'unknown']) {handlers.set(name, guarded);}
        expect(await call('key', 'one')).toBe('in');
        expect(await call('cached', 'one')).toBe('in');
        expect(await list('expired')).toEqual(fails(/^auth-required: expired/));
        expect(await call('unknown', 'one')).toEqual(fails(/^auth-required: unknown/));
        expect(stored()).toEqual(before);
    }, 60_000);

    describe('over HTTP', () => {
        let answer: Handler;
        beforeEach(() => { handlers.set('raw', raw((...asked) => answer(...asked))); });

        it('reads every page of tools and checks what a tool declares', async () => {
            let content: object = { content: [], structuredContent: { n: 1 } };
            answer = (message, _req, res) => json(res, message?.id, content);
            expect(await list('raw')).toEqual(TOOLS.map(({ name, inputSchema }) => ({ name, inputSchema })));
            expect(await call('raw', 'typed')).toEqual({ n: 1 });
            content = { content: [] };
            expect(await call('raw', 'typed')).toEqual(fails('MCP error -32600: Tool typed has an output schema but did not return structured content'));
            content = { content: [], structuredContent: { n: 'x' } };
            expect(await call('raw', 'typed')).toEqual(fails(/^MCP error -32602: Structured content does not match the tool's output schema: data\/n /));
            expect(await call('raw', 'task')).toEqual(fails(/^MCP error -32600: Tool "task" requires task-based execution\./));
        }, 60_000);

        it('keeps the key order of arguments and results', async () => {
            answer = (message, _req, res) => json(res, message?.id, { content: [], structuredContent: { z: JSON.stringify(message?.params?.arguments), a: 1 } });
            expect(JSON.stringify(await call('raw', 'one', { b: 1, a: { d: 'é', c: [2.5] } }))).toBe(JSON.stringify({ z: '{"b":1,"a":{"d":"é","c":[2.5]}}', a: 1 }));
        });

        it('sends the negotiated session and version, and answers what the server asks', async () => {
            const seen = new Set<string>();
            const answers: Message[] = [];
            handlers.set('session', (message, req, res) => {
                if (message?.method === 'initialize') {res.setHeader('mcp-session-id', 'session-1');}
                else if (message) {seen.add(`${String(req.headers['mcp-session-id'])} ${String(req.headers['mcp-protocol-version'])}`);}
                const known = message && basics(message);
                if (known) {json(res, message.id, known);}
                else if (message?.method === 'tools/call') {
                    res.writeHead(200, { 'content-type': 'text/event-stream' });
                    res.write('data: {"jsonrpc":"2.0","id":"p","method":"ping"}\n\n');
                    res.write('data: {"jsonrpc":"2.0","id":"r","method":"roots/list"}\n\n');
                    res.end(`event: message\n${text(message.id, 'ok')}`);
                } else {
                    if (message && !message.method) {answers.push(message);}
                    res.writeHead(req.method === 'GET' ? 405 : 202).end();
                }
            });
            expect(await call('session', 'one')).toBe('ok');
            await vi.waitFor(() => expect(answers).toHaveLength(2));
            expect(answers).toContainEqual({ jsonrpc: '2.0', id: 'p', result: {} });
            expect(answers).toContainEqual({ jsonrpc: '2.0', id: 'r', error: { code: -32601, message: 'Method not found' } });
            expect([...seen]).toEqual(['session-1 2025-06-18']);
        });

        it('resumes a stream that broke before its answer', async () => {
            let id: number | undefined;
            answer = (message, req, res) => {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                if (message) {
                    id = message.id;
                    res.end('id: e1\nretry: 20\ndata:\n\n');
                } else {
                    res.end(text(id, `after ${String(req.headers['last-event-id'])}`));
                }
            };
            expect(await call('raw', 'one')).toBe('after e1');
        });

        it('reports what a server refuses', async () => {
            let status = 500;
            answer = (message, _req, res) => {
                if (status !== 200) {res.writeHead(status, { location: 'http://other.test/x?secret=1' }).end('went wrong');}
                else {res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message?.id, error: { code: -32000, message: 'no such thing' } }));}
            };
            expect(await call('raw', 'one')).toEqual(fails('Streamable HTTP error: Error POSTing to endpoint: went wrong'));
            status = 307;
            expect(await call('raw', 'one')).toEqual(fails(/Redirect to http:\/\/other\.test\/x not followed \(redirectPolicy: 'same-origin'\)/));
            status = 401;
            expect(await call('raw', 'one')).toEqual(fails(/^auth-required: raw/));
            status = 200;
            expect(await call('raw', 'one')).toEqual(fails('MCP error -32000: no such thing'));
        }, 60_000);

        it('cancels a call when the chat is stopped, and tells the server', async () => {
            const told: Message[] = [];
            let asked: Message | undefined;
            answer = (message, _req, res) => {
                if (message?.method === 'tools/call') {
                    asked = message;
                } else {
                    if (message) {told.push(message);}
                    res.writeHead(202).end();
                }
            };
            const cut = call('raw', 'one').catch(() => undefined);
            await vi.waitFor(() => expect(asked).toBeDefined(), { timeout: 20_000 });
            await client(ChatService).stopChat({ id: chat });
            await vi.waitFor(() => expect(told).toContainEqual({
                jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: asked!.id, reason: 'AbortError: This operation was aborted' },
            }), { timeout: 10_000 });
            await cut;
            const said = 'after the stop';
            await client(ChatService).sendMessage({ chatId: chat, text: said });
            turn = await agent.turn(said);
        }, 60_000);
    });

    it('speaks the older HTTP+SSE', async () => {
        for (const [name, status] of [['old', 200], ['old-refused', 401]] as const) {
            let stream: http.ServerResponse | undefined;
            handlers.set(name, (_message, req, res) => {
                expect(req.headers['x-api-key']).toBe('k');
                stream = res.writeHead(status, { 'content-type': 'text/event-stream' });
                if (status === 200) {res.write('event: endpoint\ndata: /messages?s=1\n\n');}
                else {res.end();}
            });
            handlers.set('messages', (message, req, res) => {
                expect(req.url).toBe('/messages?s=1');
                res.writeHead(202).end();
                const result = message && (basics(message) ?? (message.id === undefined ? undefined : { content: [{ type: 'text', text: 'sse' }] }));
                if (result) {stream?.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message?.id, result })}\n\n`);}
            });
            expect(await call(name, 'one')).toEqual(status === 200 ? 'sse' : fails(/^auth-required: old-refused/));
        }
    }, 60_000);
});
