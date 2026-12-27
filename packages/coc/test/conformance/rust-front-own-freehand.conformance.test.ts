/**
 * Freehand chats on a coc-server without a Node server: the reply is stored, a message sent while a turn
 * runs waits for it, Stop ends the turn and its agent, and a chat goes on with its session, also after a
 * restart. Freehand is coc-native's mock ACP agent. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChatService, createCocClient, createCocTransport, ExtensionService, ProjectService, Role } from '@plusplusoneplusplus/coc-api';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const MOCK = path.resolve(__dirname, '../../../coc-native/rust/core/tests/fixtures/acp_turn/mock-agent.mjs');
const why = process.platform === 'win32' ? 'the fake freehand is a script, not an executable, on Windows' : rustFrontUnavailable();
const REPO = 'ws-own-freehand';

describe.skipIf(why !== undefined)(`Freehand without Node${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let front: RustFront;

    const client = <T extends Parameters<typeof createCocClient>[0]>(service: T) => createCocClient(service, createCocTransport({ baseUrl: front.url }));
    const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });
    const start = () => startWithoutNode(dir, REPO, {}, 'freehand:\n  enabled: true\n', {
        COC_FREEHAND_PATH: path.join(dir, 'freehand'), FREEHAND_HOME: path.join(dir, 'freehand-home'),
    });

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-own-freehand-')));
        // Lists one model; as an agent, writes down its process and its parent.
        fs.writeFileSync(path.join(dir, 'freehand'), `#!/bin/sh\n[ "$1" = models ] && echo 'mock-1  (Mock one)' && exit\necho "$$ $PPID" >> "${dir}/agents"\nexec "${process.execPath}" "${MOCK}" "$@"\n`, { mode: 0o755 });
        front = await start();
        await client(ProjectService).createRepo({ id: REPO, rootPath: path.join(dir, 'repo'), name: 'Freehand' });
    }, 90_000);

    afterAll(async () => {
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    const chat = async (text: string) =>
        (await client(ChatService).createChat({ repoId: REPO, text, title: 'Freehand', model: { provider: 'freehand', model: 'mock-1' } })).chat!.id;
    const send = (chatId: string, text: string) => client(ChatService).sendMessage({ chatId, text });
    const replies = async (chatId: string) => (await client(ChatService).listMessages({ chatId })).messages
        .filter(message => message.role === Role.ASSISTANT)
        .map(message => message.parts.map(part => part.kind.case === 'text' ? part.kind.value : '').join(''));
    /** What the agent of the chat's next turn is started with. */
    const info = async (chatId: string) => {
        const before = (await replies(chatId)).length;
        await send(chatId, 'INFO');
        return until(async () => JSON.parse((await replies(chatId))[before]) as { turns: number; argv: string[]; mcpServers: string[] });
    };
    const running = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
    /** Every agent started so far, by process id, with its parent's. */
    const agents = () => fs.readFileSync(path.join(dir, 'agents'), 'utf8').trim().split('\n')
        .map(line => line.split(' ').map(Number)).map(([pid, parent]) => ({ pid, parent }));

    it('is offered with its models, and answers a question outside any chat', async () => {
        const { extension } = await client(ExtensionService).getExtension({ id: 'provider:freehand' });
        expect(extension!.agentProvider!.models.map(({ name }) => name)).toEqual(['Mock one']);
        const { response } = await client(ExtensionService).queryModel({ provider: 'freehand', prompt: 'hello', model: 'mock-1' });
        expect(response).toBe('Echo: hello');
    }, 60_000);

    it('stores a reply, and goes on with the session and CoC\'s tools', async () => {
        const id = await chat('hello');
        await until(async () => expect((await replies(id)).join()).toContain('Echo: '));
        const told = await info(id);
        expect(told).toMatchObject({ turns: 2, argv: ['--model', 'mock-1', 'acp'] });
        expect(told.mcpServers).toContain('coc_llm_tools');
        expect(new Set(agents().map(({ parent }) => parent))).toEqual(new Set([front.pid]));
        await send(id, 'COCLIST');
        await until(async () => expect((await replies(id)).at(-1)).toContain('ask_user'));
    }, 90_000);

    it('has a message wait for the turn that runs', async () => {
        const id = await chat('SLOW3000 first');
        await until(() => send(id, 'second'));
        expect((await replies(id)).join()).not.toContain('second');
        await until(async () => expect(await replies(id)).toEqual([expect.stringContaining('first'), expect.stringContaining('second')]));
    }, 90_000);

    it('ends the turn and its agent on Stop, and the chat goes on, also after a restart', async () => {
        const id = await chat('HANG');
        await until(async () => expect((await replies(id)).join()).toContain('working...'));
        const { pid } = agents().at(-1)!;
        expect(running(pid)).toBe(true);
        await client(ChatService).stopChat({ id });
        await until(() => expect(running(pid)).toBe(false));
        await send(id, 'after the stop');
        await until(async () => expect((await replies(id)).at(-1)).toContain('after the stop'));

        await front.kill();
        front = await start();
        expect((await info(id)).turns).toBe(2);

        const next = await chat('HANG');
        await until(async () => expect((await replies(next)).join()).toContain('working...'));
        const last = agents().at(-1)!.pid;
        await front.kill();
        await until(() => expect(running(last)).toBe(false));
    }, 120_000);
});
