/**
 * What coc-server tells a chat's model besides the message itself: the system
 * message, the skills, the tools that are off, and the blocks around the
 * message, as the scripted Copilot, Claude and Codex get them. The snapshots
 * give each block of text once and later name it by its number.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@connectrpc/connect';
import { fromJson, type JsonObject } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { ChatService, SettingScopeKind, SettingService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { DocumentCollection, createRepoGroup } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore, type AIProcess } from '@plusplusoneplusplus/forge';
import { rustFrontUnavailable, type RustFront } from './targets';
import { installFakeCodex, startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const PROVIDERS = ['copilot', 'claude', 'codex'] as const;
type Provider = typeof PROVIDERS[number];
const IMAGE = 'data:image/png;base64,iVBORw0KGgo=';
const CONFIG = [
    'chat:', '  globalSystemPrompt: "Be kind — always."', 'codex:', '  enabled: true',
    'features:', '  defaultChatStyle: terse', '  chatStylePrompts:', '    direct: "Every step, please."', '',
].join('\n');

describe.skipIf(why !== undefined).each(PROVIDERS)(`Rust front turn prompt of %s${why ? ` [skipped: ${why}]` : ''}`, provider => {
    /** A model that takes images: Copilot has to be told one. */
    const SEES: JsonObject = provider === 'copilot' ? { model: 'fake-large' } : {};
    let dir: string;
    let dataDir: string;
    let store: SqliteProcessStore;
    let front: RustFront;
    let chats: Client<typeof ChatService>;
    let project: { id: string; rootPath: string };
    const at = (...parts: string[]) => path.join(dir, ...parts);
    const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    };
    const log = () => at({ copilot: 'cli.log', claude: 'claude.log', codex: 'codex.log' }[provider]);

    /** Every block of text seen so far, by its number. */
    const blocks: string[] = [];
    const masked = (text: string) => text.replaceAll(dir, 'DIR').replaceAll(project.id, 'PROJECT')
        // A thread's title comes a moment after its first turn.
        .replace(/^- ".*" \(thread:/gm, '- "TITLE" (thread:').replace(/(skills-effective\/)[0-9a-f]+/g, '$1HASH')
        .replace(/queue_[0-9a-z-]+|\d{13}-[0-9a-z]+/g, 'CHAT').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
        .replace(/http:\/\/127\.0\.0\.1:\d+/g, 'URL').replace(/(paste[^\s`"')]*?)[0-9a-f-]{8,}[^\s`"')]*/g, '$1').replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, 'WHEN');
    const shown = (text: string) => masked(text).split(/\n{2,}/).map(block => {
        const known = blocks.indexOf(block);
        if (block.length < 40) {return block;}
        return known >= 0 ? `#${known}` : `#${blocks.push(block) - 1} ${block.length > 4_000 ? `${block.slice(0, 200)}… ${block.length} characters` : block}`;
    });

    interface Told { chatId: string; prompt: string; system: string; skills: string[]; off: string[]; excluded: string[]; folders: string[] }

    /** What the agent was told in the turn just run: only what CoC decides, not how each program is started. */
    function told(): Omit<Told, 'chatId'> {
        const lines = fs.readFileSync(log(), 'utf8').split('\n').filter(Boolean);
        const list = (value: unknown) => (value as string[] | undefined) ?? [];
        if (provider === 'codex') {
            const params = (method: string) => {
                const line = lines.filter(line => line.startsWith(`${method} `) && !line.includes('Summarise the following ')).at(-1);
                return line ? JSON.parse(line.slice(line.indexOf('{'))) as Record<string, any> : undefined;
            };
            const turn = params('turn/start')!;
            const input = turn.input as { type: string; text?: string }[];
            // The system message is in front of the prompt.
            const prompt = input.map(part => part.text ?? `<${part.type}>`).join('\n\n');
            return {
                prompt, system: '',
                skills: [], off: [], excluded: [], folders: list(turn.sandboxPolicy?.writableRoots),
            };
        }
        const records = lines.map(line => JSON.parse(line) as { pid?: number; method?: string; params?: any; message?: any; type?: string });
        if (provider === 'copilot') {
            const send = records.filter(line => line.method === 'session.send' && !String(line.params.prompt).startsWith('Summarise the following ')).at(-1)!;
            const session = records.filter(line => /^session\.(create|resume)$/.test(line.method ?? '') && line.params.sessionId === send.params.sessionId).at(-1)?.params ?? {};
            return {
                prompt: `${send.params.prompt}${(send.params.attachments ?? []).map((one: { type: string }) => `\n\n<${one.type}>`).join('')}`, system: String(session.systemMessage?.content ?? ''),
                skills: list(session.skillDirectories), off: list(session.disabledSkills), excluded: list(session.excludedTools), folders: list(session.instructionDirectories),
            };
        }
        // The process that names the chat keeps no session.
        const start = records.filter(line => line.method === 'start' && !line.params.includes('--no-session-persistence')).at(-1)!;
        const own = records.filter(line => line.pid === start.pid);
        const text = JSON.stringify(own);
        const user = own.map(line => line.params?.message ?? line.message ?? (line as any).params).filter(message => message?.role === 'user').at(-1);
        const parts = typeof user?.content === 'string' ? [{ type: 'text', text: user.content }] : (user?.content ?? []) as { type: string; text?: string }[];
        const hello = own.map(line => line.params?.request ?? line.params).find(request => request?.subtype === 'initialize') ?? {};
        const all = (name: string) => start.params.flatMap((value: string) => (value.startsWith(`${name}=`) ? [value.slice(name.length + 1)] : []));
        expect(user, text.slice(0, 2_000)).toBeDefined();
        return {
            prompt: parts.map(part => part.text ?? `<${part.type}>`).join('\n\n'), system: String(hello.appendSystemPrompt ?? all('--append-system-prompt')[0] ?? ''),
            skills: all('--plugin-dir'), off: [], excluded: all('--disallowedTools'), folders: all('--add-dir'),
        };
    }

    /** What the tests keep of a turn, for the snapshot. */
    const seen: Record<string, unknown> = {};
    async function turn(name: string, start: () => Promise<string>): Promise<Told> {
        fs.rmSync(log(), { force: true });
        const chatId = await start();
        await vi.waitFor(async () => {
            const chat = await store.getProcess(chatId);
            if (chat?.status === 'failed') {throw new Error(`${name}: ${chat.error}`);}
            expect(chat?.status, name).toBe('completed');
            // The chat of a next message is still completed when it is sent.
            expect(fs.existsSync(log()), name).toBe(true);
            expect(told, name).not.toThrow();
        }, { timeout: 30_000, interval: 30 });
        const found = told();
        const { prompt, system, ...lists } = found;
        seen[name] = {
            prompt: shown(prompt), system: shown(system),
            ...Object.fromEntries(Object.entries(lists).filter(([, value]) => value.length > 0).map(([key, value]) => [key, value.map(one => masked(one).replace(/[0-9a-f]{12,}/g, 'HASH'))])),
        };
        return { chatId, ...found };
    }
    const expectSnapshot = () => {
        const kept = { ...seen };
        for (const name of Object.keys(seen)) {delete seen[name];}
        expect(kept).toMatchSnapshot();
    };

    /** A first message; `payload` on top of a plain Ask chat in the repo. */
    const first = (name: string, { model, ...payload }: JsonObject = {}, type = 'chat') => turn(name, async () => {
        const full = { kind: 'chat', mode: 'ask', prompt: 'Look at the parser', workspaceId: 'repo', workingDirectory: at('repo'), provider, ...payload };
        for (const key of Object.keys(full)) {if (full[key as keyof typeof full] === null) {delete full[key as keyof typeof full];}}
        return (await chats.createChat({ task: { type, ...(full.workspaceId ? { repoId: full.workspaceId } : {}), payload: full, displayName: 'A chat', config: model ? { model } : {} } as JsonObject })).chat!.id;
    });

    let next = 0;
    interface Later { payload?: JsonObject; metadata?: Record<string, unknown>; chat?: Partial<AIProcess>; folder?: string; from?: Provider }
    /** A message to a chat that has had one answer. */
    const later = (name: string, { payload = {}, metadata = {}, chat = {}, folder = at('repo'), from = provider }: Later = {}) => turn(name, async () => {
        const id = `later-${next++}`;
        const said = (turnIndex: number, role: 'user' | 'assistant', content: string) => ({ role, content, turnIndex, timeline: [], timestamp: new Date(1_790_000_000_000 + turnIndex * 60_000) });
        await store.addProcess({
            id, type: 'chat', promptPreview: 'A chat', title: 'A chat', fullPrompt: 'Look at the parser', status: 'completed', startTime: new Date(1_790_000_000_000), endTime: new Date(1_790_000_100_000),
            workingDirectory: folder, conversationTurns: [said(0, 'user', 'Look at the parser'), said(1, 'assistant', 'It reads tokens.')],
            ...chat, metadata: { type: 'chat', provider: from, workspaceId: 'repo', mode: 'ask', ...metadata },
        } as unknown as AIProcess);
        return again(id, payload, String(metadata.workspaceId ?? 'repo'));
    });
    /** The next message of a chat. */
    async function again(chatId: string, { text = 'And the lexer?', ...options }: JsonObject = {}, workspaceId = 'repo') {
        await chats.sendMessage({ chatId, workspaceId, text: String(text), options: { mode: 'ask', provider, ...options } as JsonObject });
        return chatId;
    }
    const on = (name: string, { chatId }: Told, options: JsonObject = {}, workspaceId?: string) => turn(name, () => again(chatId, options, workspaceId));

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-turn-prompt-')));
        dataDir = at('data');
        for (const [folder, name] of [['repo', 'own'], ['second', 'member']]) {
            write(at(folder, '.github', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nDo it.\n`);
        }
        write(at('repo', '.github', 'coc', 'instructions.md'), 'Tabs, not spaces.\n');
        write(at('repo', '.github', 'coc', 'instructions-ask.md'), 'Name the files you read.\n');
        write(at('repo', '.github', 'coc', 'instructions-autopilot.md'), 'Run the tests.\n');
        fs.mkdirSync(at('plain'));
        // Looks like a worktree, in a folder named after its sandbox.
        write(at('one', '.git'), 'gitdir: none\n');
        installFakeCodex(dir, [{ slug: 'gpt-5', display_name: 'GPT 5', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] }]);
        front = await startWithoutNode(dir, 'repo', { disabledLlmTools: [] }, CONFIG, { FAKE_CODEX_LOG: at('codex.log'), FAKE_CODEX_LAST_LINE: '1', FAKE_LOG_PARAMS: '1' });
        chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));

        store = new SqliteProcessStore({ dbPath: path.join(dataDir, 'processes.db') });
        for (const id of ['repo', 'second']) {await store.registerWorkspace({ id, name: id, rootPath: at(id), disabledSkills: ['gone'] });}
        project = await createRepoGroup(dataDir, store, { name: 'P', members: ['repo', 'second'] });
        fs.mkdirSync(path.join(dataDir, 'repos', 'repo', 'notes', 'Plans', 'parser'), { recursive: true });
        await store.registerWorkspace({ id: 'sandbox-one', name: 'one', rootPath: at('one'), virtual: true });
        new DocumentCollection<Record<string, unknown>>(store.getDatabase(), 'sandboxes').put('_server', 'one', {
            id: 'one', workspaceId: 'sandbox-one', local: true, state: 'active', status: 'ready', rootPath: at('one'), projectName: 'P', branch: 'work',
            repos: [{ name: 'repo', path: at('one'), branch: 'work' }], origin: { server: 'me', project: project.id },
        });
    }, 120_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it('with a first message', async () => {
        const ask = await first('ask');
        expect(ask.prompt).toContain('Look at the parser');
        expect(ask.prompt).toContain('Name the files you read.');
        expect(ask.prompt).toContain('<chat-style>');
        expect(ask.system + ask.prompt).toContain('Be kind — always.');
        expect(ask.system + ask.prompt).toContain('Tabs, not spaces.');
        expect((await first('autopilot', { mode: 'autopilot' })).prompt).toContain('Run the tests.');
        expect((await first('styled', { chatStyle: 'direct' })).prompt).toContain('Every step, please.');
        expect((await first('unstyled', { chatStyle: 'default' })).prompt).not.toContain('<chat-style>');
        await first('skills', { context: { skills: ['own', 'missing', 'own'] } });
        await first('images', { images: [IMAGE], ...SEES });
        await first('no repo', { workspaceId: null, workingDirectory: at('plain') });
        expect((await first('long', { prompt: 'word '.repeat(40_000) })).prompt.length).toBeLessThan(10_000);
        expectSnapshot();
    }, 120_000);

    it('with a first message in a project', async () => {
        const chat = await first('project', { workspaceId: project.id, workingDirectory: project.rootPath });
        expect(chat.prompt).toContain('Project "P" members:');
        if (provider !== 'codex') {expect(chat.folders).toEqual(expect.arrayContaining([at('second')]));}
        await first('orchestrator', { workspaceId: project.id, workingDirectory: project.rootPath, context: { orchestrator: true } });
        await first('sandbox', { workspaceId: 'sandbox-one', workingDirectory: at('one') });
        expectSnapshot();
    }, 120_000);

    it('with a first message about a commit, a note or comments', async () => {
        await first('commit', { context: { commitChat: { commitHash: 'abc123', commitMessage: 'Fix it' } } });
        await first('pull request', { context: { pullRequestChat: { prId: '7', prNumber: 7, prTitle: 'Fix it' } } });
        await first('note', { context: { noteChat: { notePath: 'Plans/a.md', noteTitle: 'A' } } });
        await first('grilling', { context: { ralph: { phase: 'grilling', sessionId: 'r1' } } });
        expectSnapshot();
    }, 120_000);

    it('when a chat writes a task file', async () => {
        const tasks = path.join(dataDir, 'repos', 'repo', 'tasks');
        for (const folder of ['parser', 'parser/lexer', 'archive', 'parser/archive', '.hidden']) {fs.mkdirSync(path.join(tasks, folder), { recursive: true });}
        const feature = path.join(tasks, 'feature');
        write(path.join(feature, 'related.yaml'), 'description: The parser\nitems:\n  - { name: main, type: file, path: src/main.ts }\n  - { name: Fix, type: commit, hash: abcdef123 }\n');
        write(path.join(feature, 'plan.md'), `# Plan ${'x'.repeat(3000)}`);
        write(path.join(feature, 'a.spec.md'), '# Spec\nAs in the plan.\n');
        const taskChat = (name: string, taskGeneration: JsonObject, more: JsonObject = {}) => first(name, { ...more, context: { taskGeneration } });

        const plain = await taskChat('no folder', {});
        expect(plain.system + plain.prompt).toContain('You are a plan generator.');
        expect(plain.system + plain.prompt).toContain('Be kind');
        expect(plain.prompt).not.toContain('<chat-style>');
        expect((await taskChat('new folder', { targetFolder: 'new/one', name: 'Split it', depth: 'deep' })).prompt).toContain('new/one');
        expect(fs.existsSync(path.join(tasks, 'new', 'one'))).toBe(true);
        const picked = await taskChat('picked folder', { targetFolder: '__auto__' });
        expect(picked.system + picked.prompt).toContain('parser/lexer');
        await taskChat('picked folder and name', { targetFolder: '__auto__', name: ' ' });
        expect((await taskChat('from a feature', { targetFolder: 'feature', mode: 'from-feature' })).prompt).toContain('src/main.ts');
        await taskChat('from a feature, deep', { targetFolder: 'feature', mode: 'from-feature', depth: 'deep', name: 'next' }, { skills: ['own'], images: [IMAGE], ...SEES });
        write(path.join(feature, 'related.yaml'), 'description: [unclosed\n');
        await taskChat('unusable related.yaml', { targetFolder: 'feature', mode: 'from-feature' });
        expectSnapshot();
    }, 120_000);

    it('with a follow-up', async () => {
        const chat = await first('first');
        expect((await on('again', chat)).prompt).not.toContain('<chat-style>');
        expect((await on('to autopilot', chat, { mode: 'autopilot' })).prompt).toContain('Run the tests.');
        expect((await on('back to ask', chat)).prompt).toContain('Name the files you read.');
        expect((await on('new style', chat, { chatStyle: 'direct' })).prompt).toContain('Every step, please.');
        await on('no style', chat, { chatStyle: 'default' });
        await on('skills and images', chat, { skillNames: ['own'], images: [IMAGE], ...SEES });
        write(at('repo', '.github', 'coc', 'instructions-ask.md'), 'Name no files.\n');
        expect((await on('other rules', chat)).prompt).toContain('Name no files.');
        write(at('repo', '.github', 'coc', 'instructions-ask.md'), 'Name the files you read.\n');
        await store.updateProcess(chat.chatId, { metadata: { ...(await store.getProcess(chat.chatId))!.metadata!, compaction: { state: 'completed', completedAt: new Date().toISOString() } } as never });
        expect((await on('compacted', chat)).prompt).toContain('Name the files you read.');

        expect((await later('nothing noted', { metadata: { chatStyle: 'terse' } })).prompt).toContain('<chat-style>');
        await later('note', { metadata: { notePath: 'Plans/a.md' } });
        await later('commit', { metadata: { commitChat: { commitHash: 'abc123' } } });
        await later('open questions', { chat: { pendingAskUser: [
            { batchId: 'b', questionId: 'q', question: 'Which one?', type: 'select', options: [{ value: 'a', label: 'A' }], turnIndex: 1, index: 0, batchSize: 1, detached: true },
        ] } as never });
        expectSnapshot();
    }, 120_000);

    it('with a follow-up in a project', async () => {
        const place = { folder: project.rootPath, metadata: { workspaceId: project.id } };
        const chat = await later('project', place);
        expect(chat.prompt).toContain('Project "P" members:');
        expect((await on('project again', chat, {}, project.id)).prompt).not.toContain('Project "P" members:');
        await later('orchestrator', { ...place, metadata: { workspaceId: project.id, orchestrator: true } });
        await later('sandbox', { folder: at('one'), metadata: { workspaceId: 'sandbox-one' } });
        expectSnapshot();
    }, 120_000);

    it('in a new session, with what was said before', async () => {
        const from = provider === 'copilot' ? 'codex' : 'copilot';
        const { prompt, system } = await later('switched', { from });
        expect(prompt + system).toContain('It reads tokens.');
        await later('switched orchestrator', { from, folder: project.rootPath, metadata: { workspaceId: project.id, orchestrator: true } });
        expectSnapshot();
    }, 120_000);

    it('in browser mode', async () => {
        const settings = createCocClient(SettingService, createCocTransport({ baseUrl: front.url }));
        await settings.updateSettings({ scope: { kind: SettingScopeKind.SERVER }, values: { 'browserControl.enabled': fromJson(ValueSchema, true) } });
        const chat = await first('browser', { prompt: '/browser open the page' });
        expect((await store.getProcess(chat.chatId))!.metadata!.browserMode).toBe(true);
        await on('browser stays on', chat);
        await first('no browser');
        await first('browser on a task', { prompt: '/browser look', context: { taskGeneration: {} } });
        await first('browser on a commit', { prompt: '/browser look', context: { commitChat: { commitHash: 'abc123' } } });
        const turnedOn = await later('browser later', { payload: { text: '/browser again' } });
        expect((await store.getProcess(turnedOn.chatId))!.metadata!.browserMode).toBe(true);
        expectSnapshot();
    }, 120_000);
});
