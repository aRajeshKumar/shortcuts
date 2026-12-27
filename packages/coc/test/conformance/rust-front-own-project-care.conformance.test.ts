/**
 * What looks after the projects: the
 * usage of a project with a thread here and one on another such server, notifications of both, the
 * daily archiving and the reminders. More of each is in `rust-front-notifications` and
 * `rust-front-project-upkeep`. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { ChatService, ProjectService, RemoteServerKind, SandboxService, ServerService } from '@plusplusoneplusplus/coc-api';
import { mutateRepoGroup, PluginService, readSavedProjectExtensions } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { addChat } from './front-chats';
import { overHttp, type Stream } from './front-streams';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const URL_APP = 'https://github.com/o/app';
const DAY = 24 * 60 * 60 * 1000;
const until = <T>(check: () => T | Promise<T>, timeout = 30_000) => vi.waitFor(check, { timeout, interval: 100 });

interface Notice { projectId: string; chatId: string; kind: string; title: string; body: string; threadId?: string }

describe.skipIf(why !== undefined)(`Projects looked after without Node${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let here: RustFront;
    let far: RustFront;
    let farId: string;
    let project: string;
    /** The folder of skills added in the settings of `here`. */
    let extra: string;
    let store: SqliteProcessStore;
    let watch: Stream;

    const client = <T extends Parameters<typeof createClient>[0]>(service: T, front = here) =>
        createClient(service, createConnectTransport({ baseUrl: `${front.url}/rpc`, httpVersion: '1.1' }));
    const notices = () => watch.sent.filter(line => line.includes('"notification"'))
        .map(line => (JSON.parse(line.slice(line.indexOf('{'))) as { notification: Notice }).notification);
    /** The project's thread `id` as it is listed, once its chat is done. */
    const listed = (id: string) => until(async () => {
        const { threads } = await client(SandboxService).listSandboxThreads({ projectId: project });
        const found = threads.find(one => one.id === id)!;
        expect(found).toMatchObject({ error: '', chatStatus: 'completed' });
        return { id, chat: found.chatId, workspace: found.workspaceId };
    });
    /** A thread of the project, started on the server `serverId`. */
    const thread = async (content: string, serverId: string) => {
        await mutateRepoGroup(here.dataDir, project, file => ({ ...file, runOn: { serverId } }));
        const { thread: made } = await client(SandboxService).createSandboxThread({ projectId: project, content, title: content });
        return listed(made!.id);
    };

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-care-')));
        const app = path.join(dir, 'app');
        const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
        git('init', '-q', '-b', 'main', app);
        git('-C', app, 'commit', '-q', '--allow-empty', '-m', 'one');
        extra = path.join(dir, 'extra');
        fs.mkdirSync(extra);
        const start = (name: string) => {
            const home = path.join(dir, name, 'home');
            // A server says who it is together with the dashboard it serves.
            const dashboard = path.join(dir, name, 'server/spa/client/dist');
            for (const folder of [home, dashboard]) {fs.mkdirSync(folder, { recursive: true });}
            for (const file of ['bundle.css', 'bundle.js']) {fs.writeFileSync(path.join(dashboard, file), '');}
            git('config', '--file', path.join(home, '.gitconfig'), `url.${app.replace(/\\/g, '/')}.insteadOf`, URL_APP);
            // Goes on the settings' `skills:`, which these follow as they name `terminal:`.
            const settings = name === 'here' ? `  globalExtraFolders:\n    - ${JSON.stringify(extra)}\n` : '';
            return startWithoutNode(path.join(dir, name), 'ws', {}, settings + 'terminal:\n  enabled: false\nplugins:\n  enabled: true\nsandboxes:\n  hostEnabled: true\n  prewarm: false\n  minFreeGb: 0\nchat:\n  resolvedThreadArchive:\n    enabled: true\n    days: 7\n');
        };
        [here, far] = await Promise.all([start('here'), start('far')]);
        store = new SqliteProcessStore({ dbPath: path.join(here.dataDir, 'processes.db') });
        farId = (await client(ServerService).createRemoteServer({ kind: RemoteServerKind.URL, label: 'Far box', address: far.url })).server!.id;
        project = (await client(ProjectService).createProject({ name: 'Care' })).project!.id;
        const old = new Date(Date.now() - 30 * DAY);
        const chats = { [`old-${project}`]: { resolved: true, at: old.toISOString() }, [`later-${project}`]: { resolved: false, at: old.toISOString(), remindAt: old.toISOString() } };
        for (const id of Object.keys(chats)) {await addChat(store, id, project, { status: 'completed', startTime: old, endTime: old, lastEventAt: old, title: id });}
        await mutateRepoGroup(here.dataDir, project, file => ({ ...file, remoteRepos: [{ url: URL_APP }], notifications: { threads: true }, threadMarks: chats }));
        watch = await overHttp(here.url, 'json', { subscriptions: [{ id: 'n', notifications: {} }] });
        await until(() => expect(watch.sent.length).toBeGreaterThan(0));
    }, 120_000);

    afterAll(async () => {
        watch?.close();
        store?.close();
        await Promise.all([here?.close(), far?.close()]);
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it('tells when a chat of the project ends a turn or asks, here and on another server', async () => {
        const { chat } = await client(ChatService).createChat({ repoId: project, text: 'hello there', model: { provider: 'copilot' } });
        await until(() => expect(notices()).toContainEqual(expect.objectContaining({ chatId: chat!.id, body: 'echo: hello there' })));
        await mutateRepoGroup(here.dataDir, project, file => ({ ...file, orchestratorProcessId: chat!.id }));
        await client(ChatService).sendMessage({ chatId: chat!.id, workspaceId: project, text: 'and again' });
        await until(() => expect(notices()).toContainEqual(expect.objectContaining({ chatId: chat!.id, kind: 'project_chat', threadId: chat!.id, body: 'echo: and again' })));

        const box = await thread('hello box', 'local');
        await until(() => expect(notices()).toContainEqual(expect.objectContaining({ chatId: box.chat, kind: 'thread', threadId: `sandbox:${box.id}` })));
        const card = { questions: [{ question: 'Which branch?', type: 'text' }] };
        await client(ChatService).sendMessage({ chatId: box.chat, workspaceId: box.workspace, text: `call tool ask_user ${JSON.stringify(card)}` });
        await until(() => expect(notices()).toContainEqual(expect.objectContaining({ chatId: box.chat, kind: 'needs_input', body: 'Which branch?' })));

        const there = await thread('hello far', farId);
        await client(ChatService, far).sendMessage({ chatId: there.chat, workspaceId: there.workspace, text: 'once more' });
        await until(async () => {
            // An open page reads the threads again as they change, which tells of the chat.
            await client(SandboxService).listSandboxThreads({ projectId: project });
            expect(notices()).toContainEqual(expect.objectContaining({ chatId: there.chat, kind: 'thread', threadId: `sandbox:${there.id}` }));
        });
    }, 120_000);

    it('sends the skills, plugins and MCP servers along with a thread for another server', async () => {
        const write = (file: string, text: string) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
        };
        const home = path.join(dir, 'here/home');
        const plugin = path.join(dir, 'team-plugin');
        for (const [folder, name] of [[path.join(here.dataDir, 'skills'), 'shared'], [extra, 'shared'], [extra, 'extra'], [extra, 'off'], [path.join(home, 'OneDrive/skills'), 'found']]) {
            write(path.join(folder, name, 'SKILL.md'), `${name} of ${path.basename(folder)}`);
        }
        write(path.join(extra, 'extra/scripts/B.sh'), 'echo b');
        write(path.join(extra, 'extra/scripts/a.sh'), 'echo a');
        fs.chmodSync(path.join(extra, 'extra/scripts/a.sh'), 0o755);
        write(path.join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'team-plugin' }));
        write(path.join(plugin, 'skills/of-plugin/SKILL.md'), 'plugin');
        await new PluginService(here.dataDir, { tokenFor: async () => ({}) }).install(plugin);
        const preferences = path.join(here.dataDir, 'preferences.json');
        const chosen = fs.existsSync(preferences) ? JSON.parse(fs.readFileSync(preferences, 'utf8')) as object : {};
        write(preferences, JSON.stringify({ ...chosen, globalDisabledSkills: ['off'] }));
        const { rootPath } = (await store.getWorkspaces()).find(one => one.id === project)!;
        write(path.join(rootPath, '.github/skills/own/SKILL.md'), 'own');
        write(path.join(rootPath, '.vscode/mcp.json'), JSON.stringify({ servers: { local: { type: 'stdio', command: 'none', args: [] } } }));
        await store.updateWorkspace(project, { enabledMcpServers: [], disabledSkills: ['no-such'] });

        const { workspace } = await thread('take these', farId);
        const sent = JSON.parse(fs.readFileSync(path.join(far.dataDir, 'repos', workspace, 'sandbox-plugins/snapshot.json'), 'utf8')) as {
            globalSkills: Array<{ name: string; files: Array<{ path: string; content: string; executable?: boolean }> }>; plugins: Array<{ source: { files: Array<{ path: string }> } }>;
        };
        const text = (content: string) => Buffer.from(content, 'base64').toString();
        expect(sent).toMatchObject({ globalEnabled: true, globalDisabledSkills: ['off'] });
        expect(sent.globalSkills.map(skill => [skill.name, ...skill.files.map(file => `${file.path}: ${text(file.content)}`)])).toEqual([
            ['shared', 'SKILL.md: shared of skills'],
            ['extra', 'scripts/a.sh: echo a', 'scripts/B.sh: echo b', 'SKILL.md: extra of extra'],
            ['found', 'SKILL.md: found of skills'],
        ]);
        expect(sent.plugins.map(plugin => plugin.source.files.map(file => file.path))).toEqual([['.claude-plugin/plugin.json', 'skills/of-plugin/SKILL.md']]);
        if (process.platform !== 'win32') {
            expect(sent.globalSkills[1].files.filter(file => file.executable).map(file => file.path)).toEqual(['scripts/a.sh']);
        }
        const { skillsDir, ...rest } = readSavedProjectExtensions(far.dataDir, workspace);
        expect(rest).toMatchObject({ mcpServers: { local: { command: 'none' } }, mcpOff: ['local'], skillsOff: ['no-such'] });
        expect(fs.readFileSync(path.join(skillsDir!, 'own/SKILL.md'), 'utf8')).toBe('own');

        // What the user chose and can't go along keeps the thread from starting.
        fs.rmSync(extra, { recursive: true });
        const refused = client(SandboxService).createSandboxThread({ projectId: project, content: 'no', title: 'no' });
        await expect(refused).rejects.toThrow(`Cannot read configured skill source "${extra}"`);
    }, 60_000);

    it('counts what the project used, and names a server that is away', async () => {
        const usage = () => client(ProjectService).getProjectUsage({ projectId: project });
        const { threads } = await client(SandboxService).listSandboxThreads({ projectId: project });
        const all = await usage();
        expect(all.uncountedServers).toEqual([]);
        const rows = all.threads.map(row => ({ link: row.linkId, server: row.serverLabel, main: row.projectChat, used: row.usage!.totalTokens > 0n }));
        expect(rows).toHaveLength(4);
        expect(rows).toEqual(expect.arrayContaining([
            { link: '', server: '', main: true, used: true },
            ...threads.map(one => ({ link: one.id, server: one.serverId === farId ? 'Far box' : '', main: false, used: true })),
        ]));
        expect(all.total!.totalTokens).toBe(all.threads.reduce((sum, row) => sum + row.usage!.totalTokens, 0n));

        await far.kill();
        await until(async () => expect((await usage()).uncountedServers).toEqual(['Far box']));
        expect((await usage()).threads).toHaveLength(2);
    }, 60_000);

    // The jobs first run a minute after the start, during the other tests.
    it('archives old resolved threads and brings back those set aside', async () => {
        const [gone, back] = [`old-${project}`, `later-${project}`];
        await until(async () => {
            expect((await store.getProcess(gone))?.archived).toBe(true);
            expect(notices()).toContainEqual(expect.objectContaining({ projectId: project, chatId: back, kind: 'needs_input' }));
        }, 90_000);
        expect((await store.getProcess(back))?.archived).not.toBe(true);
        expect(here.log().split('\n').filter(line => line.includes('missing without Node: the') && !line.includes('dreams-idle'))).toEqual([]);
    }, 100_000);
});
