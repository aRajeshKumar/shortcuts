/**
 * The skills that coc-server gives the agent of a chat: the folder it puts
 * together from those of the repo, project or sandbox, the user's, those of
 * plugins and the synced ones, and the names that are off.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromJson } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import type { Client } from '@connectrpc/connect';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DocumentCollection, PluginService, createRepoGroup, runSandboxOp, saveSandboxProjectExtensions } from '@plusplusoneplusplus/coc-native';
import { ChatService, SettingScopeKind, SettingService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const SKILLS = '.github/skills';
const GLOBAL_SKILLS = 'global@coc';
const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 30_000, interval: 50 });

describe.skipIf(why !== undefined)(`Rust front chat skills${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let dataDir: string;
    let store: SqliteProcessStore;
    let front: RustFront;
    let chats: Client<typeof ChatService>;
    let project: { id: string; rootPath: string };
    let plugins: PluginService;
    let plugin: string;
    let settings = '';

    const at = (...parts: string[]) => path.join(dir, ...parts);
    const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    };
    const skill = (folder: string, ...names: string[]) => {
        for (const name of names) {write(path.join(folder, name, 'SKILL.md'), `---\nname: ${name}\n---\nFrom ${path.relative(dir, folder)}\n`);}
    };
    /** Changes the `skills:` settings. */
    const config = (lines: string[]) => {
        fs.writeFileSync(path.join(dataDir, 'config.yaml'), `${settings.replace('skills:\n', ['skills:', ...lines.map(line => `  ${line}`), ''].join('\n'))}plugins:\n  enabled: true\n`);
    };
    const preferences = (text: string) => write(path.join(dataDir, 'preferences.json'), text);
    const file = (text: string, name = 'SKILL.md') => [{ path: name, content: Buffer.from(text).toString('base64') }];
    const savePlugins = (workspaceId: string, snapshot: object) => runSandboxOp('plugins.save', { dataDir, workspaceId, snapshot: { globalEnabled: true, globalDisabledSkills: [], globalSkills: [], plugins: [], ...snapshot } });

    interface Picked { chatId: string; folders: string[]; off: string[]; skills: Record<string, string>; error: string }

    /** The skills that the agent of a new chat in `repoId`, or of the chat `chatId`, gets: each one's text. */
    async function picked(repoId: string, chatId?: string): Promise<Picked> {
        const log = at('cli.log');
        fs.rmSync(log, { force: true });
        if (chatId) {
            await chats.sendMessage({ chatId, workspaceId: repoId, text: 'and again' });
        } else {
            chatId = (await chats.createChat({ repoId, text: 'hello there' })).chat!.id;
        }
        const chat = await until(async () => {
            const chat = await store.getProcess(chatId!);
            expect(['completed', 'failed']).toContain(chat?.status);
            if (chat!.status === 'completed') {expect(fs.readFileSync(log, 'utf8')).toContain('session.send');}
            return chat!;
        });
        const sent = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter(Boolean).map(line => JSON.parse(line) as { method?: string; params: { skillDirectories?: string[]; disabledSkills?: string[] } });
        const params = sent.find(line => line.method === 'session.create' || line.method === 'session.resume')?.params ?? {};
        const skills: Record<string, string> = {};
        for (const folder of params.skillDirectories ?? []) {
            for (const name of fs.readdirSync(folder)) {
                const found = path.join(folder, name, 'SKILL.md');
                if (fs.existsSync(found)) {skills[name] ??= fs.readFileSync(found, 'utf8').replace(/^---[^]*---\nFrom /, '').trim().split(path.sep).join('/');}
            }
        }
        return { chatId, folders: params.skillDirectories ?? [], off: params.disabledSkills ?? [], skills, error: chat.error ?? '' };
    }

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-chat-skills-')));
        dataDir = at('data');
        skill(at('repo', SKILLS), 'own', 'shared', 'off-here');
        skill(at('second', SKILLS), 'member', 'shared');
        skill(at('repo', 'tools', 'skills'), 'extra', 'shared');
        skill(at('far'), 'far');
        skill(at('single'), '.');
        skill(at('home', 'OneDrive', SKILLS), 'cloud', 'shared');
        skill(path.join(dataDir, 'skills'), 'mine', 'shared', 'off-everywhere');
        // A sandbox's folder has its name.
        for (const id of ['here', 'sent', 'broken']) {
            skill(at(id, SKILLS), 'in-box');
            skill(at(id, 'tools', 'skills'), 'box-extra');
        }
        fs.mkdirSync(at('bare'));

        front = await startWithoutNode(dir, 'repo', {}, 'plugins:\n  enabled: true\n');
        settings = fs.readFileSync(path.join(dataDir, 'config.yaml'), 'utf8').replace(/plugins:\n.*\n/, '');
        chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));
        store = new SqliteProcessStore({ dbPath: path.join(dataDir, 'processes.db') });
        const extras = ['tools', at('far'), at('missing'), at('single')];
        await store.registerWorkspace({ id: 'repo', name: 'repo', rootPath: at('repo'), disabledSkills: ['off-here', 'gone'], extraSkillFolders: extras });
        for (const id of ['second', 'bare']) {await store.registerWorkspace({ id, name: id, rootPath: at(id) });}
        project = await createRepoGroup(dataDir, store, { name: 'P', members: ['repo', 'second'] });
        await store.updateWorkspace(project.id, { disabledSkills: ['member'] });
        skill(path.join(project.rootPath, SKILLS), 'of-project', 'shared');
        const records = new DocumentCollection<Record<string, unknown>>(store.getDatabase(), 'sandboxes');
        for (const [id, record] of Object.entries({
            here: { local: true, origin: { server: 'me', project: project.id } },
            sent: { origin: { server: 'other', project: 'group-x' } },
            broken: { origin: { server: 'other', project: 'group-x' } },
        })) {
            await store.registerWorkspace({ id: `sandbox-${id}`, name: id, rootPath: at(id), virtual: true, extraSkillFolders: ['tools'] });
            records.put('_server', id, { id, workspaceId: `sandbox-${id}`, status: 'ready', state: 'active', rootPath: at(id), projectName: 'P', branch: 'work', repos: [], ...record });
        }
        await saveSandboxProjectExtensions(dataDir, 'sandbox-sent', {
            mcpServers: {}, mcpOff: [], skillsOff: ['sent-off'], skills: [{ name: 'sent-skill', files: file('sent') }],
        });
        await savePlugins('sandbox-sent', {
            globalDisabledSkills: ['box-off'], globalSkills: ['theirs', 'box-off', 'shared'].map(name => ({ name, files: file(name) })),
            plugins: [{ id: 'boxed@x', source: { kind: 'files', files: file('boxed', 'skills/boxed/SKILL.md') } }],
        });

        skill(at('plugin', 'skills'), 'plugged', 'shared', 'mine');
        write(at('plugin', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'plug', version: '1.0.0' }));
        plugins = new PluginService(dataDir, { tokenFor: async () => ({}) });
        plugin = (await plugins.install(at('plugin'))).id;
    }, 120_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it('picks the skills of a chat in every place', async () => {
        const found: Record<string, Pick<Picked, 'off' | 'skills'>> = {};
        for (const id of ['repo', 'second', 'bare', project.id, 'sandbox-here', 'sandbox-sent']) {
            const { folders, off, skills } = await picked(id);
            expect(folders, id).toHaveLength(1);
            found[id === project.id ? 'project' : id] = { off, skills };
        }
        expect(found.repo.off).toEqual(['off-here', 'gone']);
        expect(Object.keys(found.repo.skills)).toEqual(expect.arrayContaining(['own', 'shared', 'extra', 'far', 'plugged', 'mine', 'cloud']));
        expect(found.repo.skills).not.toHaveProperty('off-here');
        expect(Object.keys(found.project.skills)).toEqual(expect.arrayContaining(['own', 'of-project']));
        expect(Object.keys(found['sandbox-here'].skills)).toEqual(expect.arrayContaining(['in-box', 'box-extra', 'of-project']));
        expect(Object.keys(found['sandbox-sent'].skills)).toEqual(expect.arrayContaining(['in-box', 'theirs', 'boxed']));
        expect(found['sandbox-sent'].skills).not.toHaveProperty('mine');
        expect(found['sandbox-sent'].off).toContain('box-off');
        expect(found).toMatchSnapshot();
    }, 120_000);

    it('goes by the skills that are off everywhere, and the folders of the settings', async () => {
        preferences('{"globalDisabledSkills":["off-everywhere","shared","gone"]}');
        expect((await picked('repo')).skills).not.toHaveProperty('shared');
        // What is no list of names turns nothing off.
        for (const text of ['{"globalDisabledSkills":"mine"}', '[]', '{broken']) {
            preferences(text);
            expect((await picked('bare')).skills, text).toMatchObject({ mine: expect.any(String), shared: expect.any(String), 'off-everywhere': 'data/skills' });
        }
        preferences('{"globalDisabledSkills":["off-everywhere"]}');
        config([`globalExtraFolders: [${JSON.stringify(at('far'))}, "relative", " ", ${JSON.stringify(at('missing'))}]`, 'autoDetectDefaultFolders: false']);
        const { skills } = await until(async () => {
            const now = await picked('bare');
            expect(now.skills).toHaveProperty('far');
            return now;
        });
        expect(skills).toHaveProperty('mine');
        expect(skills).not.toHaveProperty('off-everywhere');
        expect(skills).not.toHaveProperty('cloud');
        config(['globalExtraFolders: ["~/OneDrive"]', 'autoDetectDefaultFolders: false']);
        await until(async () => expect((await picked('bare')).skills).toHaveProperty('cloud'));
        config([]);
    }, 120_000);

    it('goes by the plugins turned off for a project or a chat', async () => {
        const [one, two, box] = [await picked('repo'), await picked('repo'), await picked('sandbox-sent')];
        expect(one.skills).toHaveProperty('plugged');
        await plugins.setEnabled(plugin, 'project', false, 'repo');
        await plugins.setEnabled(plugin, 'chat', true, one.chatId);
        for (const { chatId } of [two, box]) {await plugins.setEnabled(GLOBAL_SKILLS, 'chat', false, chatId);}
        // A sandbox's own plugin isn't installed here, so it can't be turned off through the service.
        const state = path.join(dataDir, 'plugins', 'state.json');
        const saved = JSON.parse(fs.readFileSync(state, 'utf8')) as { enablement: { chats: Record<string, Record<string, boolean>> } };
        saved.enablement.chats[box.chatId]['boxed@x'] = false;
        fs.writeFileSync(state, JSON.stringify(saved));
        expect((await picked('repo')).skills).not.toHaveProperty('plugged');
        expect((await picked('repo', one.chatId)).skills).toHaveProperty('plugged');
        expect((await picked('repo', two.chatId)).skills).not.toHaveProperty('mine');
        const { skills } = await picked('sandbox-sent', box.chatId);
        expect(skills).toHaveProperty('in-box');
        expect(skills).not.toHaveProperty('boxed');
    }, 120_000);

    it('names every folder while plugins are off', async () => {
        const enable = (on: boolean) => createCocClient(SettingService, createCocTransport({ baseUrl: front.url })).updateSettings({
            scope: { kind: SettingScopeKind.SERVER }, values: { 'plugins.enabled': fromJson(ValueSchema, on) },
        });
        await enable(false);
        const { folders } = await until(async () => {
            const now = await picked('repo');
            expect(now.folders.length).toBeGreaterThan(4);
            return now;
        });
        expect(folders[0]).toBe(path.join(at('repo'), SKILLS));
        expect((await picked('sandbox-sent')).error).toContain('Remote sandbox plugins require plugins.enabled on this server');
        await enable(true);
    }, 120_000);

    it('fails when a sandbox\'s plugins can\'t be used', async () => {
        await savePlugins('sandbox-broken', {});
        const walk = (folder: string): string[] => fs.readdirSync(folder, { withFileTypes: true })
            .flatMap(entry => entry.isDirectory() ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
        for (const broken of walk(path.join(dataDir, 'repos', 'sandbox-broken'))) {fs.writeFileSync(broken, '{broken');}
        expect((await picked('sandbox-broken')).error).toBeTruthy();
    }, 60_000);
});
