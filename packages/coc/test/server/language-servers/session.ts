/**
 * One real language server, started by coc-server for a project and spoken to
 * as an editor does, over `/ws/language-server`, with plain `file:` URIs.
 */

import { createCocClient, createCocTransport, ExtensionService, ProjectService } from '@plusplusoneplusplus/coc-api';
import type { LanguageServerDefinition } from '@plusplusoneplusplus/coc-shared/coc';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { WebSocket } from 'ws';
import { startRustFront, type RustFront } from '../../conformance/targets';
import { safeRm } from '../../helpers/safe-rm';

const PRESETS = path.resolve(__dirname, '../../../../coc-native/rust/core/src/language_servers/presets.json');
const presets = JSON.parse(fs.readFileSync(PRESETS, 'utf8')) as LanguageServerDefinition[];

/** The definition CoC ships for `id`. */
export function languageServerPreset(id: string): LanguageServerDefinition {
    return presets.find((preset) => preset.id === id)!;
}

/** Writes a repo's language servers where coc-server reads them. */
export function writeLanguageServers(dataDir: string, repoId: string, config: { definitions: LanguageServerDefinition[]; disabled?: string[] }): void {
    const folder = path.join(dataDir, 'repos', repoId);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'language-servers.json'), JSON.stringify(config));
}

/** The capability inside `coc-lsp-external://<resourceId>/<displayName>`. */
export function parseExternalResourceUri(uri: string): { resourceId: string; displayName: string } | undefined {
    const match = /^coc-lsp-external:\/\/([^/?#]+)\/([^/?#]*)/.exec(uri);
    return match ? { resourceId: decodeURIComponent(match[1]), displayName: decodeURIComponent(match[2]) } : undefined;
}

export async function waitFor(check: () => boolean | Promise<boolean>, what = 'condition', timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

/** A message of the browser protocol; suites read the fields they expect. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Message = { type: string } & Record<string, any>;

function mapStrings(value: unknown, map: (text: string) => string): unknown {
    if (typeof value === 'string') return map(value);
    if (Array.isArray(value)) return value.map((item) => mapStrings(item, map));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [map(key), mapStrings(item, map)]));
    }
    return value;
}

/** What an editor is told about its language server; suites read the fields they expect. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SessionState = { sessionId: string; status: string; detail?: string; displayName: string; runtime?: string } & Record<string, any>;

/** Beside it coc-server finds the packages of `packages/coc`, such as Pyright; `dist` may not be built. */
const ENTRY = path.resolve(__dirname, '../../../src/index.ts');

export class LanguageServerSession {
    private readonly dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-lsp-session-data-'));
    private readonly received: Message[] = [];
    private readonly fileRoot: string;
    private readonly listeners: { method: string; handler: (params: unknown) => void }[] = [];
    private server?: RustFront;
    private socket?: WebSocket;
    private attachment?: Message;
    private nextId = 1;

    constructor(private readonly options: {
        definition: LanguageServerDefinition;
        rootPath: string;
        /** The document that starts the server. */
        document: string;
        startTimeoutMs: number;
        requestTimeoutMs: number;
    }) {
        this.fileRoot = `${pathToFileURL(options.rootPath).href}/`;
    }

    async start(): Promise<void> {
        const { definition, rootPath, document, startTimeoutMs } = this.options;
        writeLanguageServers(this.dataDir, 'ws', {
            definitions: [definition],
            disabled: presets.map(({ id }) => id).filter((id) => id !== definition.id),
        });
        fs.writeFileSync(path.join(this.dataDir, 'config.yaml'), 'terminal:\n  enabled: false\nskills:\n  autoUpdate: false\n  defaultSkills: []\n');
        const server = this.server = await startRustFront('127.0.0.1', {}, false, this.dataDir, [], ENTRY);
        const transport = createCocTransport({ baseUrl: server.url });
        await createCocClient(ProjectService, transport).createRepo({ id: 'ws', rootPath, name: 'Project' });

        const socket = this.socket = new WebSocket(`${server.url.replace('http:', 'ws:')}/ws/language-server?workspaceId=ws&editingSessionId=editor`);
        socket.on('message', (raw: Buffer) => this.hear(JSON.parse(raw.toString()) as Message));
        await new Promise<void>((resolve, reject) => { socket.once('open', () => resolve()).once('error', reject); });
        this.send({ type: 'lsp-attach', requestId: 'attach', path: document });
        const [first] = await this.wait((m) => m.requestId === 'attach', 'the attachment');
        if (first.type !== 'lsp-attached') throw new Error(`${first.reason}: ${first.detail}`);
        this.attachment = first;

        // coc-server gives a server 20 s to start. On a loaded machine one can
        // need longer, and then the editor's Retry starts it again.
        const deadline = Date.now() + startTimeoutMs;
        const settled = (): boolean => !['disabled', 'starting'].includes(this.getState().status);
        await waitFor(settled, 'the server to start', startTimeoutMs);
        while (this.getState().status === 'timeout' && Date.now() < deadline) {
            await createCocClient(ExtensionService, transport).retryLanguageServer({ repoId: 'ws', sessionId: this.getState().sessionId });
            await waitFor(settled, 'the server to start again', startTimeoutMs);
        }
        const { status, detail } = this.getState();
        if (status !== 'ready' && status !== 'indexing') throw new Error(`${status}: ${detail}\n${server.log()}`);
    }

    getState(): SessionState {
        return this.received.filter((m) => m.sessionKey === this.attachment!.sessionKey && m.state).at(-1)!.state as SessionState;
    }

    onNotification(method: string, handler: (params: unknown) => void): void {
        this.listeners.push({ method, handler });
    }

    sendNotification(method: string, params?: unknown): void {
        this.send({ type: 'lsp-notify', attachmentId: this.attachment!.attachmentId, method, params: this.toBrowser(params) });
    }

    async sendRequest<T = unknown>(method: string, params?: unknown): Promise<T> {
        const id = `request-${this.nextId++}`;
        this.send({ type: 'lsp-request', attachmentId: this.attachment!.attachmentId, id, method, params: this.toBrowser(params) });
        const [{ error, result }] = await this.wait((m) => m.type === 'lsp-response' && m.id === id, `the ${method} answer`, this.options.requestTimeoutMs);
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        return this.toHost(result) as T;
    }

    async dispose(): Promise<void> {
        this.socket?.close();
        const { server } = this;
        // A stop, not a kill: coc-server ends its language servers first.
        if (server) await server.endedBy(async () => { process.kill(server.pid, 'SIGTERM'); });
        await safeRm(this.dataDir);
    }

    private send(message: Message): void {
        this.socket!.send(JSON.stringify(message));
    }

    private hear(message: Message): void {
        this.received.push(message);
        if (message.type !== 'lsp-notification') return;
        for (const { method, handler } of this.listeners) {
            if (method === message.method) handler(this.toHost(message.params));
        }
    }

    private async wait(match: (message: Message) => boolean, what: string, timeoutMs = 20_000): Promise<Message[]> {
        let found: Message[] = [];
        await waitFor(() => (found = this.received.filter(match)).length > 0, what, timeoutMs + 5_000);
        return found;
    }

    private toBrowser(value: unknown): unknown {
        return mapStrings(value, (text) => (text.startsWith(this.fileRoot) ? `coc-file://ws/${text.slice(this.fileRoot.length)}` : text));
    }

    private toHost(value: unknown): unknown {
        return mapStrings(value, (text) => (text.startsWith('coc-file://ws/') ? this.fileRoot + text.slice('coc-file://ws/'.length) : text));
    }
}
