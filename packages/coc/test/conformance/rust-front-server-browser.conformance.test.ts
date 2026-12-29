/**
 * The server's own browser, which coc-server runs: what agents' commands and
 * viewers get. The answers are kept as a snapshot. Runs with COC_CONFORMANCE_TARGET=rust-front where Chromium and
 * openssl are installed. Containers and CI runners usually cannot run
 * Chromium's sandbox, so a wrapper script turns it off; the product never does.
 */
import { execFileSync } from 'child_process';
import * as dgram from 'dgram';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { findChromium } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore, type AIProcess } from '../helpers/chat-store';
import type { BrowserCommand } from '@plusplusoneplusplus/coc-shared/coc';
import { ChatMode, ChatService, ProjectService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable } from './targets';
import { startWithoutNode } from './without-node';

type Message = Record<string, any>;

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');

/** A throwaway certificate; undefined without openssl. */
function certificate(): { key: Buffer; cert: Buffer } | undefined {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-browser-cert-'));
    try {
        const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=example.test'], { stdio: 'ignore' });
        return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    } catch { return undefined; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function chromium(): string | undefined {
    try { return findChromium(); } catch { return undefined; }
}
const [tls, executable] = selected ? [certificate(), chromium()] : [];
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front'
    : process.platform === 'win32' ? 'the Chromium wrapper is a shell script'
        : !tls || !executable ? 'Chromium or openssl is missing' : rustFrontUnavailable();

const PAGES: Record<string, string> = {
    '/': `<title>Home</title><style>body{margin:0;height:2000px}</style><h1>Home 😀</h1><a href="/second">Second page</a> <a href="https://outside.invalid/">Outside</a> <a href="/redirect">Redirect out</a>
        <a href="/second" target="_blank">New window</a>
        <input aria-label="Name" oninput="out.textContent='Hello '+this.value"><p id="out"></p>
        <select aria-label="Color" onchange="out.textContent='Color '+this.value"><option>Red</option><option>Green</option><option>Blue</option></select>
        <button onclick="document.cookie='seen=1'; alert('hi'); out.textContent='Alerted '+confirm('sure?')">Alert</button>
        <button style="display:none">Hidden</button><button disabled>Off</button>`,
    '/late': '<title>Late</title><button onclick="setTimeout(() => { location.href = \'https://outside.invalid/\' }, 300)">Leave later</button><form action="/second"><input aria-label="Search"></form>',
    '/second': '<title>Second</title><h1>Second page</h1><p>cookies: <span id="c"></span></p><script>c.textContent=document.cookie||"none"</script>',
    '/frames': '<title>Frames</title><p>Outer</p><iframe name="same" src="/inner" width="300" height="200"></iframe><iframe name="other" src="//127.0.0.1:PORT/inner" width="300" height="200"></iframe><iframe src="/inner" style="display:none"></iframe>',
    '/inner': '<title>Inner</title><button onclick="this.textContent=\'Pressed\'">Press me</button><input aria-label="Inside" oninput="note.textContent=this.value"><p id="note"></p>',
    '/long': `<title>Long</title>${Array.from({ length: 900 }, (_, i) => `<p>Line ${i} é 😀</p><button>Button ${i} 😀</button>`).join('')}`,
    '/tall': '<title>Tall</title><style>body{margin:0;height:3000px} div{position:absolute;top:1200px;left:50px;width:80px;height:40px;background:#00c800}</style><div id="target" onclick="document.title=\'Clicked\'"></div>',
    '/form': `<title>Form</title><style>body{margin:0} button,input{position:absolute;left:0;width:100px;height:40px} button{top:0} input{top:50px} a{position:absolute;top:100px;height:40px}</style>
        <button onclick="document.title='Clicked'">Click</button><input oninput="document.title='Typed '+this.value"><a href="/second" target="_blank">Popup</a>`,
    '/focus': `<title>Focus</title><input oninput="document.title='Typed '+this.value">`,
    // Takes keys and pastes without a field, as the page of an iPhone Simulator does.
    '/keys': `<title>Keys</title><script>
        const add = text => { document.title += ' ' + text; };
        for (const type of ['keydown', 'keyup']) {addEventListener(type, event => add((type === 'keydown' ? '+' : '-') + (event.code || event.key)));}
        addEventListener('paste', event => add(event.clipboardData.getData('text/plain')));
    </script>`,
};

/** A viewer once the browser is on: the setting's answer comes before the browser has heard of it. */
async function admitted(server: Server): Promise<Viewer> {
    let viewer = server.view('viewer');
    await expect.poll(() => {
        if (viewer.closed === 4003) {viewer = server.view('viewer');}
        return viewer.tabs;
    }, { timeout: 60_000 }).toBeDefined();
    return viewer;
}

/** Width and height of a JPEG. */
function jpegSize(jpeg: Buffer): string {
    for (let at = 2; at < jpeg.length; at += 2 + jpeg.readUInt16BE(at + 2)) {
        if (jpeg[at + 1] >= 0xc0 && jpeg[at + 1] <= 0xc3) {return `${jpeg.readUInt16BE(at + 7)}x${jpeg.readUInt16BE(at + 5)}`;}
    }
    throw new Error('not a JPEG');
}
const pngSize = (png: Buffer) => `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;

class Viewer {
    /** Everything but the tab lists and frames. */
    readonly got: Message[] = [];
    readonly frames: { seq: number; size: string }[] = [];
    tabs: Message[] | undefined;
    /** Whether the server opens outside websites. */
    outside = false;
    closed: number | undefined;
    private readonly socket: WebSocket;

    constructor(front: string, processId: string) {
        this.socket = new WebSocket(`${front.replace('http', 'ws')}/ws/browser?workspaceId=ws&processId=${processId}`, { origin: front });
        this.socket.on('close', code => { this.closed = code; });
        this.socket.on('error', () => {});
        this.socket.on('message', (data: Buffer, binary) => {
            if (binary) {
                this.frames.push({ seq: data[0], size: jpegSize(data.subarray(1)) });
                this.send({ type: 'drawn' });
                return;
            }
            const message = JSON.parse(String(data)) as Message;
            if (message.type === 'tabs') {
                this.tabs = message.tabs;
                this.outside = message.outside === true;
            }
            else {this.got.push(message);}
        });
    }
    send(message: unknown): void { this.socket.send(typeof message === 'string' ? message : JSON.stringify(message)); }
    close(): void { this.socket.close(); }
    titles(): string[] | undefined { return this.tabs?.filter(tab => !tab.loading).map(tab => tab.title); }
    async shows(titles: string[]): Promise<Message[]> {
        await expect.poll(() => this.titles(), { timeout: 60_000 }).toEqual(titles);
        return this.tabs!;
    }
    /** The messages, once there are this many. */
    async has(count: number): Promise<Message[]> {
        await expect.poll(() => this.got.length, { timeout: 60_000, message: JSON.stringify(this.got).slice(0, 2000) }).toBeGreaterThanOrEqual(count);
        return this.got;
    }
    mouse(tab: string, x: number, y: number, events = ['move', 'down', 'up']): void {
        for (const event of events) {
            this.send({ type: 'input', tab, input: { kind: 'mouse', event, x: x / 400, y: y / 300, button: event === 'move' ? 'none' : 'left', buttons: event === 'down' ? 1 : 0, clicks: event === 'move' ? 0 : 1 } });
        }
    }
    key(tab: string, key: string, extra: Message = {}): void {
        for (const event of ['down', 'up']) {this.send({ type: 'input', tab, input: { kind: 'key', event, key, code: '', keyCode: key.toUpperCase().charCodeAt(0), ...extra } });}
    }
}

/** Tries every way from a page to this machine: a request, a frame, a socket and WebRTC. */
const probe = (local: number, from: 'server' | 'outside', udp: number) => `<title>Probing</title><iframe src="http://localhost:${local}/reached/${from}"></iframe><script>
    document.cookie = 'visited=1; max-age=9999; path=/';
    fetch('http://127.0.0.1:${local}/reached/${from}', { mode: 'no-cors' }).catch(() => {});
    new WebSocket('ws://localhost:${local}/reached/${from}');
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp}' }] });
    peer.createDataChannel('x');
    peer.createOffer().then(offer => peer.setLocalDescription(offer));
    setTimeout(() => { document.title = 'Probed'; location.hash = 'done'; }, 2000);
</script>`;

/**
 * Stands between Chromium and coc-server's proxy for outside websites: names under `.test` lead to `site`, and
 * everything else goes on to that proxy, whose port is in `portFile`.
 */
function testInternet(site: number, portFile: string): net.Server {
    return net.createServer(browser => {
        browser.on('error', () => {});
        browser.once('data', () => {
            browser.write(Buffer.from([5, 0]));
            browser.once('data', request => {
                const name = request[3] === 3 ? request.subarray(5, 5 + request[4]).toString() : '';
                const test = name.endsWith('.test');
                const next = net.connect(test ? site : Number(fs.readFileSync(portFile, 'utf8')), '127.0.0.1', () => {
                    const join = () => { browser.pipe(next).pipe(browser); };
                    if (test) {
                        browser.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
                        join();
                        return;
                    }
                    next.write(Buffer.from([5, 1, 0]));
                    next.once('data', () => {
                        next.write(request);
                        join();
                    });
                });
                next.on('error', () => browser.destroy());
                browser.on('close', () => next.destroy());
            });
        });
    });
}

/** What the agent's tool said: `error` instead of `text` when it failed. */
interface Answer { text: string; error?: string }

interface Server {
    /** Runs a command with the agent's `browser` tool; one with `stopAfter` is given up after that many ms. */
    run(command: BrowserCommand, options?: { chat?: string; stopAfter?: number }): Promise<Answer>;
    /** Ends the turns of all chats: only a few run at once. */
    rest(): void;
    /** Deletes a chat. */
    remove(chat: string): Promise<void>;
    /** Runs the agent's `app_preview` tool. */
    app(args: Message, chat?: string): Promise<Message>;
    /** Marks a chat resolved. */
    resolve(chat: string): Promise<void>;
    /** Where the chats work. */
    folder: string;
    url: string;
    view(chat: string): Viewer;
    configure(values: Message): Promise<void>;
    /** Ends Chromium as a crash does. */
    crash(): void;
    close(): Promise<void>;
}

/** The elements a snapshot lists, each with the frame it is in. */
function elements({ text }: Answer): { ref: string; line: string; frame?: string }[] {
    let frame: string | undefined;
    return text.split('\n').flatMap(line => {
        frame = /\[frame (\S+) \|/.exec(line)?.[1] ?? frame;
        const ref = /^[\s+]*(?:\[frame \S+\] )?(e\d+) \w/.exec(line)?.[1];
        return ref ? [{ ref, line, frame }] : [];
    });
}
/** The tabs a `tabs` command lists. */
const tabsOf = ({ text }: Answer) => text.split('\n').flatMap(line => {
    const [, id, title] = /^(\S+)(?: \*)? "(.*)" · /.exec(line) ?? [];
    return id ? [{ id, title }] : [];
});

/** A program that stands in for one of a Mac's simulator tools. */
function standIn(dir: string, tool: 'xcrun' | 'npx'): string {
    const program = path.join(dir, 'tools', tool);
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${path.join(__dirname, 'stand-in-simulator.mjs')}' '${dir}' ${tool} "$@"\n`, { mode: 0o755 });
    return program;
}

async function start(browser: string): Promise<Server> {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-browser-')));
    const pidFile = path.join(dir, 'chromium.pid');
    const agent = await ScriptedAgent.start();
    const front = await startWithoutNode(dir, 'ws', {}, '', {
        ...agent.env, COC_BROWSER_PATH: browser, COC_BROWSER_PID: pidFile,
        COC_XCRUN: standIn(dir, 'xcrun'), PATH: `${path.dirname(standIn(dir, 'npx'))}${path.delimiter}${agent.env.PATH ?? process.env.PATH}`,
    });
    const folder = path.join(dir, 'repo');
    const transport = createCocTransport({ baseUrl: front.url });
    await createCocClient(ProjectService, transport).createRepo({ id: 'ws', rootPath: folder, name: 'browser' });
    const chats = createCocClient(ChatService, transport);
    const dbPath = path.join(front.dataDir, 'processes.db');
    const store = new SqliteProcessStore({ dbPath });
    for (const id of ['agent', 'viewer', 'keys', 'focus', 'comments', 'taken', 'both', 'other', 'shared', 'last', 'outside', 'app', 'app2', 'app3', 'app4']) {
        await store.addProcess({ id, type: 'chat', promptPreview: id, fullPrompt: id, status: 'completed', startTime: new Date(), workingDirectory: folder, metadata: { type: 'chat', workspaceId: 'ws' }, conversationTurns: [] } as unknown as AIProcess);
    }
    store.close();
    /** The turn of each chat whose agent is at work. */
    const turns = new Map<string, Promise<ScriptedTurn>>();
    const rest = () => {
        for (const turn of turns.values()) {void turn.then(turn => turn.end(), () => {});}
        turns.clear();
    };
    const turnOf = (chat: string) => {
        // Only an agent that may change files runs apps, and those work one at a time.
        const mode = chat.startsWith('app') ? ChatMode.AUTOPILOT : ChatMode.ASK;
        if (mode === ChatMode.AUTOPILOT && !turns.has(chat)) {rest();}
        const turn = turns.get(chat) ?? chats.sendMessage({ chatId: chat, text: `work in ${chat}`, mode }).then(() => agent.turn(`work in ${chat}`));
        turns.set(chat, turn);
        return turn;
    };
    const tool = async (chat: string, name: string, args: object, stopAfter?: number): Promise<Answer> => {
        const turn = await turnOf(chat);
        const stop = stopAfter === undefined ? undefined : AbortSignal.timeout(stopAfter);
        return turn.call(name, args, stop).then(({ text, isError }) => (isError ? { text, error: text } : { text }), error => {
            if (!stop?.aborted) {throw error;}
            return { text: 'given up', error: 'given up' };
        });
    };
    const viewers: Viewer[] = [];
    return {
        run: async (command, { chat = 'agent', stopAfter } = {}) => {
            const answer = await tool(chat, 'browser', command, stopAfter);
            const shot = /saved: !\[screenshot\]\(<(.*)>\)/.exec(answer.text)?.[1];
            if (!shot) {return answer;}
            const picture = fs.readFileSync(shot);
            return { text: answer.text.replace(shot, picture[0] === 0xff ? `jpeg ${jpegSize(picture)}` : `png ${pngSize(picture)}`) };
        },
        rest,
        remove: async chat => {
            const turn = turns.get(chat);
            turns.delete(chat);
            (await turn)?.end();
            // It still counts as running for a moment.
            await vi.waitFor(() => chats.deleteChat({ id: chat }), 10_000);
        },
        app: async (args, chat = 'app') => {
            const { text, error } = await tool(chat, 'app_preview', args);
            return error === undefined ? JSON.parse(text) as Message : { error };
        },
        resolve: async chat => {
            const own = new SqliteProcessStore({ dbPath });
            await own.updateProcess(chat, { metadata: { type: 'chat', workspaceId: 'ws', threadResolution: { resolved: true, at: new Date().toISOString() } } as never });
            own.close();
        },
        folder,
        url: front.url,
        view: chat => {
            const viewer = new Viewer(front.url, chat);
            viewers.push(viewer);
            return viewer;
        },
        configure: async values => {
            const res = await fetch(`${front.url}/rpc/coc.v1.SettingService/UpdateSettings`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: { kind: 'SETTING_SCOPE_KIND_SERVER' }, values }),
            });
            expect(res.status).toBe(200);
        },
        crash: () => { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); },
        close: async () => {
            for (const viewer of viewers) {viewer.close();}
            await front.close();
            agent.close();
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        },
    };
}

/** What happened, with made-up ids numbered in the order they first show, and pictures by their size. */
function normalized(value: unknown): unknown {
    const ids = new Map<string, string>();
    return JSON.parse(JSON.stringify(value, (key, field) => {
        if (key === 'dataUrl') {return pngSize(Buffer.from(String(field).split(',')[1], 'base64'));}
        if (key === 'data' && typeof field === 'string') {
            const picture = Buffer.from(field, 'base64');
            return picture[0] === 0xff ? jpegSize(picture) : pngSize(picture);
        }
        return field;
    }).replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\b[0-9A-F]{32}\b/g, id => ids.get(id) ?? ids.set(id, `id-${ids.size}`).get(id)!));
}

describe.skipIf(why !== undefined)(`Rust front server browser${why ? ` [skipped: ${why}]` : ''}`, () => {
    const SECRET = '0123456789abcdef0123456789abcdef';
    let server: Server;
    let dir: string;
    let base: string;
    /** What pages reached on this machine, over HTTP and WebRTC. */
    const reached = { server: { http: 0, webRtc: 0 }, outside: { http: 0, webRtc: 0 } };
    const udp = {
        server: dgram.createSocket('udp4').on('message', () => { reached.server.webRtc++; }),
        outside: dgram.createSocket('udp4').on('message', () => { reached.outside.webRtc++; }),
    };
    const sites: net.Server[] = [];
    const listen = (server: net.Server) => {
        sites.push(server);
        return new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
    };

    beforeAll(async () => {
        for (const socket of Object.values(udp)) {await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve));}
        const local = await listen(http.createServer((request, response) => {
            if (request.url === '/reached/server') {reached.server.http++;}
            if (request.url === '/reached/outside') {reached.outside.http++;}
            if (request.url === '/probe') { response.writeHead(200, { 'content-type': 'text/html' }).end(probe(local, 'server', udp.server.address().port)); return; }
            // Slower than the wait for a navigation to begin.
            if (request.url === '/redirect') { setTimeout(() => response.writeHead(302, { location: 'https://outside.invalid/' }).end(), 150); return; }
            const page = PAGES[request.url!.replace(/\?.*/, '')]?.replace('PORT', String(local));
            response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '<title>Missing</title>missing');
        }));
        base = `http://localhost:${local}`;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-chromium-'));
        const site = await listen(https.createServer(tls!, (request, response) => {
            if (request.url === '/probe') { response.writeHead(200, { 'content-type': 'text/html' }).end(probe(local, 'outside', udp.outside.address().port)); return; }
            const names = (request.headers.cookie ?? '').split('; ').map(pair => pair.split('=')[0]).filter(Boolean).sort();
            response.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${request.headers.host}: ${names.join(' ') || 'signed out'}</title>`);
        }));
        const portFile = path.join(dir, 'proxy.port');
        const internet = await listen(testInternet(site, portFile));
        const browser = path.join(dir, 'chromium');
        fs.writeFileSync(browser, `#!/bin/sh
for option in "$@"; do case $option in --proxy-server=socks5://127.0.0.1:*)
    printf %s "\${option##*:}" > '${portFile}'
    exec '${executable}' --no-sandbox --ignore-certificate-errors "$@" --proxy-server=socks5://127.0.0.1:${internet};;
esac; done
echo $$ > "$COC_BROWSER_PID"
exec '${executable}' --no-sandbox --no-proxy-server --ignore-certificate-errors '--host-resolver-rules=MAP *.test 127.0.0.1:${site}' "$@"
`, { mode: 0o755 });
        server = await start(browser);
    }, 180_000);
    afterEach(() => server.rest());
    afterAll(async () => {
        await server?.close();
        for (const site of sites) { (site as http.Server).closeAllConnections?.(); site.close(); }
        for (const socket of Object.values(udp)) {socket.close();}
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /** What a snapshot keeps: the start of a long text or list, and no reference numbers. */
    const brief = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, field) => {
        if (['ref', 'document', 'frame', 'nextOffset'].includes(key)) {return undefined;}
        if (Array.isArray(field) && field[0]?.role) {return [`${field.length} elements`, ...field.slice(0, 10).map((element: Message) => `${element.role} ${element.name}`)];}
        if (typeof field !== 'string') {return field;}
        const text = field.replace(/\b[0-9A-F]{32}\b/g, 'TAB').replace(/\be\d+(?= \w+ ")/g, 'eN').replace(/\bref=e\d+/g, 'ref=eN').replace(/offset=\d+/g, 'offset=N');
        return text.length > 1500 ? `${text.slice(0, 1500)}...` : text;
    }).replaceAll(`:${new URL(base).port}`, ':PORT'));
    /** Runs a scenario; what it returns must match the snapshot. */
    async function logged(scenario: () => Promise<unknown>): Promise<any> {
        const seen = normalized(await scenario());
        expect(brief(seen)).toMatchSnapshot();
        return seen;
    }

    it('turns viewers away while the browser is off, and refuses unknown chats', async () => {
        const closed = await logged(async () => {
            // A turn has the tool when the browser is on as it begins.
            await server.configure({ 'browserControl.enabled': true });
            await server.run({ action: 'tabs' });
            await server.configure({ 'browserControl.enabled': false });
            const viewer = server.view('viewer');
            await expect.poll(() => viewer.closed).toBeDefined();
            const refused = await server.run({ action: 'tabs' });
            await server.configure({ 'browserControl.enabled': true, 'browserControl.serverBrowserEnabled': true, 'browserControl.shareSignInEnabled': true });
            const now = await admitted(server);
            await now.shows([]);
            const stranger = server.view('nobody');
            await expect.poll(() => stranger.closed).toBeDefined();
            now.send('null');
            now.send('no json');
            now.send({ type: 'input', tab: 'closed', input: { kind: 'text', text: 'x' } });
            now.send({ type: 'open', tab: 'v', url: 'https://outside.invalid/' });
            await now.has(1);
            const left = await now.shows([]);
            now.close();
            return [viewer.closed, refused, stranger.closed, now.got, left];
        });
        expect(closed[0]).toBe(4003);
        expect(closed[1].error).toBe('Browser control is disabled');
        expect(closed[2]).toBe(4001);
    }, 120_000);

    it('runs an agent\'s commands', async () => {
        const results = await logged(async () => {
            const out: Answer[] = [];
            const run = async (command: BrowserCommand, options = {}) => {
                const answer = await server.run(command, options);
                out.push(answer);
                return answer;
            };
            const ref = async (name: string): Promise<string> => {
                const found = elements(await run({ action: 'snapshot' })).find(({ line }) => line.includes(name));
                expect(found, name).toBeDefined();
                return found!.ref;
            };
            await run({ action: 'open', url: 'https://outside.invalid/' });
            await run({ action: 'request_human', text: 'help' });
            await run({ action: 'snapshot' });
            await run({ action: 'open', url: `${base}/` });
            await run({ action: 'snapshot', all: true });
            await run({ action: 'type', ref: await ref('Name'), text: 'Ada "é" 😀' });
            await run({ action: 'read' });
            await run({ action: 'select_option', ref: await ref('Color'), value: 'Blue' });
            await run({ action: 'read' });
            await run({ action: 'click', ref: 'e999999' });
            await run({ action: 'eval', js: '({ a: 1, title: document.title, list: [1n, NaN] }).title' });
            await run({ action: 'eval', js: 'NaN' });
            await run({ action: 'eval', js: 'Promise.reject(new Error("no luck"))' });
            await run({ action: 'scroll', direction: 'down' });
            await run({ action: 'wait', ms: 300 });
            await run({ action: 'eval', js: 'scrollY > 0' });
            await run({ action: 'press', key: 'Hyper+a' });
            await run({ action: 'press', key: 'Home' });
            await run({ action: 'wait', text: 'Home' });
            await run({ action: 'screenshot' });
            await run({ action: 'screenshot', ref: await ref('Name'), format: 'png' });
            await run({ action: 'click', ref: await ref('Second page') });
            await run({ action: 'navigate', direction: 'back' });
            await run({ action: 'navigate', direction: 'back' });
            await run({ action: 'navigate', direction: 'forward' });
            await run({ action: 'navigate', direction: 'reload' });
            await run({ action: 'open', url: `${base}/` });
            await run({ action: 'click', ref: await ref('Alert') });
            await run({ action: 'read' });
            await run({ action: 'click', ref: await ref('Outside') });
            await run({ action: 'click', ref: await ref('Redirect out') });
            await run({ action: 'open', url: `${base}/redirect` });
            await run({ action: 'open', url: 'http://127.0.0.1:1/' });
            // Chromium's own error page takes the place of the last one a moment later.
            await new Promise(resolve => setTimeout(resolve, 500));
            await run({ action: 'open', url: `${base}/` });
            await run({ action: 'wait', ms: 20_000 }, { stopAfter: 300 });
            await run({ action: 'tabs' });
            // A page blocked after its command ended is mentioned in the next one.
            await run({ action: 'open', url: `${base}/late` });
            await run({ action: 'click', ref: await ref('Leave later') });
            await new Promise(resolve => setTimeout(resolve, 1500));
            await run({ action: 'snapshot' });
            await run({ action: 'type', ref: await ref('Search'), text: 'a', submit: true });
            await run({ action: 'open', url: `${base}/`, newTab: true });
            await run({ action: 'click', ref: await ref('New window') });
            const tabs = async () => tabsOf(await server.run({ action: 'tabs' }));
            await expect.poll(async () => (await tabs()).map(({ title }) => title), { timeout: 10_000 }).toEqual(['Second', 'Home', 'Second']);
            await run({ action: 'select', tab: 'none' });
            const [first] = await tabs();
            await run({ action: 'select', tab: first.id });
            // Another chat has cookies of its own, and does not see these tabs.
            for (const command of [{ action: 'open', url: `${base}/second` }, { action: 'read' }, { action: 'select', tab: first.id }] as BrowserCommand[]) {await run(command, { chat: 'other' });}
            await server.remove('agent');
            return out;
        });
        const errors = (results as Answer[]).flatMap(({ error }) => error ?? []);
        expect(errors).toEqual([
            expect.stringContaining('opens only pages that machine serves'), expect.stringContaining('request_human'), 'No browser tab selected; use tabs, select or open',
            expect.any(String), expect.stringContaining('no luck'), 'Unknown key modifier: Hyper', 'No page to go back to',
            ...Array(3).fill(expect.stringContaining('Blocked: https://outside.invalid/')), expect.stringContaining('Could not open http://127.0.0.1:1/'), 'given up',
            'Browser tab not found; use tabs, select or open', 'Browser tab not found; use tabs, select or open',
        ]);
        expect((results as Answer[]).filter(({ text }) => text.includes('the page tried to leave'))).toHaveLength(1);
    }, 180_000);

    it('works in frames, also of another site, and reads long pages in parts', async () => {
        const results = await logged(async () => {
            const out: Answer[] = [];
            const run = async (command: BrowserCommand) => {
                const answer = await server.run(command, { chat: 'other' });
                out.push(answer);
                return answer;
            };
            await run({ action: 'open', url: `${base}/frames` });
            // Frames of another site load in a process of their own.
            await expect.poll(async () => (await server.run({ action: 'read' }, { chat: 'other' })).text.split('Press me').length, { timeout: 10_000 }).toBe(3);
            const frames = [...(await run({ action: 'frames' })).text.matchAll(/\[frame (\S+) \|/g)].map(([, id]) => ({ id }));
            for (const frame of frames.slice(1, 3)) {
                const inside = async (name: string) => elements(await run({ action: 'snapshot' })).find(({ frame: at, line }) => at === frame.id && line.includes(name))!.ref;
                await run({ action: 'click', ref: await inside('Press me') });
                await run({ action: 'type', ref: await inside('Inside'), text: 'typed' });
                await run({ action: 'eval', js: 'location.pathname', frame: frame.id });
                await run({ action: 'press', key: 'b', frame: frame.id });
                await run({ action: 'wait', text: 'typedb', frame: frame.id });
                await run({ action: 'read', frame: frame.id });
                await run({ action: 'scroll', direction: 'down', frame: frame.id });
            }
            await run({ action: 'read', frame: 'gone' });
            await run({ action: 'open', url: `${base}/long` });
            for (let offset = 0; offset < 24_000; offset += 8000) {await run({ action: 'read', offset });}
            await run({ action: 'click', ref: elements(await run({ action: 'snapshot' })).at(-1)!.ref });
            await run({ action: 'open', url: `${base}/second` });
            await run({ action: 'read', offset: 8000 });
            return out;
        });
        expect((results as Answer[]).flatMap(({ error }) => error ?? [])).toHaveLength(2);
        expect(JSON.stringify(results)).toContain('typedb');
    }, 180_000);

    it('shows and drives a page', async () => {
        const seen = await logged(async () => {
            const out: unknown[] = [];
            const viewer = server.view('viewer');
            await viewer.shows([]);
            viewer.send({ type: 'open', tab: 'v', url: `${base}/form` });
            out.push(await viewer.shows(['Form']));
            viewer.send({ type: 'watch', seq: 263, tab: 'v', width: 400, height: 300, scale: 2 });
            await expect.poll(() => viewer.frames.map(frame => frame.size), { timeout: 20_000 }).toContain('800x600');
            // Chromium may send a frame between the old size and the new one first, which is passed on.
            out.push([...new Set(viewer.frames.map(frame => `${frame.seq} ${frame.size}`))].slice(-2));
            viewer.mouse('v', 50, 20);
            await viewer.shows(['Clicked']);
            viewer.mouse('v', 50, 70);
            viewer.key('v', 'h');
            viewer.send({ type: 'input', tab: 'v', input: { kind: 'text', text: 'éllo' } });
            await viewer.shows(['Typed héllo']);
            viewer.key('v', 'a', { primary: true });
            viewer.key('v', 'x');
            await viewer.shows(['Typed x']);
            // A focused, untouched page sends nothing more.
            await expect.poll(async () => {
                const count = viewer.frames.length;
                await new Promise(resolve => setTimeout(resolve, 1200));
                return viewer.frames.length - count;
            }, { timeout: 20_000 }).toBe(0);
            // A window the page opens becomes a tab of its own.
            viewer.mouse('v', 20, 110);
            await viewer.shows(['Typed x', 'Second']);
            viewer.send({ type: 'navigate', tab: 'v', url: `${base}/second` });
            out.push(await viewer.shows(['Second', 'Second']));
            viewer.send({ type: 'nav', tab: 'v', action: 'back' });
            out.push(await viewer.shows(['Form', 'Second']));
            viewer.send({ type: 'nav', tab: 'v', action: 'back' });
            await viewer.has(1);
            viewer.send({ type: 'navigate', tab: 'v', url: 'https://outside.invalid/' });
            await viewer.has(2);
            // Pages outlive their viewers, and a view is opened once.
            viewer.close();
            const again = server.view('viewer');
            await again.shows(['Form', 'Second']);
            again.send({ type: 'open', tab: 'v', url: `${base}/second` });
            await new Promise(resolve => setTimeout(resolve, 300));
            again.send({ type: 'close', tab: 'v' });
            out.push(await again.shows(['Second']), viewer.got, again.got);
            again.close();
            return out;
        });
        expect(seen[1]).toEqual(['7 400x300', '7 800x600']);
    }, 180_000);

    it('presses the shortcut key and pastes on a page without a field', async () => {
        const viewer = server.view('keys');
        await viewer.shows([]);
        viewer.send({ type: 'open', tab: 'v', url: `${base}/keys` });
        await viewer.shows(['Keys']);
        viewer.send({ type: 'watch', seq: 1, tab: 'v', width: 400, height: 300, scale: 1 });
        viewer.key('v', 'a', { primary: true });
        viewer.key('v', 'b');
        viewer.send({ type: 'input', tab: 'v', input: { kind: 'text', text: 'pasted "é"' } });
        const held = process.platform === 'darwin' ? 'MetaLeft' : 'ControlLeft';
        await viewer.shows([`Keys +${held} +a -${held} -a +b -b pasted "é"`]);
        viewer.close();
    }, 90_000);

    it('focuses a field with Tab before pasting into it', async () => {
        const viewer = server.view('focus');
        await viewer.shows([]);
        viewer.send({ type: 'open', tab: 'v', url: `${base}/focus` });
        await viewer.shows(['Focus']);
        viewer.send({ type: 'watch', seq: 1, tab: 'v', width: 400, height: 300, scale: 1 });
        for (const event of ['down', 'up']) {
            viewer.send({ type: 'input', tab: 'v', input: { kind: 'key', event, key: 'Tab', code: 'Tab', keyCode: 9 } });
        }
        viewer.send({ type: 'input', tab: 'v', input: { kind: 'text', text: 'pasted' } });
        viewer.key('v', 'x');
        await viewer.shows(['Typed pastedx']);
        viewer.close();
    }, 90_000);

    it('takes comments and shows pins', async () => {
        const got = await logged(async () => {
            const viewer = server.view('comments');
            await viewer.shows([]);
            viewer.send({ type: 'open', tab: 'v', url: `${base}/tall` });
            const [{ url }] = await viewer.shows(['Tall']);
            expect(url).toContain('/tall');
            viewer.send({ type: 'watch', seq: 1, tab: 'v', width: 400, height: 300, scale: 1 });
            await expect.poll(() => viewer.frames.length, { timeout: 20_000 }).toBeGreaterThan(0);
            // Drawing a saved comment's pin also scrolls to it.
            const target = { selector: '#target', shadowHosts: [], tag: 'div', text: '' };
            viewer.send({ type: 'pins', tab: 'v', command: { pins: [{ id: 'c1', number: 4, state: 'open', target }, { id: 'c2', number: 5, state: 'open', target: { ...target, selector: '#missing', tag: 'nav', text: 'x' } }], reveal: 'c1' } });
            await viewer.has(1);
            viewer.send({ type: 'pins', tab: 'v', command: { pins: [{ id: 'c1', number: 4, state: 'lost', target }] } });
            await viewer.has(2);
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r1', action: 'start' });
            await viewer.has(3);
            const [{ id: tab }] = tabsOf(await server.run({ action: 'tabs' }, { chat: 'comments' }));
            const refused = await server.run({ action: 'select', tab }, { chat: 'comments' });
            // The target sits in the middle of the page now; its pin does not take the click.
            viewer.mouse('v', 90, 150);
            await viewer.has(4);
            viewer.send({ type: 'input', tab: 'v', input: { kind: 'text', text: 'Make it blue' } });
            for (const [key, code, keyCode] of [['Tab', 'Tab', 9], ['Enter', 'Enter', 13]] as const) {
                for (const event of ['down', 'up']) {viewer.send({ type: 'input', tab: 'v', input: { kind: 'key', event, key, code, keyCode } });}
            }
            await viewer.has(5);
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r1', action: 'remove', id: '1' });
            await viewer.has(6);
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r1', action: 'remove', id: 'x' });
            await viewer.has(7);
            // Another request ends the first, and picks one thing only.
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r2', action: 'start', pick: true });
            await viewer.has(9);
            viewer.mouse('v', 90, 150);
            await viewer.has(10);
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r2', action: 'stop' });
            await expect.poll(() => viewer.got.filter(message => message.event?.type === 'ended').length).toBe(2);
            // The mode ends with its document.
            viewer.send({ type: 'annotate', tab: 'v', requestId: 'r3', action: 'start' });
            await expect.poll(() => viewer.got.at(-1)?.event?.type).toBe('started');
            viewer.send({ type: 'navigate', tab: 'v', url: `${base}/second` });
            await expect.poll(() => viewer.got.at(-1)?.event).toMatchObject({ type: 'ended' });
            await viewer.shows(['Second']);
            viewer.close();
            await server.run({ action: 'select', tab }, { chat: 'comments' });
            return [refused, viewer.got, await server.run({ action: 'screenshot' }, { chat: 'comments' })];
        });
        expect(got[0].error).toContain('The user is commenting on this page');
        expect(got[1].flatMap((message: Message) => message.event?.events ?? []).map((event: Message) => [event.type, event.image?.dataUrl])).toEqual(
            expect.arrayContaining([['selection', '80x40'], ['comment', undefined], ['delete', undefined]]));
        expect(got[2].text).toContain('jpeg 400x300');
    }, 180_000);

    it('holds the agent back while a person has its pages', async () => {
        const chat = { chat: 'taken' };
        const viewer = server.view('taken');
        await viewer.shows([]);
        const opened = await server.run({ action: 'open', url: `${base}/form` }, chat);
        const [{ id: tab }] = await viewer.shows(['Form']);
        const click = () => server.run({ action: 'click', ref: elements(opened)[0].ref }, chat);
        viewer.send({ type: 'watch', seq: 1, tab, width: 400, height: 300, scale: 1 });
        viewer.send({ type: 'control', held: true });
        // Answered in order, so it is held by then.
        viewer.send({ type: 'navigate', tab, url: `${base}/focus` });
        await viewer.shows(['Focus']);
        let answered = false;
        const waiting = click().finally(() => { answered = true; });
        await new Promise(resolve => setTimeout(resolve, 1500));
        expect(answered).toBe(false);
        viewer.send({ type: 'control', held: false });
        expect((await waiting).error).toContain('The user took over the browser and has handed it back');
        expect((await click()).error).toContain('Take a snapshot');
        const seen = await server.run({ action: 'snapshot' }, chat);
        expect(seen.text).toContain('textbox');
        const typed = () => server.run({ action: 'type', ref: elements(seen)[0].ref, text: 'mine' }, chat);
        expect((await typed()).error).toBeUndefined();
        // Closing the connection hands them back too.
        viewer.send({ type: 'control', held: true });
        viewer.send({ type: 'navigate', tab, url: `${base}/second` });
        await viewer.shows(['Second']);
        const look = server.run({ action: 'read' }, chat);
        viewer.close();
        expect((await look).text).toContain('Second page');
    }, 120_000);

    it('shares pages with the agent', async () => {
        await logged(async () => {
            const [viewer, other] = [server.view('both'), server.view('other')];
            await viewer.shows([]);
            await server.run({ action: 'open', url: `${base}/form` }, { chat: 'both' });
            const [{ id: tab }] = tabsOf(await server.run({ action: 'tabs' }, { chat: 'both' }));
            const agents = await viewer.shows(['Form']);
            expect(agents[0].id).toBe(tab);
            viewer.send({ type: 'open', tab: 'mine', url: `${base}/second` });
            await viewer.shows(['Form', 'Second']);
            const tabs = await server.run({ action: 'tabs' }, { chat: 'both' });
            expect(other.titles()).not.toContain('Form');
            await server.remove('both');
            await viewer.shows([]);
            for (const open of [viewer, other]) {open.close();}
            return [agents, tabs];
        });
    }, 120_000);

    it('keeps a shared sign-in to the viewer that shared it', async () => {
        const cookie = (name: string, extra: Message = {}) => ({ name, value: 'yes', domain: 'example.test', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', ...extra });
        const got = await logged(async () => {
            const out: unknown[] = [];
            const [viewer, stranger] = [server.view('shared'), server.view('shared')];
            await Promise.all([viewer.shows([]), stranger.shows([])]);
            const share = (cookies: Message[], url = 'https://example.test/', key = SECRET) => viewer.send({ type: 'share', key, tab: 'local', url, cookies });
            share([cookie('sid')], undefined, 'short');
            share([cookie('foreign', { domain: 'other.test' })]);
            await viewer.has(2);
            share([cookie('sid')], 'http://example.test/');
            await viewer.has(3);
            share([cookie('sid'), cookie('__Host-strict', { sameSite: 'Strict' }), cookie('wide', { domain: '.example.test', sameSite: 'None' }), cookie('foreign', { domain: 'other.test' })]);
            const [page] = await viewer.shows(['example.test: __Host-strict sid wide']);
            await viewer.has(4);
            out.push(page, await server.run({ action: 'tabs' }, { chat: 'shared' }), await server.run({ action: 'select', tab: page.id }, { chat: 'shared' }));
            stranger.send({ type: 'resume', key: 'f'.repeat(32) });
            stranger.send({ type: 'navigate', tab: page.id, url: `${base}/second` });
            // Host-only cookies stay on their host, and other sites stay closed.
            viewer.send({ type: 'navigate', tab: page.id, url: 'https://app.example.test/' });
            await viewer.shows(['app.example.test: wide']);
            viewer.send({ type: 'navigate', tab: page.id, url: 'https://other.test/' });
            await viewer.has(5);
            // Found again with its key, and gone after Stop sharing.
            viewer.close();
            stranger.send({ type: 'resume', key: SECRET });
            await stranger.shows(['app.example.test: wide']);
            stranger.send({ type: 'stopSharing' });
            await stranger.shows([]);
            // Turning sharing off ends it as well.
            const last = server.view('shared');
            await last.shows([]);
            last.send({ type: 'share', key: SECRET, tab: 'local', url: 'https://example.test/', cookies: [cookie('fresh')] });
            await last.shows(['example.test: fresh']);
            await last.has(1);
            await server.configure({ 'browserControl.shareSignInEnabled': false });
            await last.shows([]);
            last.send({ type: 'share', key: SECRET, tab: 'local', url: 'https://example.test/', cookies: [cookie('late')] });
            await last.has(2);
            out.push(viewer.got, stranger.got, last.got);
            for (const open of [stranger, last]) {open.close();}
            return out;
        });
        expect(JSON.stringify(got)).not.toContain('yes');
        expect(got[3]).toHaveLength(5);
    }, 180_000);

    it('opens outside websites for people only, away from the agent and this machine', async () => {
        const chat = { chat: 'outside' };
        const viewer = server.view('outside');
        await viewer.shows([]);
        const failed = async (count: number) => (await viewer.has(count)).at(-1)!.message as string;
        expect(viewer.outside).toBe(false);
        viewer.send({ type: 'open', tab: 'v', url: 'https://news.test/' });
        expect(await failed(1)).toContain('opens only pages that machine serves');

        await server.configure({ 'browserControl.outsideSitesEnabled': true });
        await expect.poll(() => viewer.outside, { timeout: 10_000 }).toBe(true);
        // The control: a page of this machine reaches it.
        viewer.send({ type: 'open', tab: 'v', url: `${base}/probe` });
        await viewer.shows(['Probed']);
        expect(reached.server.http).toBeGreaterThan(0);
        expect(reached.server.webRtc).toBeGreaterThan(0);
        expect(tabsOf(await server.run({ action: 'tabs' }, chat)).map(tab => tab.title)).toEqual(['Probed']);
        viewer.send({ type: 'watch', seq: 7, tab: 'v', width: 400, height: 300 });
        await expect.poll(() => viewer.frames.length, { timeout: 10_000 }).toBeGreaterThan(0);

        // The page is replaced in place, and whoever watched it goes on watching.
        viewer.frames.length = 0;
        viewer.send({ type: 'navigate', tab: 'v', url: 'https://news.test/probe' });
        await expect.poll(() => viewer.tabs![0]?.url, { timeout: 30_000 }).toBe('https://news.test/probe#done');
        const [page] = await viewer.shows(['Probed']);
        expect(page.id).toBe('v');
        expect(viewer.frames.length).toBeGreaterThan(0);
        expect(viewer.frames.every(({ seq, size }) => seq === 7 && size === '400x300')).toBe(true);
        expect(reached.outside).toEqual({ http: 0, webRtc: 0 });
        viewer.send({ type: 'navigate', tab: 'v', url: 'https://news.test/' });
        await viewer.shows(['news.test: visited']);

        // The agent neither sees it nor may go there.
        expect(tabsOf(await server.run({ action: 'tabs' }, chat))).toEqual([]);
        expect((await server.run({ action: 'open', url: 'https://news.test/' }, chat)).error).toContain('opens only pages that machine serves');

        // Refused, or not there: the page stays.
        for (const [count, url, why] of [
            [2, 'http://169.254.169.254/latest/meta-data/', 'Only public websites open here'],
            [3, 'http://192.168.1.1/', 'Only public websites open here'],
            [4, 'file:///etc/passwd', 'Only public websites open here'],
            [5, 'https://nowhere.invalid/', 'Could not open https://nowhere.invalid/'],
        ] as const) {
            viewer.send({ type: 'navigate', tab: 'v', url });
            expect(await failed(count)).toContain(why);
        }

        // A page of this machine goes back to the chat's own window.
        viewer.send({ type: 'navigate', tab: 'v', url: `${base}/second` });
        await viewer.shows(['Second']);
        expect(tabsOf(await server.run({ action: 'tabs' }, chat)).map(tab => tab.title)).toEqual(['Second']);

        // Turned off, they close and forget their cookies.
        viewer.send({ type: 'navigate', tab: 'v', url: 'https://news.test/' });
        await viewer.shows(['news.test: visited']);
        await server.configure({ 'browserControl.outsideSitesEnabled': false });
        await viewer.shows([]);
        await server.configure({ 'browserControl.outsideSitesEnabled': true });
        await expect.poll(() => viewer.outside, { timeout: 10_000 }).toBe(true);
        viewer.send({ type: 'open', tab: 'w', url: 'https://news.test/' });
        await viewer.shows(['news.test: signed out']);
        viewer.close();
        await server.configure({ 'browserControl.outsideSitesEnabled': false });
    }, 180_000);

    it('starts a new browser after a crash', async () => {
        const crashed = await logged(async () => {
            const viewer = server.view('viewer');
            await server.run({ action: 'open', url: `${base}/second` }, { chat: 'viewer' });
            await viewer.shows(['Second', 'Second']);
            const waiting = server.run({ action: 'wait', ms: 20_000 }, { chat: 'viewer' });
            await new Promise(resolve => setTimeout(resolve, 300));
            server.crash();
            // The rest of the error is what Chromium last logged.
            const [error] = (await waiting).error!.split(':');
            const out = [error, await viewer.shows([]), await server.run({ action: 'open', url: `${base}/second` }, { chat: 'viewer' }), await viewer.shows(['Second'])];
            viewer.close();
            return out;
        });
        expect(crashed[0]).toBe('Chromium stopped (SIGKILL)');
    }, 120_000);

    it('disconnects viewers and ends the browser when it is turned off', async () => {
        const closed = await logged(async () => {
            const viewer = server.view('viewer');
            await viewer.shows(['Second']);
            await server.configure({ 'browserControl.serverBrowserEnabled': false });
            await expect.poll(() => viewer.closed).toBeDefined();
            await server.configure({ 'browserControl.serverBrowserEnabled': true });
            const again = await admitted(server);
            await again.shows([]);
            const opened = await server.run({ action: 'open', url: `${base}/second` }, { chat: 'last' });
            again.close();
            return [viewer.closed, opened];
        });
        expect(closed[0]).toBe(4003);
    }, 120_000);

    it('runs a chat\'s app and shows it to its viewers and its agent', async () => {
        await expect(server.app({ action: 'start', command: 'x' })).resolves.toEqual({ error: expect.any(String) });
        await server.configure({ 'browserControl.appPreviewEnabled': true });
        // The next turn has the tool.
        server.rest();
        const says = (viewer: Viewer) => viewer.got.filter(message => message.type === 'app');
        const output = (viewer: Viewer) => viewer.got.filter(message => message.type === 'appOutput').reduce((text, message) => (message.more ? text : '') + message.text, '');
        const answers = (url: string) => fetch(url).then(response => response.text(), () => 'nothing');
        fs.writeFileSync(path.join(server.folder, 'app.js'), `
            require('http').createServer((request, response) => {
                console.log('asked for ' + request.url);
                response.setHeader('content-type', 'text/html');
                response.end('<title>My app</title><button onclick="this.textContent=\\'Pressed\\'">Press</button>');
            }).listen(process.argv[2] || process.env.PORT, () => console.log('ready 😀 ' + Object.keys(process.env).filter(name => name.startsWith('COC_STORE_OWNER_'))));
        `);

        const viewer = server.view('app');
        await viewer.shows([]);
        viewer.send({ type: 'app', action: 'show', tab: 'app:app' });
        await expect.poll(() => says(viewer)).toEqual([{ type: 'app', status: 'stopped', command: '' }]);
        viewer.send({ type: 'app', action: 'start', tab: 'app:app' });
        await expect.poll(() => viewer.got.at(-1)).toEqual({ type: 'error', tab: 'app:app', message: 'No command yet: say what starts the app' });

        // The agent starts it, and the user sees it.
        const started = await server.app({ action: 'start', command: 'echo starting && node app.js {port}' });
        expect(started, JSON.stringify(started)).toMatchObject({ status: 'running', tab: expect.any(String), output: expect.stringMatching(/^starting\r?\nready 😀 \r?\n/) });
        const [tab] = await viewer.shows(['My app']);
        expect(tab).toMatchObject({ id: 'app:app', url: started.url });
        await expect.poll(() => says(viewer).slice(1).map(message => message.status)).toEqual(['starting', 'running']);
        await expect.poll(() => output(viewer)).toContain('asked for /');
        await server.run({ action: 'select', tab: started.tab }, { chat: 'app' });
        const [button] = elements(await server.run({ action: 'snapshot' }, { chat: 'app' }));
        expect((await server.run({ action: 'click', ref: button.ref }, { chat: 'app' })).text).toContain('"Pressed"');

        // A page that shows a phone tells its viewers where.
        viewer.send({ type: 'watch', seq: 1, tab: 'app:app', width: 402, height: 874 });
        await server.run({ action: 'eval', js: `document.body.innerHTML = '<div data-device-screen style="position:absolute;left:32px;top:59px;width:300px;height:600px"></div>'` }, { chat: 'app' });
        await expect.poll(() => viewer.got.filter(message => message.type === 'screen'), { timeout: 10_000 }).toEqual([
            { type: 'screen', tab: 'app:app', x: 32, y: 59, width: 300, height: 600, page: { width: 402, height: 874 } },
        ]);

        // The user runs it again: same address, same tab.
        viewer.send({ type: 'app', action: 'start', tab: 'app:app' });
        await expect.poll(() => says(viewer).slice(3).map(message => message.url ?? message.status).slice(-2), { timeout: 30_000 }).toEqual(['starting', started.url]);
        expect(await viewer.shows(['My app'])).toHaveLength(1);

        // Another chat of the repository is offered the command that worked, and only a changed one runs.
        const other = server.view('app2');
        await other.shows([]);
        other.send({ type: 'app', action: 'show', tab: 'app:app2' });
        await expect.poll(() => says(other)).toEqual([{ type: 'app', status: 'stopped', command: 'echo starting && node app.js {port}' }]);
        const second = await server.app({ action: 'start' }, 'app2');
        expect(second.status).toBe('running');
        expect(second.url).not.toBe(started.url);
        expect(await server.app({ action: 'start', command: 'echo broken; exit 3' }, 'app2')).toMatchObject({ status: 'failed', error: expect.stringContaining('3'), output: expect.stringContaining('broken') });
        expect(await answers(second.url)).toBe('nothing');

        viewer.send({ type: 'app', action: 'stop' });
        await expect.poll(() => says(viewer).at(-1)!.status, { timeout: 30_000 }).toBe('stopped');
        expect(await answers(started.url)).toBe('nothing');

        // It ends with its chat, and with the setting.
        const again = await server.app({ action: 'start' });
        await server.remove('app');
        await expect.poll(() => answers(again.url), { timeout: 30_000 }).toBe('nothing');
        const last = await server.app({ action: 'start', command: 'node app.js' }, 'app3');
        expect(await answers(last.url)).toContain('My app');
        await server.configure({ 'browserControl.appPreviewEnabled': false });
        await expect.poll(() => answers(last.url), { timeout: 30_000 }).toBe('nothing');
        await server.configure({ 'browserControl.appPreviewEnabled': true });
        await server.run({ action: 'tabs' }, { chat: 'app2' });
        await server.resolve('app2');
        expect((await server.app({ action: 'start', command: 'node app.js' }, 'app2')).error).toContain('resolved or archived');
        await server.configure({ 'browserControl.appPreviewEnabled': false });
        viewer.close();
        other.close();
    }, 180_000);

    it('shows a simulator of the Mac and does with it what its viewers ask', async () => {
        await server.configure({ 'browserControl.appPreviewEnabled': true });
        server.rest();
        const viewer = server.view('app4');
        await viewer.shows([]);
        const tab = 'app:app4';
        const ask = async (action: string, more: Message = {}) => {
            const before = viewer.got.length;
            viewer.send({ type: 'simulator', tab, action, ...more });
            return () => viewer.got.slice(before);
        };
        const answer = async (type: string, action: string, more?: Message) => {
            const got = await ask(action, more);
            return vi.waitFor(() => { const found = got().find(message => message.type === type); expect(found, JSON.stringify(got())).toBeDefined(); return found!; }, 20_000);
        };
        const log = path.join(server.folder, '..', 'said');
        const said = () => {
            const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
            fs.rmSync(log, { force: true });
            return text.trim().split('\n');
        };
        const state = () => viewer.got.filter(message => message.type === 'app').at(-1);
        const download = async ({ id }: Message) => {
            const response = await fetch(`${server.url}/api/raw?root=capture&id=${id}`);
            return [response.status, response.headers.get('content-disposition'), await response.text()];
        };

        const phone = { udid: 'U1', name: 'iPhone 17', os: 'iOS 26.0', family: 'phone', running: false };
        expect(await answer('simulators', 'list')).toEqual({ type: 'simulators', tab, devices: [phone] });
        expect(await answer('error', 'screenshot')).toMatchObject({ message: 'No simulator is attached' });
        expect((await server.app({ action: 'simulators' }, 'app4')).devices).toEqual([phone]);
        expect(await server.app({ action: 'attach', device: 'iPhone 17' }, 'app4')).toMatchObject({ status: 'running', attached: true, simulator: 'U1' });
        const attached = { status: 'running', attached: true, simulator: { udid: 'U1', running: true } };
        await expect.poll(state).toMatchObject(attached);
        expect(said()).toEqual(['bootstatus U1 -b']);

        await ask('press', { value: 'volume_up' });
        await ask('rotate', { value: 'right' });
        await expect.poll(() => fs.readFileSync(log, 'utf8')).toContain('landscape');
        expect(said().sort()).toEqual(['4 {"ack":1,"button":"volume_up","page":12,"usage":233}', '7 {"orientation":"landscape_left"}', 'from its own page', 'from its own page']);
        expect(await answer('error', 'press', { value: 'app_switcher' })).toMatchObject({ tab, message: 'No apps are open' });
        expect(await answer('simulatorSettings', 'setting', { name: 'appearance', value: 'dark' })).toMatchObject({ appearance: 'dark', textSize: 'large', contrast: false });
        expect(said()).toContain('ui U1 appearance dark');
        expect(await answer('simulatorText', 'copy')).toMatchObject({ text: 'copied' });
        // The app stays upright on the turned phone.
        expect((await answer('simulatorElements', 'elements')).elements[1]).toEqual({ id: 'ok', label: 'OK', role: 'button', x: 0.65, y: 0.25, width: 0.1, height: 0.1 });

        // Pictures and films are saved by whoever asked.
        const picture = await answer('simulatorFile', 'screenshot');
        expect(picture.name).toMatch(/^iPhone 17 .*\.png$/);
        expect(await download(picture)).toEqual([200, expect.stringContaining('iPhone 17'), 'a picture']);
        expect((await download({ id: 'other' }))[0]).toBe(404);
        await ask('record');
        await expect.poll(state).toMatchObject({ simulator: { recording: true } });
        expect((await download(await answer('simulatorFile', 'stopRecording')))[2]).toBe('a film');
        expect(state()!.simulator.recording).toBeUndefined();

        // Input that is not the user's is the agent's.
        await new Promise(resolve => setTimeout(resolve, 1600));
        await fetch(`${state()!.url}agent-taps`);
        await expect.poll(state).toMatchObject({ simulator: { agent: true } });
        await expect.poll(() => state()!.simulator.agent, { timeout: 10_000 }).toBeUndefined();

        await ask('shutDown');
        await expect.poll(state, { timeout: 20_000 }).toMatchObject({ status: 'stopped' });
        expect(said()).toContain('shutdown U1');
        await server.configure({ 'browserControl.appPreviewEnabled': false });
        viewer.close();
    }, 120_000);
});
