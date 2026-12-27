/**
 * The front path with real processes: the real coc-server binary serves this
 * built app on a temporary data dir; the controller sees it ready, and quit
 * drains it over stdin and leaves no process behind. Skipped (with the reason)
 * when coc-server or the app is not built or coc-server is not executable here.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { gunzipSync } from 'zlib';
import { NativeDatabase } from '@plusplusoneplusplus/coc-native';
import { attachOrStart, findFreePort, probeHealth, restartOnRequest, DEFAULT_HOST, type ServerHandle } from '../src/server-controller';
import { shutdownServer } from '../src/lifecycle';

const pkgRoot = path.join(__dirname, '..');
const entry = path.join(pkgRoot, 'dist', 'main.js');

function frontBinary(): string | undefined {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return (require('@plusplusoneplusplus/coc-native') as { findCocServerBinary(env: NodeJS.ProcessEnv): string | undefined })
            .findCocServerBinary({});
    } catch {
        return undefined;
    }
}

function unavailable(): string | undefined {
    const binary = frontBinary();
    if (!binary) {return 'no coc-server binary (npm run build:native -w packages/coc-native)';}
    try {
        fs.accessSync(binary, fs.constants.X_OK);
    } catch {
        return `${binary} is not executable`;
    }
    for (const built of [entry, path.join(pkgRoot, '..', 'coc', 'dist', 'server', 'core', 'build-info.js')]) {
        if (!fs.existsSync(built)) {return `${path.relative(pkgRoot, built)} is not built`;}
    }
    return undefined;
}

const why = unavailable();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-desktop-front-'));
let handle: ServerHandle | undefined;

afterAll(async () => {
    try { handle?.child?.kill('SIGKILL'); } catch { /* already gone */ }
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe.skipIf(why !== undefined)(`desktop server through coc-server${why ? ` [skipped: ${why}]` : ''}`, () => {
    it('starts, serves and drains on quit with nothing left running', async () => {
        const output: string[] = [];
        const port = await findFreePort(DEFAULT_HOST, 0);
        handle = await attachOrStart({
            dataDir,
            attachPort: port,
            appEntryPath: entry,
            frontBinary: frontBinary(),
            onServerOutput: (chunk) => output.push(String(chunk)),
            startTimeoutMs: 90_000,
        });
        expect(handle).toMatchObject({ started: true, port });
        expect(handle.requestShutdown).toBeTypeOf('function');

        const health = await (await fetch(`${handle.url}/api/health`)).json() as { status?: string };
        expect(health.status).toBe('ok');
        const runtime = await (await fetch(`${handle.url}/rpc/coc.v1.ServerService/GetServer`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        })).json() as { server?: { bindAddress?: string } };
        expect(runtime.server?.bindAddress).toBe(DEFAULT_HOST);

        const child = handle.child!;
        const outcome = await shutdownServer(handle, { timeoutMs: 30_000 });
        expect(outcome, output.join('')).toBe('drained');
        expect(child.exitCode, output.join('')).toBe(0);
        expect(await probeHealth(DEFAULT_HOST, port)).toBe(false);
        expect(output.join('')).toContain('[coc-server] ready');
    }, 120_000);

    it('comes back on the same port, twice, when asked to restart', async () => {
        const output: string[] = [];
        const options = {
            dataDir: path.join(dataDir, 'restart'),
            attachPort: await findFreePort(DEFAULT_HOST, 0),
            appEntryPath: entry,
            frontBinary: frontBinary(),
            onServerOutput: (chunk: string | Buffer) => { output.push(String(chunk)); },
            startTimeoutMs: 90_000,
        };
        const server = handle = await attachOrStart(options);
        const { port } = server;
        let restarts = 0;
        const failures: unknown[] = [];
        restartOnRequest(server, options, { isQuitting: () => false, onRestarted: () => { restarts++; }, onFailed: err => failures.push(err) });
        for (const round of [1, 2]) {
            const before = server.child!;
            const answer = await fetch(`${server.url}/rpc/coc.v1.ServerService/RestartServer`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            expect(answer.status, output.join('')).toBe(200);
            await expect.poll(() => restarts + failures.length, { timeout: 90_000 }).toBe(round);
            expect(failures, output.join('')).toEqual([]);
            expect(before.exitCode).toBe(75);
            expect(server.port).toBe(port);
            expect(await probeHealth(DEFAULT_HOST, port)).toBe(true);
        }
        expect(await shutdownServer(server, { timeoutMs: 30_000 }), output.join('')).toBe('drained');
        expect(await probeHealth(DEFAULT_HOST, port)).toBe(false);
    }, 300_000);
});

describe.skipIf(why !== undefined)(`the chats of the last release that kept them in Node${why ? ` [skipped: ${why}]` : ''}`, () => {
    interface Chat { title: string; pinned: boolean; archived: boolean; messages: { role: string; parts: { text?: string }[] }[] }

    /** Start on `chats`, read every chat, and quit: what was read, and what the servers printed. */
    async function read(chats: string): Promise<{ chats: Record<string, Chat>; log: string }> {
        const output: string[] = [];
        const server = handle = await attachOrStart({
            dataDir: chats,
            attachPort: await findFreePort(DEFAULT_HOST, 0),
            appEntryPath: entry,
            frontBinary: frontBinary(),
            env: {},
            onServerOutput: chunk => { output.push(String(chunk)); },
            startTimeoutMs: 90_000,
        });
        const call = async (method: string, body: object) => {
            const answer = await fetch(`${server.url}/rpc/coc.v1.ChatService/${method}`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
            expect(answer.status, output.join('')).toBe(200);
            return await answer.json() as Record<string, unknown>;
        };
        const found: Record<string, Chat> = {};
        // 40 older chats and a new one with a second message.
        for (const id of [...Array.from({ length: 40 }, (_, n) => `queue_17977${100_000 + n}-old${n}`), 'queue_1798115818169-hrfju24']) {
            const { chat } = await call('GetChat', { id }) as { chat: { title: string; pinned?: boolean; archived?: boolean } };
            found[id] = { title: chat.title, pinned: chat.pinned ?? false, archived: chat.archived ?? false, ...await call('ListMessages', { chatId: id }) as { messages: Chat['messages'] } };
        }
        expect(await shutdownServer(server, { timeoutMs: 30_000 }), output.join('')).toBe('drained');
        return { chats: found, log: output.join('') };
    }

    /** What the release wrote of a chat, read from its file. */
    function written(database: string, id: string): { pinned: boolean; archived: boolean; asked: string[] } {
        const db = new NativeDatabase(database);
        try {
            const chat = db.prepare('SELECT pinned_at, archived FROM processes WHERE id = ?').get(id) as { pinned_at: string | null; archived: number };
            const turns = db.prepare("SELECT content FROM conversation_turns WHERE process_id = ? AND role = 'user' ORDER BY turn_index").all(id) as { content: string }[];
            return { pinned: chat.pinned_at !== null, archived: Boolean(chat.archived), asked: turns.map(({ content }) => content) };
        } finally {
            db.close();
        }
    }

    it('move by themselves, once, and lose nothing', async () => {
        const chats = path.join(dataDir, 'release');
        fs.mkdirSync(chats);
        const packed = path.join(pkgRoot, '..', 'coc-native', 'rust', 'server', 'tests', 'fixtures', 'release-3.5.91.db.gz');
        const release = path.join(dataDir, 'release.db');
        for (const file of [release, path.join(chats, 'processes.db')]) {fs.writeFileSync(file, gunzipSync(fs.readFileSync(packed)));}

        const moved = await read(chats);
        expect(moved.log).toContain('moving the chat database: done');
        for (const [id, { pinned, archived, messages }] of Object.entries(moved.chats)) {
            const before = written(release, id);
            // The backup is what the release wrote.
            expect(written(path.join(chats, 'processes.db.before-rust'), id)).toEqual(before);
            expect(before.asked).not.toEqual([]);
            const asked = messages.filter(({ role }) => role === 'ROLE_USER').map(({ parts }) => parts.map(({ text }) => text ?? '').join(''));
            expect({ pinned, archived, asked }).toEqual(before);
        }
        expect(JSON.stringify(moved.chats)).toContain('検索の並び順');

        const again = await read(chats);
        expect(again.log).not.toContain('moving the chat database');
        expect(again.chats).toEqual(moved.chats);
    }, 480_000);
});
