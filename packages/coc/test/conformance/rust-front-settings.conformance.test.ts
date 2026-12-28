/**
 * SettingService: its answers and the files it writes. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectLogged, loggedAnswer } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();

type Body = Record<string, unknown>;

const SERVER = { kind: 'SETTING_SCOPE_KIND_SERVER' };
const USER = { kind: 'SETTING_SCOPE_KIND_USER' };
const REPO = { kind: 'SETTING_SCOPE_KIND_WORKSPACE', id: '<repo>' };
const PROJECT = { kind: 'SETTING_SCOPE_KIND_PROJECT', id: 'p1' };

/** A map's keys come in any order. */
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, held]) => [key, sorted(held)])) : value;

describe.skipIf(why !== undefined)(`Rust front settings${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let repo: string;
    let root: string;
    let dir: string;
    let log: unknown[];
    let kept: Record<string, string | null> = {};

    beforeEach(() => { log = []; });
    afterEach(() => { expectLogged(log); });

    const post = (service: string, method: string, body: Body) => fetch(`${front.url}/rpc/coc.v1.${service}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body).replaceAll('<repo>', repo),
    });

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-front-settings-')));
        front = await startRustFront('127.0.0.1');
        root = path.join(dir, 'repo');
        fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
        const made = await (await post('ProjectService', 'CreateRepo', { rootPath: root, name: 'settings' })).json() as { repo: { id: string } };
        repo = made.repo.id;
    }, 180_000);
    afterAll(async () => {
        await front?.close();
        if (dir) {fs.rmSync(dir, { recursive: true, force: true });}
    });

    /** Text with the paths, the port and the repo id named. */
    const plain = (text: string) => [[front.dataDir, '<data>'], [root, '<root>'], [repo, '<repo>']]
        .reduce((all, [own, name]) => all.replaceAll(JSON.stringify(own).slice(1, -1), name), text)
        .replace(/("(?:serve\.)?port":\s*)\d+/g, '$1"<port>"');
    const files = () => Object.fromEntries([
        ...['config.yaml', 'preferences.json', 'providers.json', 'browser-approved-sites.json', 'accounts.json', `repos/${repo}/preferences.json`,
            `repos/${repo}/tasks-settings.json`, 'repos/p1/preferences.json'].map(name => path.join(front.dataDir, name)),
        ...['instructions.md', 'instructions-ask.md'].map(name => path.join(root, '.github', 'coc', name)),
    ].map(file => [path.basename(path.dirname(file)).replace(repo, '<repo>') + '/' + path.basename(file), fs.existsSync(file) ? plain(fs.readFileSync(file, 'utf8')) : null])
        .map(([name, text]) => [String(name).replace(path.basename(front.dataDir), '<data>'), text]));

    /** Asks the server. The log has each answer and the files it changed. */
    const ask = async (method: 'GetSettings' | 'UpdateSettings', body: Body, code?: string): Promise<{ values?: Body; revision?: string; restartRequired?: boolean; message?: string }> => {
        const json = JSON.parse(plain(await (await post('SettingService', method, body)).text())) as Body;
        const asked = `${method} ${JSON.stringify(body)}`;
        expect(json.code, `${asked}: ${JSON.stringify(json)}`).toBe(code);
        const now = files();
        const changed = Object.entries(now).filter(([name, text]) => text !== (kept[name] ?? null));
        kept = now;
        log.push([loggedAnswer(asked, code ? 400 : 200, JSON.stringify(sorted(json))), ...changed.map(([name, text]) => `${name}: ${text}`)]);
        return json;
    };
    const get = (scope: Body | undefined, keys: string[] = [], code?: string) => ask('GetSettings', { scope, keys }, code);
    const save = (scope: Body | undefined, values: Body, removeKeys: string[] = [], code?: string) => ask('UpdateSettings', { scope, values, removeKeys }, code);

    it('reads and saves the config file', async () => {
        const first = await get(SERVER);
        expect(first.values).toHaveProperty('serve');
        await get(SERVER, ['serve.port', 'model', 'chat.nope', 'features']);
        expect((await save(SERVER, { 'plugins.enabled': true, timeout: 90 })).values).toMatchObject({ timeout: 90 });
        await get(SERVER, ['plugins.enabled']);
        await save(SERVER, { timeout: 120 }, ['plugins.enabled']);
        await save(SERVER, {}, ['timeout']);
        await save(SERVER, { timeout: -1 }, [], 'invalid_argument');
        await save(SERVER, { timeout: 'x' }, [], 'invalid_argument');
        await save(SERVER, { 'no.such': 1 }, ['nor.this'], 'invalid_argument');
        await save(SERVER, {}, [], 'invalid_argument');
        expect((await get(SERVER)).revision).toBe('3');
    });

    it('keeps a config edited by hand, and says so when it is broken', async () => {
        const write = (text: string) => fs.writeFileSync(path.join(front.dataDir, 'config.yaml'), text);
        write('# mine\ntimeout: 45\nserve:\n  theme: dark\n');
        // Taken up with the next save, not before.
        expect((await get(SERVER, ['timeout'])).values).not.toEqual({ timeout: 45 });
        await save(SERVER, { model: 'm-1' });
        write('timeout: [\n');
        await save(SERVER, { model: 'm-2' }, [], 'invalid_argument');
        expect((await get(SERVER, ['model'])).values).toEqual({ model: 'm-1' });
        write('timeout: 45\n');
        await save(SERVER, { model: 'm-3' });
    });

    it('reads and saves user, repo and project preferences', async () => {
        await get(USER);
        await save(USER, { theme: 'dark', nope: 1, activityFilters: { a: 1 } });
        await get(USER, ['theme', 'nope']);
        await save(USER, { diffWordWrap: true }, ['theme']);
        for (const scope of [REPO, PROJECT]) {
            await get(scope);
            await save(scope, { lastEffort: 'high', autoPull: { enabled: true, intervalMinutes: 30 }, sync: { gitRemote: '', intervalMinutes: 5 } });
            await get(scope, ['autoPull', 'gone']);
            await save(scope, { disabledLlmTools: ['web_search'] }, ['autoPull', 'sync']);
            await get(scope);
        }
    });

    it('reads and saves task folders', async () => {
        const keys = ['tasks.folderPaths', 'tasks.hasDefaultFolderPaths', 'tasks.rootPath'];
        await get(REPO, keys);
        await save(REPO, { 'tasks.folderPaths': ['docs'] });
        await save(REPO, { 'tasks.folderPaths': ['docs'], lastEffort: 'low' });
        await get(REPO, [...keys, 'lastEffort']);
        await save(REPO, { 'tasks.folderPaths': [' '] }, [], 'invalid_argument');
        await save(REPO, { 'tasks.folderPaths': ['/nowhere/outside'] }, [], 'permission_denied');
        await save(REPO, { 'tasks.folderPaths': 'docs' }, [], 'invalid_argument');
        await save(REPO, { 'tasks.folderPaths': [1] }, [], 'invalid_argument');
        await save(REPO, { 'tasks.rootPath': '/x' }, [], 'invalid_argument');
        await save(REPO, {}, ['tasks.folderPaths']);
        await get({ ...REPO, id: 'gone' }, keys, 'not_found');
        await save({ ...REPO, id: 'gone' }, { 'tasks.folderPaths': [] }, [], 'not_found');
        await get(USER, keys, 'invalid_argument');
    });

    it('reads and saves integrations and browser sites', async () => {
        const keys = ['integrations.adoOrgUrl', 'integrations.tavilyApiKey', 'integrations.hasTavilyApiKey', 'browser.approvedSites'];
        await get(SERVER, keys);
        const saved = await save(SERVER, { 'integrations.adoOrgUrl': ' https://dev.azure.com/o ', 'integrations.tavilyApiKey': 'tv-key', timeout: 60 });
        expect(JSON.stringify(saved)).not.toContain('tv-key');
        await get(SERVER, [...keys, 'timeout']);
        await save(SERVER, { 'browser.approvedSites': ['https://Docs.Example.com/x', 'example.org'] });
        await save(SERVER, { 'browser.approvedSites': ['ftp://example.com'] }, [], 'invalid_argument');
        await save(SERVER, { 'browser.approvedSites': [1] }, [], 'invalid_argument');
        await save(SERVER, { 'browser.approvedSites': 'x' }, [], 'invalid_argument');
        await save(SERVER, { 'browser.approvedSites': ['https://MAIL.Google.com:443/inbox', 'http://GOOGLE.com./other'] });
        for (const url of [
            '', 'https://', 'https:example.com', 'https:///example.com',
            'file:///tmp/page', 'javascript:alert(1)',
            'https://user:pass@example.com', 'https://user@example.com', 'https://@example.com',
            '\nhttps://example.com', 'https://example.com/\\other',
            'https://*.example.com', 'https://%2A.example.com', 'https://com', 'https://co.uk', 'https://github.io',
            'https://bad_host.com', 'https://example..com', 'https://-bad.com',
            'https://example.com/\npath', 'https://localhost', 'http://127.0.0.1',
        ]) {await save(SERVER, { 'browser.approvedSites': ['example.com', url] }, [], 'invalid_argument');}
        await save(SERVER, { 'integrations.tavilyApiKey': ' ' }, [], 'invalid_argument');
        await save(SERVER, { 'integrations.hasTavilyApiKey': true }, [], 'invalid_argument');
        await save(SERVER, {}, ['integrations.adoOrgUrl', 'browser.approvedSites']);
        await get(USER, keys);
    });

    it('reads and saves account rules and bindings', async () => {
        await get(SERVER, ['accounts.rules']);
        await save(SERVER, { 'accounts.rules': [{ pattern: 'github.com/acme/*', login: ' me ' }] });
        await save(SERVER, { 'accounts.rules': [{ pattern: ' ', login: 'me' }] }, [], 'invalid_argument');
        await save(SERVER, { 'accounts.rules': [{ pattern: 'x' }] }, [], 'invalid_argument');
        for (const scope of [REPO, PROJECT]) {
            await save(scope, { 'accounts.bindings.GitHub.com': 'me' });
            await get(scope, ['accounts.bindings.github.com', 'accounts.bindings.other.com']);
            await save(scope, { 'accounts.bindings.github.com': 1 }, [], 'invalid_argument');
            await save(scope, { 'accounts.bindings.': 'me' }, [], 'invalid_argument');
        }
        await save(REPO, {}, ['accounts.bindings.github.com']);
        await save(SERVER, {}, ['accounts.rules']);
    });

    it('reads and saves a repo\'s instructions', async () => {
        const keys = ['instructions.base', 'instructions.ask', 'instructions.autopilot'];
        await get(REPO, keys);
        await save(REPO, { 'instructions.base': 'Be brief.\n', 'instructions.ask': '' });
        await get(REPO, keys);
        await save(REPO, { 'instructions.base': 1 }, [], 'invalid_argument');
        await save(REPO, {}, ['instructions.base', 'instructions.autopilot']);
        await get({ ...REPO, id: 'gone' }, keys, 'not_found');
        await get({ ...REPO, id: '' }, keys, 'invalid_argument');
        await get(PROJECT, keys);
    });

    it('refuses a scope that has no settings', async () => {
        await get(undefined, [], 'invalid_argument');
        await get({}, [], 'invalid_argument');
        await get({ ...REPO, id: '' }, [], 'invalid_argument');
        await get({ kind: 'SETTING_SCOPE_KIND_CHAT', id: 'c' }, [], 'unimplemented');
        await save(undefined, { theme: 'dark' }, [], 'invalid_argument');
    });

    it('applies what was saved to the running server', async () => {
        await save(SERVER, { 'plugins.enabled': false });
        for (const [enabled, code] of [[true, undefined], [false, 'failed_precondition']] as const) {
            await save(SERVER, { 'plugins.enabled': enabled });
            const answer = await (await post('ExtensionService', 'ListExtensions', { kinds: ['EXTENSION_KIND_PLUGIN'] })).json() as Body;
            expect(answer.code).toBe(code);
        }
    });

    it('defaults canvas extensions on and preserves an explicit opt-out', async () => {
        const read = async () => {
            const response = await post('SettingService', 'GetSettings', { scope: SERVER, keys: ['canvasExtensions.enabled'] });
            return await response.json() as { values: Record<string, unknown> };
        };
        expect((await read()).values['canvasExtensions.enabled']).toBe(true);
        await post('SettingService', 'UpdateSettings', {
            scope: SERVER, values: { 'canvasExtensions.enabled': false },
        });
        expect((await read()).values['canvasExtensions.enabled']).toBe(false);
        await post('SettingService', 'UpdateSettings', {
            scope: SERVER, removeKeys: ['canvasExtensions.enabled'],
        });
        expect((await read()).values['canvasExtensions.enabled']).toBe(true);
    });
});
