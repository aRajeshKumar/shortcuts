/**
 * Canvas extensions in coc-server: the tools of a chat on extensions that use
 * the real SDK, then whole servers that open a saved canvas. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Client } from '@connectrpc/connect';
import { fromJson } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatMode, ChatService, FileService, ProjectService, RootKind, SettingScopeKind, SettingService, createCocClient, createCocTransport, recordDocumentId } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { generatedOwnerRoot, listGeneratedPackages, sessionWorkspacePath } from '@plusplusoneplusplus/coc-native';
import { CanvasStore } from '../helpers/stores/canvas-store';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rpcAddRepo, rustFrontUnavailable, startRustFront, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const COC = path.resolve(__dirname, '../..');
const COUNTER = path.join(COC, 'test/fixtures/canvas-extensions/minimal/extension.mjs');
const SESSION = path.join(COC, 'test/fixtures/canvas-extensions/session-tools/extension.mjs');

const ws = 'ws-canvas';
const owner = { workspaceId: ws, processId: 'chat/one' };
const COUNTER_ID = `${ws}:counter/counter`;
/** The counter at `url` answers no more. Another program may have its port by now. */
const expectGone = async (url: string) =>
    expect(await fetch(url).then(answer => answer.json()).catch(() => null) ?? {}).not.toHaveProperty('count');

describe.skipIf(why !== undefined)(`Rust front canvas extensions${why ? ` [skipped: ${why}]` : ''}`, () => {
    describe('the tools of a chat', () => {
        let agent: ScriptedAgent;
        let front: RustFront;
        let root: string, data: string, repo: string, source: string;
        let store: SqliteProcessStore, canvasStore: CanvasStore;
        let chats: Client<typeof ChatService>;
        let files: Client<typeof FileService>;
        /** The chat whose agent is at work: a repo has one that may write. */
        let working: { chat: string; turn: ScriptedTurn } | undefined;
        const status = async (id: string) => (await store.getProcess(id))?.status;
        const rest = async () => {
            const { chat, turn } = working ?? {};
            working = undefined;
            turn?.end();
            if (chat) {await vi.waitFor(async () => expect(await status(chat)).not.toBe('running'), 10_000);}
        };
        const turnOf = async (chat: string) => {
            if (working?.chat !== chat) {
                await rest();
                await chats.sendMessage({ chatId: chat, workspaceId: ws, text: `work in ${chat}`, mode: ChatMode.AUTOPILOT });
                working = { chat, turn: await agent.turn(`work in ${chat}`) };
            }
            return working.turn;
        };
        /** What the agent of `chat` gets from a tool. */
        const call = async (name: string, args: object = {}, chat = owner.processId) => {
            const { text } = await (await turnOf(chat)).call(name, args);
            return JSON.parse(text) as any;
        };
        const open = (args: object = {}, chat = owner.processId) => call('manage_canvas', { action: 'open', canvasId: COUNTER_ID, ...args }, chat);
        const act = (instanceId: string, actionName: string, input?: object) => call('invoke_canvas_action', { instanceId, actionName, ...(input ? { input } : {}) });
        const publish = (args: object = {}) => call('extension_canvas', { sourcePath: source, declaredCanvasId: 'counter', input: { count: 4 }, ...args });
        const instance = (id: string) => JSON.parse(canvasStore.getCanvas(ws, id)!.content);
        const shown = async (url: string) => (await fetch(url)).json();
        const addChat = (id: string) => store.addProcess({ id, type: 'chat', status: 'completed', promptPreview: 'Canvas', fullPrompt: 'Canvas', conversationTurns: [],
            startTime: new Date(), workingDirectory: repo, metadata: { type: 'chat', workspaceId: ws, mode: 'autopilot' } } as never);
        /** As a page opens a saved canvas. */
        const reopen = async (canvasId: string, reload = false) => {
            const { file: _, content: _c, $typeName: _t, ...opened } = await files.runCanvas({
                root: { kind: RootKind.ARTIFACTS }, path: recordDocumentId(ws, canvasId), op: { case: 'openExtension', value: { reload } },
            });
            return opened;
        };
        /** As a page opens an extension's canvas in a chat. */
        const openByKey = (extensionKey: string) => files.runCanvas({
            root: { kind: RootKind.ARTIFACTS, name: owner.processId, repoId: ws }, op: { case: 'openExtension', value: { extensionKey } },
        });
        const enable = (on: boolean) => createCocClient(SettingService, createCocTransport({ baseUrl: front.url })).updateSettings({
            scope: { kind: SettingScopeKind.SERVER }, values: { 'canvasExtensions.enabled': fromJson(ValueSchema, on) },
        });

        beforeEach(async () => {
            root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc canvas ext ')));
            [data, repo] = [path.join(root, 'data'), path.join(root, 'repo')];
            const folder = path.join(repo, '.github', 'extensions', 'counter');
            fs.mkdirSync(folder, { recursive: true });
            fs.copyFileSync(COUNTER, path.join(folder, 'extension.mjs'));
            source = path.join(repo, 'generated.mjs');
            fs.copyFileSync(COUNTER, source);
            // The extensions load the SDK of the coc package.
            fs.mkdirSync(path.join(root, 'node_modules/@plusplusoneplusplus'), { recursive: true });
            fs.symlinkSync(COC, path.join(root, 'node_modules/@plusplusoneplusplus/coc'), 'junction');
            agent = await ScriptedAgent.start();
            front = await startWithoutNode(root, ws, { disabledLlmTools: [] }, 'canvasExtensions:\n  enabled: true\n', { ...agent.env, COC_CANVAS_EXT_IDLE_TTL_MS: '1500' });
            const transport = createCocTransport({ baseUrl: front.url });
            chats = createCocClient(ChatService, transport);
            files = createCocClient(FileService, transport);
            store = new SqliteProcessStore({ dbPath: path.join(data, 'processes.db') });
            await store.registerWorkspace({ id: ws, name: 'canvas', rootPath: repo });
            await addChat(owner.processId);
            await addChat('chat/two');
            canvasStore = new CanvasStore(data);
        }, 60_000);
        afterEach(async () => {
            working = undefined;
            store?.close();
            await front?.close();
            agent?.close();
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }, 60_000);

        it('lists, opens, uses, closes and reopens a canvas of the repo', async () => {
            const { canvases } = await call('list_canvas_capabilities');
            expect(canvases).toEqual([expect.objectContaining({ id: COUNTER_ID, extensionKey: `${ws}:counter`, displayName: 'Counter' })]);
            const opened = await open({ instanceId: 'one', input: { zebra: 1, count: 5 } });
            expect(opened).toEqual({ success: true, canvasId: expect.any(String), instanceId: 'one', reused: false, title: 'Counter',
                url: expect.stringContaining('http://127.0.0.1:'), embed: `canvas://${opened.canvasId}` });
            expect(instance(opened.canvasId)).toEqual({ extensionKey: `${ws}:counter`, canvasId: 'counter', instanceId: 'one', input: { zebra: 1, count: 5 }, title: 'Counter' });
            expect(await shown(opened.url)).toEqual({ count: 5 });
            expect(await act('one', 'increment')).toEqual({ success: true, result: 6 });
            expect(await act('one', 'error')).toEqual({ success: false, error: { code: 'counter_error', message: 'Counter failed' } });

            // The chat has one counter, whatever the id.
            expect(await open()).toMatchObject({ canvasId: opened.canvasId, instanceId: 'one', reused: true });
            expect(await open({ instanceId: 'other' })).toMatchObject({ canvasId: opened.canvasId, instanceId: 'one', reused: true });
            expect((await open({}, 'chat/two')).canvasId).not.toBe(opened.canvasId);

            expect(await call('manage_canvas', { action: 'close', instanceId: 'one' })).toEqual({ success: true, instanceId: 'one' });
            expect(await call('manage_canvas', { action: 'close', instanceId: 'one' })).toEqual({ success: true, instanceId: 'one' });
            expect(instance(opened.canvasId).closed).toBe(true);
            await expectGone(opened.url);
            const again = await reopen(opened.canvasId);
            expect(again).toEqual({ instanceId: 'one', url: expect.any(String), embed: `canvas://${opened.canvasId}`, extensionKey: `${ws}:counter` });
            expect(instance(opened.canvasId).closed).toBeUndefined();
            expect(await shown(again.url!)).toEqual({ count: 5 });
            expect(await openByKey(`${ws}:counter`)).toMatchObject({ instanceId: 'one', extensionKey: `${ws}:counter` });
        }, 60_000);

        it('says what is wrong with a call', async () => {
            const opened = await open({ instanceId: 'one' });
            expect(opened).toMatchObject({ success: true, instanceId: 'one' });
            const { instanceId } = opened;
            const message = async (name: string, args: unknown) => (await call(name, args)).error;
            const failed = (text: string) => ({ code: 'canvas-extension-error', message: text });
            expect(await message('manage_canvas', { action: 'open', canvasId: 'ws:none/x' })).toEqual(failed('Unknown canvas: ws:none/x'));
            expect(await message('manage_canvas', { action: 'open', canvasId: `${ws}:counter/none` })).toEqual(failed(`Unknown canvas: ${ws}:counter/none`));
            expect(await message('manage_canvas', { action: 'open' })).toEqual(failed('canvasId must be a non-empty string'));
            expect(await message('manage_canvas', { action: 'open', canvasId: COUNTER_ID, input: [] })).toEqual(failed('input must be an object'));
            expect(await message('manage_canvas', { action: 'open', canvasId: COUNTER_ID, instanceId: ' ' })).toEqual(failed('instanceId must be a non-empty string'));
            expect(await message('manage_canvas', {})).toEqual(failed('action must be "open", "close" or "reload"'));
            expect(await message('manage_canvas', { action: 'close' })).toEqual(failed('instanceId must be a non-empty string'));
            expect(await message('manage_canvas', { action: 'close', instanceId, input: {} })).toEqual(failed('input is not supported for action "close"'));
            expect(await message('manage_canvas', { action: 'reload', instanceId: 'none' })).toEqual(failed('Unknown canvas instance: none'));
            expect((await message('manage_canvas', { action: 'delete', instanceId })).message).toBeTruthy();
            expect(await message('invoke_canvas_action', { instanceId })).toEqual(failed('actionName must be a non-empty string'));
            expect(await message('invoke_canvas_action', { instanceId, actionName: 'x', input: 1 })).toEqual(failed('input must be an object'));
            await call('manage_canvas', { action: 'close', instanceId });
            expect(await message('invoke_canvas_action', { instanceId, actionName: 'increment' })).toEqual(failed('Canvas instance is closed; reopen it with manage_canvas action "open"'));
            expect(await message('manage_canvas', { action: 'reload', instanceId })).toEqual(failed('Canvas instance is closed; reopen it before reloading'));
            await expect(openByKey('none')).rejects.toThrow('Canvas extension is unavailable: none');
        }, 60_000);

        it('answers what an extension asks about its conversation', async () => {
            await open({ instanceId: 'one' });
            const asked = act('one', 'callbacks');
            const question = await agent.turn('How many?');
            question.say('Three');
            question.end();
            expect(await asked).toMatchObject({ success: true, result: { messageId: expect.any(String), answer: 'Three' } });
            const waits = async () => (await store.getProcess(owner.processId))!.pendingMessages!.map(({ content }) => content);
            expect(await waits()).toEqual([`[Canvas extension ${ws}:counter]\n\nhi`]);
            expect(await act('one', 'tool-script')).toMatchObject({ success: true, result: { ok: true, result: 7 } });
            const environment = (await act('one', 'environment')).result;
            expect(environment).toMatchObject({ sessionId: owner.processId, home: path.join(data, 'canvas-ext', 'home'), cwd: repo });
        }, 60_000);

        it('reloads changed files, and says in the open views when that fails', async () => {
            const { canvasId, url } = await open({ instanceId: 'one', input: { count: 2 } });
            const file = path.join(repo, '.github', 'extensions', 'counter', 'extension.mjs');
            fs.writeFileSync(file, fs.readFileSync(COUNTER, 'utf8').replace("title: 'Counter', url", "title: 'Renamed', url"));
            expect(await call('manage_canvas', { action: 'reload', instanceId: 'one' })).toEqual({
                success: true, canvasId, instanceId: 'one', reused: true, title: 'Renamed', url: expect.any(String), embed: `canvas://${canvasId}`,
                extensionKey: `${ws}:counter`, refreshedCanvasIds: [canvasId],
            });
            expect(instance(canvasId)).toMatchObject({ title: 'Renamed', input: { count: 2 }, runtimeReload: { id: expect.any(String) } });
            await expectGone(url);
            fs.writeFileSync(file, 'process.exit(3);');
            await expect(reopen(canvasId, true)).rejects.toThrow();
            expect(instance(canvasId).runtimeReload).toEqual({ id: expect.any(String), error: expect.any(String) });
            fs.copyFileSync(COUNTER, file);
            expect(await shown((await reopen(canvasId, true)).url!)).toEqual({ count: 2 });
        }, 60_000);

        it('starts a crashed or idle extension again with its open canvases', async () => {
            await open({ instanceId: 'one', input: { count: 7 } });
            const pid = async () => (await act('one', 'environment')).result.pid as number;
            const first = await pid();
            expect(await act('one', 'crash')).toMatchObject({ success: false });
            expect(await act('one', 'increment')).toEqual({ success: true, result: 8 });
            const second = await pid();
            expect(second).not.toBe(first);
            // It stays while a canvas is open, and goes some time after the last one closed.
            await new Promise(resolve => setTimeout(resolve, 2_000));
            expect(await pid()).toBe(second);
            await call('manage_canvas', { action: 'close', instanceId: 'one' });
            await vi.waitFor(() => expect(() => process.kill(second, 0)).toThrow(), 10_000);
            expect(await open()).toMatchObject({ instanceId: 'one', reused: true });
        }, 60_000);

        it('publishes a canvas an agent wrote, replaces and deletes it', async () => {
            const created = await publish();
            expect(created).toEqual({ success: true, canvasId: expect.stringMatching(/^generated-/), instanceId: expect.any(String),
                extensionKey: expect.stringMatching(`^generated/${ws}/`), declaredCanvasId: 'counter', revision: 1, embed: `canvas://${created.canvasId}` });
            expect(await act(created.instanceId, 'increment')).toEqual({ success: true, result: 5 });
            await act(created.instanceId, 'workspace-write', { value: 'durable' });

            expect((await publish({ canvasId: created.canvasId, expectedRevision: 9 })).error)
                .toEqual({ code: 'revision-conflict', message: 'Read the canvas and retry with its current revision' });
            fs.writeFileSync(source, 'not JavaScript @');
            expect((await publish({ canvasId: created.canvasId, expectedRevision: 1 })).error).toMatchObject({ code: 'invalid-input' });
            fs.writeFileSync(source, fs.readFileSync(COUNTER, 'utf8').replace("id: 'counter'", "id: 'different'"));
            expect((await publish({ canvasId: created.canvasId, expectedRevision: 1 })).error)
                .toEqual({ code: 'invalid-input', message: 'Requested or retained declaration is missing' });
            // The published one ran on through all that.
            expect(await act(created.instanceId, 'increment')).toEqual({ success: true, result: 6 });

            fs.writeFileSync(source, fs.readFileSync(COUNTER, 'utf8').replace("title: 'Counter', url", "title: 'Second', url"));
            const replaced = await publish({ canvasId: created.canvasId, expectedRevision: 1, input: { count: 1 } });
            expect(replaced).toMatchObject({ success: true, canvasId: created.canvasId, instanceId: created.instanceId, revision: 2 });
            expect(instance(created.canvasId)).toMatchObject({ title: 'Second', input: { count: 1 } });
            expect(await act(created.instanceId, 'workspace-read')).toEqual({ success: true, result: 'durable' });
            expect(listGeneratedPackages(data, owner)).toHaveLength(1);

            expect(await call('manage_canvas', { action: 'delete', instanceId: created.instanceId })).toEqual({ success: true, removedCanvasIds: [created.canvasId] });
            expect(listGeneratedPackages(data, owner)).toEqual([]);
            expect(canvasStore.listCanvases(ws)).toEqual([]);
        }, 60_000);

        it('a new version that fails once it runs leaves the old one, to reload first', async () => {
            const created = await publish();
            fs.writeFileSync(source, fs.readFileSync(COUNTER, 'utf8').replace('async open(ctx) {', "async open(ctx) { throw new Error('no window');"));
            expect((await publish({ canvasId: created.canvasId, expectedRevision: 1 })).error.message).toContain('no window');
            expect(listGeneratedPackages(data, owner)[0].status).toBe('failed');
            expect(instance(created.canvasId).runtimeReload.error).toBe('Replacement failed. Reload to retry committed source.');
            expect((await act(created.instanceId, 'increment')).error.message).toBe('Publication failed; explicitly reload the canvas before invoking an action');
            expect(await call('manage_canvas', { action: 'reload', instanceId: created.instanceId })).toMatchObject({ success: true });
            expect(await act(created.instanceId, 'increment')).toEqual({ success: true, result: 5 });
        }, 60_000);

        it('a chat stopped while it publishes ends the candidate and leaves nothing', async () => {
            const started = path.join(repo, 'started');
            fs.writeFileSync(source, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(started)}, String(process.pid)); setInterval(() => {}, 1000); await new Promise(() => {});`);
            const pending = publish().catch((error: unknown) => error);
            await vi.waitFor(() => expect(fs.readFileSync(started, 'utf8')).toMatch(/\d/), 10_000);
            const pid = Number(fs.readFileSync(started, 'utf8'));
            await chats.stopChat({ id: owner.processId });
            await pending;
            await rest();
            await vi.waitFor(() => {
                expect(() => process.kill(pid, 0)).toThrow();
                expect(listGeneratedPackages(data, owner)).toEqual([]);
            }, 10_000);
            expect(canvasStore.listCanvases(ws)).toEqual([]);
            fs.copyFileSync(COUNTER, source);
            expect(await publish()).toMatchObject({ success: true });
        }, 60_000);

        it('offers the tools and commands that extensions bring', async () => {
            fs.mkdirSync(path.join(repo, '.github', 'extensions', 'tools'));
            fs.copyFileSync(SESSION, path.join(repo, '.github', 'extensions', 'tools', 'extension.mjs'));
            const turn = await turnOf(owner.processId);
            expect(await turn.call('echo_tool', { text: 'hi' })).toMatchObject({ text: 'echo:hi', isError: false });
            expect(await turn.call('fail_tool', {})).toMatchObject({ text: 'tool broke', isError: true });
            const run = (name: string) => chats.runCommand({ chatId: owner.processId, name });
            expect((await run('ok')).handled).toBe(true);
            expect((await run('none')).handled).toBe(false);
            await expect(run('boom')).rejects.toThrow('command broke');
        }, 60_000);

        it('turning extensions off stops them, and on again brings the canvases back', async () => {
            const opened = await open({ instanceId: 'one' });
            expect(opened).toMatchObject({ success: true });
            const { url, canvasId } = opened;
            await enable(false);
            await vi.waitFor(() => expectGone(url), 10_000);
            // The agent at work may ask on, and the next turn has no such tools.
            expect((await call('list_canvas_capabilities')).error.message).toBe('Canvas extensions are disabled');
            await rest();
            expect(await (await turnOf(owner.processId)).call('list_canvas_capabilities', {})).toMatchObject({ text: 'Unknown tool: list_canvas_capabilities', isError: true });
            await enable(true);
            await rest();
            expect(await act('one', 'increment')).toEqual({ success: true, result: 1 });
            expect(canvasStore.getCanvas(ws, canvasId)).toBeTruthy();
        }, 60_000);

        it('archived and deleted chats lose their extensions and files', async () => {
            const first = await publish();
            await act(first.instanceId, 'workspace-write', { value: 'mine' });
            const second = await open({ instanceId: 'two' }, 'chat/two');
            const state = sessionWorkspacePath(data, owner);
            expect(fs.existsSync(state)).toBe(true);
            await vi.waitFor(() => chats.deleteChat({ id: owner.processId }), 10_000);
            await vi.waitFor(() => {
                expect(fs.existsSync(state)).toBe(false);
                expect(fs.existsSync(generatedOwnerRoot(data, owner))).toBe(false);
                expect(canvasStore.getCanvas(ws, first.canvasId)).toBeNull();
            }, 10_000);
            expect(await shown(second.url)).toEqual({ count: 0 });

            await rest();
            await chats.updateChat({ chat: { id: 'chat/two', archived: true }, updateMask: { paths: ['archived'] } });
            await vi.waitFor(() => expectGone(second.url), 10_000);
            expect(canvasStore.getCanvas(ws, second.canvasId)).toBeTruthy();
        }, 60_000);

        it('a repo that is removed takes its canvases and their files with it', async () => {
            const { canvasId, instanceId } = await publish();
            expect(await act(instanceId, 'increment')).toEqual({ success: true, result: 5 });
            const { url } = await reopen(canvasId);
            await rest();
            await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).deleteRepo({ id: ws });
            await vi.waitFor(() => expectGone(url), 10_000);
            await vi.waitFor(() => expect(listGeneratedPackages(data, owner)).toEqual([]), 10_000);
        }, 60_000);
    });

    /** Runs `use` on a whole server; `open` adds a repo with a chat, opens its saved canvas and answers its address; `reopen` opens that again. */
    async function withSavedCanvas(owners: Record<string, string>, use: (front: RustFront, open: () => Promise<string>, reopen: () => Promise<string>) => Promise<void>) {
        const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-canvas-repo-')));
        const front = await startRustFront('127.0.0.1', { ...owners }, false, undefined, ['canvasExtensions:', '  enabled: true']);
        try {
            const folder = path.join(root, '.github', 'extensions', 'counter');
            fs.mkdirSync(folder, { recursive: true });
            fs.copyFileSync(COUNTER, path.join(folder, 'extension.mjs'));
            let run: () => Promise<string>;
            await use(front, async () => {
                const { id: workspaceId } = await rpcAddRepo(front.url)(root, 'Canvas');
                const store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
                try {
                    await store.addProcess({ id: 'canvas-chat', type: 'chat', status: 'completed', promptPreview: 'Canvas',
                        fullPrompt: 'Canvas', startTime: new Date(), metadata: { type: 'chat', workspaceId } });
                } finally {
                    store.close();
                }
                const saved = new CanvasStore(front.dataDir).createCanvas({
                    workspaceId, processId: 'canvas-chat', type: 'copilot-extension', title: 'Counter', editor: 'ai',
                    content: JSON.stringify({ extensionKey: `${workspaceId}:counter`, canvasId: 'counter', instanceId: 'one', input: { count: 41 }, title: 'Counter' }),
                });
                const files = createCocClient(FileService, createCocTransport({ baseUrl: front.url }));
                run = async () => {
                    const opened = await files.runCanvas({
                        root: { kind: RootKind.ARTIFACTS }, path: recordDocumentId(workspaceId, saved.id), op: { case: 'openExtension', value: {} },
                    });
                    expect(opened).toMatchObject({ instanceId: 'one', extensionKey: `${workspaceId}:counter` });
                    expect(await (await fetch(opened.url!)).json()).toEqual({ count: 41 });
                    return opened.url!;
                };
                return run();
            }, () => run());
        } finally {
            await front.close();
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }
    }

    it('a saved canvas ends when its chat is archived or deleted', async () => {
        await withSavedCanvas({}, async (front, open, saved) => {
            const chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));
            const ended = (url: string) => vi.waitFor(() => expectGone(url), { timeout: 20_000, interval: 100 });
            const url = await open();
            const { chat } = await chats.updateChat({ chat: { id: 'canvas-chat', archived: true }, updateMask: { paths: ['archived'] } });
            expect(chat!.archived).toBe(true);
            await ended(url);
            await chats.updateChat({ chat: { id: 'canvas-chat', archived: false }, updateMask: { paths: ['archived'] } });
            const again = await saved();
            await chats.deleteChat({ id: 'canvas-chat' });
            await ended(again);
        });
    }, 90_000);

    it('a whole server opens a saved canvas and ends it when it stops', async () => {
        await withSavedCanvas({}, async (front, open) => {
            const url = await open();
            await front.close();
            await expectGone(url);
        });
    }, 90_000);

    it('a saved canvas ends when the server is killed', async () => {
        await withSavedCanvas({}, async (front, open) => {
            const url = await open();
            await front.kill();
            await vi.waitFor(() => expectGone(url), { timeout: 20_000, interval: 100 });
        });
    }, 90_000);

    it('a wipe closes the canvases and lets new ones open', async () => {
        await withSavedCanvas({}, async (front, open) => {
            const url = await open();
            const wiped = await fetch(`${front.url}/rpc/coc.v1.ServerService/WipeData`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            expect(wiped.status, await wiped.text()).toBe(200);
            await expectGone(url);
            await open();
        });
    }, 90_000);

    describe('what an extension says to its chat', () => {
        const cleanups: (() => Promise<void> | void)[] = [];
        afterEach(async () => {
            for (const cleanup of cleanups.splice(0).reverse()) {await cleanup();}
        }, 60_000);

        /** A server with a finished chat, whose repo has an extension with `/say` and `/ask`. */
        async function setUp() {
            const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-canvas-says-')));
            cleanups.push(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
            const folder = path.join(root, '.github', 'extensions', 'says');
            fs.mkdirSync(folder, { recursive: true });
            fs.writeFileSync(path.join(folder, 'extension.mjs'), `
                import { joinSession } from '@github/copilot-sdk/extension';
                const session = await joinSession({ commands: [
                    { name: 'say', description: 'Says it.', handler: async ({ args }) => { await session.send({ prompt: args }); } },
                    { name: 'ask', description: 'Says it and waits.', handler: async ({ args }) => { await session.sendAndWait({ prompt: args }); } },
                ] });`);
            const serve = (dataDir?: string) => startRustFront('127.0.0.1', {}, false, dataDir, ['canvasExtensions:', '  enabled: true']);
            let front = await serve();
            cleanups.push(() => front.close());
            const { id: workspaceId } = await rpcAddRepo(front.url)(root, 'Canvas');
            const store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
            cleanups.push(() => store.close());
            await store.addProcess({ id: 'chat', type: 'chat', status: 'completed', promptPreview: 'x', fullPrompt: 'x', startTime: new Date(),
                metadata: { type: 'chat', workspaceId, provider: 'claude', mode: 'autopilot' }, conversationTurns: [] } as never);
            const db = store.getDatabase();
            return {
                store,
                row: (sql: string) => db.prepare(sql).get(),
                /** Why the command failed, or nothing. */
                run: (name: string, args: string) => createCocClient(ChatService, createCocTransport({ baseUrl: front.url })).runCommand({ chatId: 'chat', name, args })
                    .then(({ handled }) => { expect(handled).toBe(true); }, (error: Error) => error.message),
                async restart() {
                    await front.kill();
                    front = await serve(front.dataDir);
                },
                /** The messages of the chat once none waits and nothing runs. */
                async said(count: number) {
                    const turns = async () => ((await store.getProcess('chat'))!.conversationTurns ?? []).filter(turn => turn.role === 'user').map(({ content }) => content.replaceAll(workspaceId, 'WS'));
                    await vi.waitFor(async () => {
                        expect((await turns()).length).toBeGreaterThanOrEqual(count);
                        expect((await store.getProcess('chat'))!.pendingMessages ?? []).toEqual([]);
                        expect(db.prepare("SELECT count(*) AS n FROM queue_tasks WHERE status IN ('queued', 'running')").get()).toEqual({ n: 0 });
                    }, { timeout: 60_000, interval: 50 });
                    return turns();
                },
            };
        }
        const message = (text: string) => `[Canvas extension WS:says]\n\n${text}`;

        it('gets a turn, or the extension hears why not', async () => {
            const host = await setUp();
            expect(await host.run('say', 'look')).toBeUndefined();
            expect(await host.said(1)).toEqual([message('look')]);
            // No agent is signed in here: the failed turn is an end too.
            expect(await host.run('ask', 'look')).toBeUndefined();
            expect(await host.said(2)).toEqual([message('look'), message('look')]);
            expect(await host.run('say', ' ')).toContain('non-empty prompt');
            await host.store.updateProcess('chat', { status: 'cancelled' });
            expect(await host.run('say', 'still there?')).toContain('has been stopped');
            expect(await host.said(2)).toEqual([message('look'), message('look')]);
        }, 120_000);

        it.each([
            { cutOff: 'once it waits', kill: "SELECT 1 FROM documents WHERE collection = 'chat-message-receipts'" },
            { cutOff: 'once it has its task', kill: "SELECT 1 FROM queue_tasks WHERE id LIKE 'pending-chat-%'" },
        ])('arrives once when the servers are killed $cutOff', async ({ kill }) => {
            const host = await setUp();
            const asked = host.run('say', 'look');
            await vi.waitFor(() => expect(host.row(kill)).toBeDefined(), { timeout: 60_000, interval: 1 });
            await host.restart();
            await asked;
            const said = await host.said(1);
            expect(said.filter(text => !text.startsWith('Continue where you left off'))).toEqual([message('look')]);
        }, 120_000);
    });
});
