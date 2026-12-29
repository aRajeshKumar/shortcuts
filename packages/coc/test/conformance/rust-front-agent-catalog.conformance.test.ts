/**
 * The agent providers on scripted Copilot, Codex and Claude tools: their models
 * and plan usage, saved model settings, one-off questions, and installs from a
 * scripted npm registry.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { gzipSync } from 'zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { fromJson } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { ExtensionKind, ExtensionService, ServerService, SettingScopeKind, SettingService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { writeFakeProgram } from '../helpers/fake-program';
import { loggedAnswer } from './answer-log';
import { oneServiceAnswer } from './front-parity';
import { rustFrontUnavailable, type RustFront } from './targets';
import { installFakeCodex, startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const COPILOT = path.resolve(__dirname, '../../../coc-native/rust/core/tests/fixtures/copilot/fake-cli.cjs');
const PROVIDERS = { kinds: ['EXTENSION_KIND_PROVIDER'] };
const PLATFORM = `${process.platform}-${process.arch}`;
const CODEX_MODELS = [
    { slug: 'gpt-x', display_name: 'GPT X', visibility: 'list', context_window: 200000, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'max' }] },
    { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
];

type Listed = { extensions: Array<{ id: string; agentProvider: { models?: Array<{ id: string; name?: string }>; available?: boolean; sdkAvailable?: boolean; installStatus?: string; installError?: string; account?: object; quota?: { snapshots?: Array<{ type: string }>; error?: string } } }>; quotaUpdatedAt?: string };

/** `models` is here for its own test: the rest of the file stays as it is. */
const SETTINGS = 'copilot:\n  transformTransport: sdk\ncodex:\n  enabled: true\nmodels:\n  providers:\n    codex:\n      enabled: [gpt-x]\n';

describe.skipIf(why !== undefined)(`Rust front agent providers${why ? ` [skipped: ${why}]` : ''}`, () => {
    let root: string;
    let dir: string;
    let front: RustFront;
    let baseUrl: string;
    let registry: http.Server | undefined;
    /** A package tarball holding only a package.json of `version`. */
    const tarball = (version: string): Buffer => {
        const body = Buffer.from(JSON.stringify({ version }));
        const header = Buffer.alloc(512);
        const put = (text: string, at: number) => header.write(text, at, 'latin1');
        put('package/package.json', 0);
        put('0000644\0', 100);
        put('0000000\0', 108);
        put('0000000\0', 116);
        put(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
        put('00000000000\0', 136);
        put('        ', 148);
        put('0', 156);
        put('ustar\0', 257);
        put('00', 263);
        put(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
        const padded = Buffer.concat([body, Buffer.alloc((512 - body.length % 512) % 512)]);
        return gzipSync(Buffer.concat([header, padded, Buffer.alloc(1024)]));
    };
    /** Added to the Copilot CLI's environment. */
    const extra = (env: Record<string, string>) => fs.writeFileSync(path.join(root, 'copilot-env.json'), JSON.stringify(env));
    const toolLog = () => path.join(root, 'tools.log');
    const codexAccount = () => path.join(root, 'codex-account');
    const claudeAccount = () => path.join(root, 'claude-account');
    const configPath = () => path.join(dir, 'data/config.yaml');

    const post = async <T>(method: string, request: object) => (await oneServiceAnswer(baseUrl, ExtensionService, method, request)).body as T;
    const ext = () => createCocClient(ExtensionService, createCocTransport({ baseUrl }));

    beforeAll(async () => {
        root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-agent-catalog-')));
        dir = path.join(root, 'coc');
        // A scripted npm registry: every package is there, as one package.json.
        registry = http.createServer((req, res) => {
            const [name, version] = decodeURIComponent((req.url ?? '').slice(1)).split(/\/(?=[^/]*$)/);
            const answer = async () => {
                while (fs.existsSync(path.join(root, 'npm-waits'))) {await new Promise(resolve => setTimeout(resolve, 50));}
                if (name === 'tarball') {
                    res.writeHead(200, { 'content-type': 'application/octet-stream' });
                    res.end(tarball(version));
                    return;
                }
                fs.appendFileSync(path.join(root, 'npm.log'), `${name}@${version}\n`);
                if (fs.existsSync(path.join(root, 'npm-fails'))) {
                    res.writeHead(404, { 'content-type': 'application/json' });
                    res.end('{}');
                    return;
                }
                const { port } = registry!.address() as AddressInfo;
                const dist = { tarball: `http://127.0.0.1:${port}/tarball/${version}`, integrity: `sha512-${createHash('sha512').update(tarball(version)).digest('base64')}` };
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ name, version, dist }));
            };
            void answer();
        });
        await new Promise<void>(resolve => { registry!.listen(0, '127.0.0.1', resolve); });
        installFakeCodex(dir, CODEX_MODELS);
        const copilot = path.join(root, 'copilot.cjs');
        fs.writeFileSync(copilot, `Object.assign(process.env, JSON.parse(require('fs').readFileSync(${JSON.stringify(path.join(root, 'copilot-env.json'))}, 'utf8')));\nrequire(${JSON.stringify(COPILOT)});\n`);
        writeFakeProgram(path.join(dir, 'node_modules/@github', `copilot-sdk-${PLATFORM}`, 'prebuilds', PLATFORM, 'copilot-runtime'), copilot);
        extra({});
        // The MCP servers that the user's Copilot has.
        fs.mkdirSync(path.join(dir, 'home/.copilot'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'home/.copilot/mcp-config.json'), JSON.stringify({ mcpServers: { mine: { type: 'local', command: 'my-server', args: ['--x'], tools: ['*'] } } }));
        fs.writeFileSync(codexAccount(), 'codex@example.com');
        fs.writeFileSync(claudeAccount(), 'claude@example.com');
        front = await startWithoutNode(dir, 'ws', {}, SETTINGS, {
            FAKE_ACCOUNT_FILE: codexAccount(), FAKE_CLAUDE_ACCOUNT_FILE: claudeAccount(), CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '', CODEX_ACCESS_TOKEN: '',
            COPILOT_HOME: path.join(root, 'copilot'), COPILOT_GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_TOKEN: '', FAKE_COPILOT_LAST_LINE: '', FAKE_CLAUDE_LAST_LINE: '',
            FAKE_COPILOT_LOG: toolLog(), FAKE_CLAUDE_LOG: toolLog(), FAKE_CODEX_LOG: toolLog(), FAKE_LOG_PARAMS: '1',
            npm_config_registry: `http://127.0.0.1:${(registry.address() as AddressInfo).port}`,
        });
        baseUrl = front.url;
    }, 120_000);

    afterAll(async () => {
        await front?.close();
        registry?.closeAllConnections();
        registry?.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }, 60_000);

    beforeEach(() => { extra({}); });

    it('lists the providers and their models', async () => {
        const plain = await post<Listed>('listExtensions', PROVIDERS);
        expect(plain.extensions.map(x => x.id)).toEqual(['provider:copilot', 'provider:codex', 'provider:claude', 'provider:freehand']);
        const checked = await post<Listed>('listExtensions', { ...PROVIDERS, checkSdk: true });
        expect(checked.extensions[0].agentProvider.sdkAvailable).toBe(true);
        const models = await post<Listed>('listExtensions', { ...PROVIDERS, providerModels: true });
        expect(models.extensions.map(x => x.agentProvider.models)).toMatchSnapshot();
        expect(models.extensions.map(x => x.agentProvider.models?.map(m => m.id)).slice(0, 3)).toEqual([['fake-large', 'fake-small'], ['gpt-x'], ['sonnet']]);
    }, 60_000);

    it('lists their plan usage, and why a provider does not say', async () => {
        const kinds = [ExtensionKind.PROVIDER];
        const read = await ext().listExtensions({ kinds, providerQuota: true, refresh: true });
        const listed = await post<Listed>('listExtensions', { ...PROVIDERS, providerQuota: true });
        expect(listed.quotaUpdatedAt).toBe(read.quotaUpdatedAt);
        expect(listed.extensions.map(x => x.agentProvider.quota)).toMatchSnapshot();
        expect(listed.extensions[0].agentProvider.quota?.snapshots?.map(s => s.type)).toEqual(['premium_interactions', 'chat']);
        extra({ FAKE_COPILOT_QUOTA: 'fail' });
        const failed = await post<Listed>('listExtensions', { ...PROVIDERS, providerQuota: true, refresh: true });
        expect(failed.extensions[0].agentProvider.quota?.error).toBe('not signed in');
    }, 60_000);

    type SignIn = { id: string; state: string; userCode?: string; verificationUri?: string; expiresAt?: string; error?: string; account?: object };
    const signIns = (provider: string) => {
        const start = async (account = '') => (await post<{ signIn: SignIn }>('createProviderSignIn', { provider, account })).signIn;
        const get = async (id: string) => (await post<{ signIn: SignIn }>('getProviderSignIn', { id })).signIn;
        const reach = async (id: string, state: string) => {
            await expect.poll(async () => (await get(id)).state, { timeout: 30_000 }).toBe(`ACCOUNT_SIGN_IN_STATE_${state}`);
            return get(id);
        };
        return { start, get, reach };
    };

    /** Copilot's terminal app, whose `login` ends as the file `login` says. */
    const LOGIN = `
        const fs = require('fs'), path = require('path');
        const file = name => path.join(__dirname, name);
        const end = (said, code) => { console.log(said); process.exit(code); };
        if (process.argv.slice(2).join(' ') !== 'login --device-code' || !process.stdout.isTTY) {end('wrong start', 2);}
        fs.appendFileSync(file('logins.log'), process.pid + '\\n');
        console.log('To authenticate, visit https://github.com/login/device and enter code ABCD-1234');
        console.log('Waiting for authorization...');
        const poll = setInterval(() => {
            if (!fs.existsSync(file('login'))) {return;}
            clearInterval(poll);
            const [how, who] = fs.readFileSync(file('login'), 'utf8').split(' ');
            if (how === 'denied') {end('Login failed: Error: Unexpected error: access_denied', 1);}
            process.stdout.write('System keychain unavailable. Store token in plaintext config file? (y/N) ');
            process.stdin.once('data', answer => {
                if (answer.toString().trim() !== 'y') {end('Login succeeded, but the token was not saved.', 1);}
                fs.writeFileSync(file('copilot-env.json'), JSON.stringify({ FAKE_COPILOT_AUTH: 'user' }));
                end('Signed in successfully as ' + who + '.', 0);
            });
        }, 50);
    `;

    it('signs in to Copilot with a code', async () => {
        fs.writeFileSync(path.join(root, 'login.cjs'), LOGIN);
        writeFakeProgram(path.join(dir, 'home/.coc/agents/copilot-1.0.0/node_modules/@github', `copilot-${PLATFORM}`, 'copilot'), path.join(root, 'login.cjs'));
        const answer = path.join(root, 'login');
        const logins = () => fs.readFileSync(path.join(root, 'logins.log'), 'utf8').trim().split('\n');
        const { start, get, reach } = signIns('copilot');

        const first = await start();
        const waiting = await reach(first.id, 'WAITING');
        expect(waiting).toMatchObject({ provider: 'copilot', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
        expect(Number(waiting.expiresAt)).toBeGreaterThan(Date.now());
        // A second page follows the same one.
        expect((await start()).id).toBe(first.id);
        await post('deleteProviderSignIn', { id: first.id });
        expect(await reach(first.id, 'FAILED')).toMatchObject({ error: 'Sign-in was cancelled.' });
        const [pid] = logins();
        const runs = () => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
        await expect.poll(runs, { timeout: 10_000 }).toBe(false);

        const ends = async (how: string) => {
            const { id } = await start();
            await reach(id, 'WAITING');
            fs.writeFileSync(answer, how);
            await expect.poll(async () => (await get(id)).state, { timeout: 30_000 }).toMatch(/DONE|FAILED/);
            fs.rmSync(answer);
            return get(id);
        };
        const { error } = await ends('denied');
        expect(error).toBe('Sign-in was denied on GitHub.');
        expect((await ends('ok other')).error).toBe('other signed in, but Copilot uses someone.');
        const done = await ends('ok someone');
        expect(done).toEqual({ id: done.id, provider: 'copilot', state: 'ACCOUNT_SIGN_IN_STATE_DONE', account: { name: 'someone', source: 'sign-in' } });
        expect(logins()).toHaveLength(4);

        await expect(ext().getProviderSignIn({ id: 'none' })).rejects.toMatchObject({ code: Code.NotFound });
        await expect(ext().deleteProviderSignIn({ id: 'none' })).rejects.toMatchObject({ code: Code.NotFound });
        await expect(ext().createProviderSignIn({ provider: 'freehand' })).rejects.toMatchObject({ code: Code.InvalidArgument });
    }, 120_000);

    it('signs out of Copilot', async () => {
        const signOut = async () => (await post<{ account: object }>('deleteProviderAccount', { provider: 'copilot' })).account;
        // The keychain is the CLI's own to change.
        const said = path.join(root, 'signed-out.json');
        extra({ FAKE_COPILOT_AUTH: 'user', FAKE_COPILOT_SIGNED_OUT: said });
        expect(await signOut()).toEqual({});
        expect(JSON.parse(fs.readFileSync(said, 'utf8'))).toEqual({ authInfo: { type: 'user', host: 'https://github.com', login: 'someone' } });
        await expect(ext().deleteProviderAccount({ provider: 'copilot' })).rejects.toMatchObject({ code: Code.FailedPrecondition, rawMessage: 'Copilot has no sign-in of its own to sign out.' });

        // Its file is not; Copilot then goes on with GitHub CLI's account.
        extra({ FAKE_COPILOT_AUTH: 'gh-cli' });
        fs.mkdirSync(path.join(root, 'copilot'), { recursive: true });
        const config = path.join(root, 'copilot/config.json');
        const user = { host: 'https://github.com', login: 'someone' };
        fs.writeFileSync(config, JSON.stringify({ kept: 1, copilotTokens: { 'https://github.com:someone': 'gho_made_up' }, loggedInUsers: [user], lastLoggedInUser: user }));
        expect(await signOut()).toEqual({ name: 'someone', source: 'gh-cli' });
        expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toMatchObject({ kept: 1, copilotTokens: {}, loggedInUsers: [] });
        fs.rmSync(config);
        await expect(ext().deleteProviderAccount({ provider: 'freehand' })).rejects.toMatchObject({ code: Code.InvalidArgument });
    }, 120_000);

    it('signs in to Codex with a code, and out', async () => {
        const { start, reach } = signIns('codex');
        const chosen = () => JSON.parse(fs.readFileSync(path.join(dir, 'data/provider-accounts.json'), 'utf8')).codex;
        const ends = async (who: string, state: string, expected?: string) => {
            const { id } = await start(expected);
            expect(await reach(id, 'WAITING')).toMatchObject({ provider: 'codex', userCode: 'ABCD-12345', verificationUri: 'https://auth.openai.com/codex/device' });
            fs.writeFileSync(`${codexAccount()}.approved`, who);
            return reach(id, state);
        };
        const first = await start();
        await reach(first.id, 'WAITING');
        expect((await start()).id).toBe(first.id);
        await expect(ext().deleteProviderAccount({ provider: 'codex' })).rejects.toMatchObject({ code: Code.FailedPrecondition, rawMessage: 'Someone is signing in to Codex. Cancel that first.' });
        await post('deleteProviderSignIn', { id: first.id });
        expect(await reach(first.id, 'FAILED')).toMatchObject({ error: 'Sign-in was cancelled.' });
        expect((await ends('denied', 'FAILED')).error).toBe('Codex did not sign in: device auth failed with status 400 Bad Request');
        expect(fs.readFileSync(codexAccount(), 'utf8')).toBe('codex@example.com');

        expect((await ends('me@example.com', 'DONE')).account).toEqual({ name: 'me@example.com', source: 'sign-in' });
        expect(chosen()).toBe('me@example.com');
        // Another one than the chats asked for: they ask before they use it.
        await ends('other@example.com', 'DONE', 'me@example.com');
        expect(chosen()).toBe('me@example.com');

        expect(await post('deleteProviderAccount', { provider: 'codex' })).toEqual({ account: {} });
        expect(chosen()).toBeNull();
        expect(fs.existsSync(codexAccount())).toBe(false);
        fs.writeFileSync(codexAccount(), 'codex@example.com');
    }, 120_000);

    it('signs in to Claude in a terminal of the page, and out', async () => {
        const { start, reach } = signIns('claude');
        const chosen = () => JSON.parse(fs.readFileSync(path.join(dir, 'data/provider-accounts.json'), 'utf8')).claude;
        const ends = async (code: string, state: string, expected?: string) => {
            const { id } = await start(expected);
            const waiting = await reach(id, 'WAITING');
            expect([waiting.userCode, waiting.verificationUri]).toEqual([undefined, undefined]);
            const page = new WebSocket(`${baseUrl.replace('http', 'ws')}/ws/provider-sign-in?workspaceId=${id}`, { origin: 'http://localhost:3000' });
            let seen = '';
            let sessionId: string | undefined;
            page.on('message', data => {
                const message = JSON.parse(String(data));
                sessionId ??= message.session?.id;
                seen += message.data ?? '';
            });
            await new Promise((resolve, reject) => { page.once('open', resolve); page.once('error', reject); });
            page.send(JSON.stringify({ type: 'terminal-create', cols: 90, rows: 20 }));
            await expect.poll(() => seen, { timeout: 20_000 }).toContain('Paste code here');
            if (expected) {expect(seen).toContain(`--email=${expected}`);}
            page.send(JSON.stringify({ type: 'terminal-input', sessionId, data: `${code}\r` }));
            const ended = await reach(id, state);
            page.terminate();
            return ended;
        };
        const first = await start();
        await reach(first.id, 'WAITING');
        await post('deleteProviderSignIn', { id: first.id });
        expect(await reach(first.id, 'FAILED')).toMatchObject({ error: 'Sign-in was cancelled.' });
        expect((await ends('bad', 'FAILED')).error).toBe('Claude did not sign in: Request failed with status code 400');
        expect(fs.readFileSync(claudeAccount(), 'utf8')).toBe('claude@example.com');

        expect((await ends('me@example.com', 'DONE')).account).toEqual({ name: 'me@example.com', source: 'sign-in' });
        expect(chosen()).toBe('me@example.com');
        // Another one than the chats asked for: they ask before they use it.
        await ends('other@example.com', 'DONE', 'me@example.com');
        expect(chosen()).toBe('me@example.com');

        expect(await post('deleteProviderAccount', { provider: 'claude' })).toEqual({ account: {} });
        expect(chosen()).toBeNull();
        fs.writeFileSync(claudeAccount(), 'claude@example.com');
    }, 120_000);

    it('lists whose account each one uses', async () => {
        const accounts = async (env: Record<string, string>) => {
            extra(env);
            return (await post<Listed>('listExtensions', { ...PROVIDERS, providerAccounts: true })).extensions.map(x => x.agentProvider.account);
        };
        // Freehand is turned off.
        expect(await accounts({ FAKE_COPILOT_AUTH: 'user' })).toEqual([
            { name: 'someone', source: 'sign-in' }, { name: 'codex@example.com', source: 'sign-in' }, { name: 'claude@example.com', source: 'sign-in' }, undefined,
        ]);
        expect((await accounts({ FAKE_COPILOT_AUTH: 'gh-cli' }))[0]).toEqual({ name: 'someone', source: 'gh-cli' });
        expect((await accounts({ FAKE_COPILOT_AUTH: 'env' }))[0]).toEqual({ name: 'someone', source: 'environment', variable: 'GH_TOKEN' });
        expect((await accounts({}))[0]).toEqual({});
        expect((await accounts({ FAKE_COPILOT_AUTH: 'fail' }))[0]).toEqual({ error: expect.stringContaining('no auth') });
        // Its own sign-in, which it left alone for GitHub CLI's: CoC hands it over.
        fs.mkdirSync(path.join(root, 'copilot'), { recursive: true });
        const config = path.join(root, 'copilot/config.json');
        const user = { host: 'https://github.com', login: 'someone' };
        fs.writeFileSync(config, JSON.stringify({ copilotTokens: { 'https://github.com:someone': 'gho_made_up' }, loggedInUsers: [user], lastLoggedInUser: user }));
        expect((await accounts({ FAKE_COPILOT_AUTH: 'gh-cli' }))[0]).toEqual({ name: 'someone', source: 'sign-in' });
        fs.rmSync(config);
        // Only when asked, because it starts the tools.
        expect((await post<Listed>('listExtensions', PROVIDERS)).extensions.map(x => x.agentProvider.account)).toEqual([undefined, undefined, undefined, undefined]);
    }, 60_000);

    it('saves model settings, and refuses wrong ones', async () => {
        const update = async (id: string, agentProvider: object, paths: string[]) => {
            const { status, body } = await oneServiceAnswer(baseUrl, ExtensionService, 'updateExtension', {
                extension: { id: `provider:${id}`, agentProvider }, updateMask: paths.map(p => p.replace(/_(.)/g, (_, c: string) => c.toUpperCase())).join(','),
            });
            return { status, body, file: fs.readFileSync(configPath(), 'utf8') };
        };
        const log: string[] = [];
        const cases: Array<[string, object, string[], boolean]> = [
            ['copilot', { enabledModels: ['fake-large', 'gone'] }, ['agent_provider.enabled_models'], true],
            ['copilot', { modelEfforts: { a: 'high', b: 'low', c: '' } }, ['agent_provider.model_efforts'], true],
            ['copilot', { effortTiers: { high: { model: 'fake-large', effort: 'high' }, low: { model: 'fake-small' } } }, ['agent_provider.effort_tiers'], true],
            ['codex', { enabledModels: [], effortTiers: { medium: { model: 'gpt-x', effort: 'medium' } } }, ['agent_provider.enabled_models', 'agent_provider.effort_tiers'], true],
            ['claude', { effortTiers: {} }, ['agent_provider.effort_tiers'], true],
            ['copilot', { effortTiers: { low: { model: 'not-listed' } } }, ['agent_provider.effort_tiers'], false],
            ['copilot', { effortTiers: { odd: { model: 'fake-small' } } }, ['agent_provider.effort_tiers'], false],
            ['copilot', { effortTiers: { low: { model: '' } } }, ['agent_provider.effort_tiers'], false],
            ['copilot', {}, [], false],
            ['copilot', {}, ['name'], false],
            ['none', { enabledModels: [] }, ['agent_provider.enabled_models'], false],
        ];
        for (const [id, provider, paths, saves] of cases) {
            const saved = await update(id, provider, paths);
            const what = `${id} ${JSON.stringify(provider)}`;
            // Without the versions of the CLIs this machine has.
            const answer = JSON.stringify(saved.body, (key, value: unknown) => key === 'toolVersion' ? undefined : value);
            log.push(loggedAnswer(what, saved.status, `${answer}\n${saved.file}`));
            expect(saved.status === 200, what).toBe(saves);
        }
        const copilot = (await ext().getExtension({ id: 'provider:copilot' })).extension!.agentProvider!;
        expect(copilot).toMatchObject({ enabledModels: ['fake-large', 'gone'], modelEfforts: { a: 'high', b: 'low' }, effortTiers: { low: { model: 'fake-small', source: 'config' } } });
        expect(await post('getExtension', { id: 'provider:none' })).toMatchObject({ code: 'not_found' });
        expect(await post('deleteExtension', { id: 'provider:copilot' })).toMatchObject({ code: 'invalid_argument' });
        expect(log).toMatchSnapshot();
    }, 60_000);

    describe('one question to a model', () => {
        const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
        /** A line with the keys of its JSON in order. */
        const ordered = (line: string) => {
            const [, name, json] = /^([^{]*)(\{.*\})?$/s.exec(line)!;
            const sort = (key: string, value: unknown) => key === 'pid' ? undefined : value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
            return `${name}${json ? JSON.stringify(JSON.parse(json), sort) : ''}`;
        };
        /** What the tools were told since the last look; each client starts and ends a tool in its own words. */
        const told = () => {
            const lines = fs.existsSync(toolLog()) ? fs.readFileSync(toolLog(), 'utf8').replace(ID, '<id>').split('\n').filter(Boolean) : [];
            fs.rmSync(toolLog(), { force: true });
            return lines.filter(line => !/^spawn$|"method":"(connect|runtime\.|session\.(abort|detach))/.test(line)).map(ordered);
        };
        type Asked = { response?: string; model?: string; sessionId?: string; code?: string; message?: string };
        const one = async (request: object, last?: string) => {
            told();
            const { status, body } = await oneServiceAnswer(baseUrl, ExtensionService, 'queryModel', request);
            const { durationMs, ...answer } = JSON.parse(JSON.stringify(body).replace(ID, '<id>')) as Asked & { durationMs?: string };
            expect(durationMs === undefined).toBe(status !== 200);
            // Nobody waits for the tool to hear that it should stop.
            if (last) {await expect.poll(() => fs.readFileSync(toolLog(), 'utf8'), { timeout: 10_000 }).toContain(last);}
            return { status, answer, told: told() };
        };
        it.each([
            ['copilot', 'use a tool', 'listed: a b'],
            ['copilot', 'ask permission', 'permission: reject'],
            ['codex', 'hello', 'echo: hello'],
            ['codex', 'stream it', 'done'],
            ['claude', 'hello', 'echo: hello'],
            ['claude', 'use a tool', 'listed'],
        ])('%s answers "%s"', async (provider, prompt, response) => {
            const model = provider === 'claude' ? 'claude-some-1' : 'some-model';
            const asked = await one({ provider, prompt: `  ${prompt}\n`, model: ` ${model} ` });
            expect(asked).toMatchObject({ status: 200, answer: { model } });
            expect(asked.answer.response).toContain(response);
            expect(asked.answer.sessionId).toBeTruthy();
            expect(asked.told.join('\n')).toContain(model);
        }, 60_000);

        it('Copilot gets the MCP servers of the user', async () => {
            expect((await one({ provider: 'copilot', prompt: 'hi' })).told.join('\n')).toContain('my-server');
        }, 60_000);

        it.each([
            ['copilot', 'please fail', 'the model failed'],
            ['codex', 'please fail', 'model refused'],
            ['claude', 'please fail', 'error_during_execution'],
            ['claude', 'please crash', ''],
            ['claude', 'deaf', ''],
        ])('%s fails with "%s"', async (provider, prompt, message) => {
            const { status, answer } = await one({ provider, prompt });
            expect(status).toBe(500);
            expect(answer.code).toBe('unknown');
            expect(answer.message).toContain(message);
        }, 60_000);

        it('gives up in time', async () => {
            for (const provider of ['copilot', 'codex']) {
                const { answer } = await one({ provider, prompt: 'please wait', timeoutMs: 1 }, provider === 'codex' ? 'turn/interrupt' : undefined);
                expect(answer).toEqual({ code: 'unknown', message: expect.stringContaining('after 1000ms') });
            }
            expect((await one({ provider: 'claude', prompt: 'please wait', timeoutMs: 1500 })).answer.message).toBe('Request timed out after 1500ms');
        }, 60_000);

        it('Copilot fixes dictated words', async () => {
            told();
            extra({ FAKE_COPILOT_SAYS: '[{"find":"sink","replace":"sync"}]' });
            const { text } = await createCocClient(ServerService, createCocTransport({ baseUrl })).fixDictation({ text: 'sink it', context: 'The PR is on GitHub.' });
            expect(text).toBe('sync it');
            const asked = told().join('\n');
            expect(asked).toContain('gpt-6-luna');
            expect(asked).toContain('sink it');
        }, 60_000);

        it('refuses wrong questions', async () => {
            for (const [request, code] of [
                [{ prompt: 'hi' }, 'invalid_argument'],
                [{ provider: 'none', prompt: 'hi' }, 'invalid_argument'],
                [{ provider: 'codex', prompt: '  ' }, 'invalid_argument'],
            ] as const) {expect((await one(request)).answer.code).toBe(code);}
            const enable = (on: boolean) => createCocClient(SettingService, createCocTransport({ baseUrl })).updateSettings({
                scope: { kind: SettingScopeKind.SERVER }, values: { 'codex.enabled': fromJson(ValueSchema, on), 'claude.enabled': fromJson(ValueSchema, on) },
            });
            await enable(false);
            for (const provider of ['codex', 'claude', 'freehand']) {expect((await one({ provider, prompt: 'hi' })).answer.code).toBe('failed_precondition');}
            await enable(true);
        }, 60_000);
    });

    describe('installs', () => {
        const kind = 'EXTENSION_KIND_PROVIDER';
        const install = (source: string) => oneServiceAnswer(baseUrl, ExtensionService, 'installExtension', { kind, source });
        const npm = () => fs.existsSync(path.join(root, 'npm.log')) ? fs.readFileSync(path.join(root, 'npm.log'), 'utf8') : '';
        const flag = (name: string, on: boolean) => on ? fs.writeFileSync(path.join(root, name), '') : fs.rmSync(path.join(root, name), { force: true });
        const provider = async (id: string) => {
            const { body } = await oneServiceAnswer(baseUrl, ExtensionService, 'listExtensions', PROVIDERS);
            return (body as Listed).extensions.find(x => x.id === `provider:${id}`)!.agentProvider;
        };
        it('a provider that is there, and names that are none', async () => {
            for (const id of ['codex', ' claude ']) {expect(await post('installExtension', { kind, source: id })).toMatchObject({ extension: { agentProvider: { installStatus: 'installed' } } });}
            for (const id of ['', 'copilot', 'none']) {expect(await post('installExtension', { kind, source: id })).toMatchObject({ code: 'invalid_argument' });}
            expect(npm()).toBe('');
            // From here on neither is there.
            for (const vendor of ['@openai', '@anthropic-ai']) {fs.rmSync(path.join(dir, 'node_modules', vendor), { recursive: true });}
        }, 60_000);

        it('one that is missing, once at a time, and says how it goes', async () => {
            flag('npm-waits', true);
            expect(await install('codex')).toMatchObject({ status: 200, body: { extension: { id: 'provider:codex', agentProvider: { installStatus: 'installing' } } } });
            expect(await install('codex')).toMatchObject({ status: 409, body: { code: 'already_exists', message: 'Install already in progress' } });
            expect((await provider('codex')).installStatus).toBe('installing');
            flag('npm-waits', false);
            await expect.poll(async () => (await provider('codex')).installStatus, { timeout: 20_000 }).not.toBe('installing');
            const [, version] = /^@openai\/codex-sdk@(\S+)\n$/.exec(npm())!;
            expect(JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@openai', 'codex-sdk', 'package.json'), 'utf8'))).toEqual({ version });
        }, 60_000);

        it('a failed one says why, and can be tried again', async () => {
            flag('npm-fails', true);
            await install('claude');
            await expect.poll(async () => (await provider('claude')).installStatus, { timeout: 20_000 }).toBe('install-failed');
            const [, name] = /^Could not install (@anthropic-ai\/\S+)@[\d.]+: http:\/\/\S+ answered 404$/.exec((await provider('claude')).installError!)!;
            flag('npm-fails', false);
            await install('claude');
            await expect.poll(async () => (await provider('claude')).installStatus, { timeout: 20_000 }).not.toBe('installing');
            expect(npm()).toContain(`${name}@`);
            expect(fs.existsSync(path.join(root, 'node_modules', ...name.split('/'), 'package.json'))).toBe(true);
        }, 60_000);
    });
});
