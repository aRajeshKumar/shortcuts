/**
 * The end coc-server suggests for a prompt that someone is typing, and what it
 * tells the scripted Copilot, Codex or Claude tool for it, as in the snapshots.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromJson, toJson } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatService, createCocClient, createCocTransport, SettingScopeKind, SettingService } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '../helpers/chat-store';
import { expectLogged } from './answer-log';
import { rustFrontUnavailable, type RustFront } from './targets';
import { installFakeCodex, startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

interface Ask { prefix: string; workspaceId?: string; processId?: string; surface?: string; mode?: string }

describe.skipIf(why !== undefined)(`Rust front prompt completion${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let front: RustFront;
    let baseUrl: string;
    const toolLog = (agent: 'codex' | 'claude') => path.join(dir, `${agent}-tools.log`);
    /** Makes `agent` the one that completes prompts. */
    const runOn = (agent: string) => createCocClient(SettingService, createCocTransport({ baseUrl }))
        .updateSettings({ scope: { kind: SettingScopeKind.SERVER }, values: { defaultProvider: fromJson(ValueSchema, agent) } });
    /** What was suggested in this test, and what the tool was told. */
    let log: unknown[] = [];

    const cliLog = () => path.join(dir, 'cli.log');
    const catalogClients = new Set<string>();
    /** What a tool was told since the last look, without the ids. */
    const told = () => {
        const lines = fs.existsSync(cliLog()) ? fs.readFileSync(cliLog(), 'utf8').split('\n').filter(Boolean) : [];
        fs.rmSync(cliLog(), { force: true });
        const records = lines.map(line => JSON.parse(line.replace(UUID, '<id>')) as { cli: string; method?: string; params?: Record<string, unknown>; answer?: unknown });
        for (const line of records) {
            if (line.method === 'models.list') {catalogClients.add(line.cli);}
        }
        return records.filter(line => !catalogClients.has(line.cli)).map(({ cli: _cli, ...line }) => line)
            // Each client says hello in its own words, which its own tests cover, and
            // a turn's `session.model.list` only warms the CLI's model catalog.
            .filter(line => line.method !== 'connect' && line.method !== 'session.model.list');
    };
    const prefer = (promptAutocomplete: unknown) => fs.writeFileSync(path.join(dir, 'data', 'preferences.json'), JSON.stringify({ global: { promptAutocomplete } }));

    const ask = async ({ prefix, workspaceId, processId, surface, mode }: Ask) => {
        const { completion, source, historySource } = await createCocClient(ChatService, createCocTransport({ baseUrl }))
            .completePrompt({ prefix, projectId: workspaceId, chatId: processId, surface, mode });
        return { completion, source, historySource };
    };
    /** The suggestion, and what the tool was told. */
    async function suggested(request: Ask) {
        const answer = await ask(request);
        const lines = told();
        log.push({ request, answer, lines: plain(lines) });
        return { ...answer, prompts: lines.filter(line => line.method === 'session.send').map(line => String(line.params!.prompt)), lines };
    }
    /** Without this machine's folders. */
    const plain = (lines: unknown) => JSON.parse(JSON.stringify(lines).replaceAll(JSON.stringify(os.homedir()).slice(1, -1), '<home>').replaceAll(JSON.stringify(dir).slice(1, -1), '<dir>').replaceAll(JSON.stringify(process.cwd()).slice(1, -1), '<cwd>')) as unknown;
    /** What the settings say about the model. */
    const status = async () => {
        const { values } = await createCocClient(SettingService, createCocTransport({ baseUrl }))
            .getSettings({ scope: { kind: SettingScopeKind.SERVER }, keys: ['promptAutocomplete.status'] });
        return toJson(ValueSchema, values['promptAutocomplete.status']);
    };

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-completion-')));
        // No sign-in of this machine is read.
        installFakeCodex(dir, [{ slug: 'my-model', display_name: 'My model', visibility: 'list' }]);
        fs.mkdirSync(path.join(dir, 'data'));
        prefer({ enabled: true });
        front = await startWithoutNode(dir, 'ws-a', {}, 'codex:\n  enabled: true\n', {
            COPILOT_HOME: path.join(dir, 'copilot'), COPILOT_GITHUB_TOKEN: '', FAKE_COPILOT_LAST_LINE: '', FAKE_CLAUDE_LAST_LINE: '',
            FAKE_COPILOT_LOG_CLI: '1', FAKE_CODEX_LOG: toolLog('codex'), FAKE_CLAUDE_LOG: toolLog('claude'), FAKE_LOG_PARAMS: '1',
        });
        baseUrl = front.url;
        const store = new SqliteProcessStore({ dbPath: path.join(dir, 'data', 'processes.db') });
        const chat = (id: string, workspaceId: string, fullPrompt: string, minute: number, followUps: string[] = []) => store.addProcess({
            id, type: 'queue-chat', promptPreview: fullPrompt.slice(0, 20), fullPrompt, status: 'completed',
            startTime: new Date(Date.UTC(2026, 0, 1, 0, minute)), metadata: { type: 'queue-chat', workspaceId },
            conversationTurns: followUps.map((content, turnIndex) => ({ role: 'user' as const, content, timestamp: new Date(Date.UTC(2026, 0, 1, 1, minute + turnIndex)), turnIndex, timeline: [] })),
        });
        await chat('one', 'ws-a', 'Fix the login page', 1, ['now add a test for 100% of it', 'and push it']);
        await chat('two', 'ws-a', 'Fix the login page', 2);
        await chat('three', 'ws-b', 'Fix the build — 日本語 too', 3, ['now rename it']);
        store.close();
    }, 120_000);

    afterAll(async () => {
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }, 60_000);

    beforeEach(() => { log = []; });
    afterEach(() => { expectLogged(log); });

    it('asks something small at the start, so the first real one is quick', async () => {
        await expect.poll(() => fs.existsSync(cliLog()) ? fs.readFileSync(cliLog(), 'utf8') : '', { timeout: 20_000 }).toContain('session.detach');
        log.push(plain(told()));
    }, 60_000);

    it('suggests nothing when it is off, or for a text too short or too long', async () => {
        for (const preference of [undefined, { enabled: false }]) {
            prefer(preference);
            expect((await suggested({ prefix: 'Fix the' })).completion).toBe('');
        }
        prefer({ enabled: true });
        for (const prefix of ['', '  ', ' ab', 'x'.repeat(501)]) {expect((await suggested({ prefix })).lines).toEqual([]);}
    }, 60_000);

    it('takes the end from earlier prompts', async () => {
        const history = (prefix: string) => suggested({ prefix, mode: 'history' });
        expect(await history('  fix the l')).toMatchObject({ completion: 'ogin page', source: 'history', historySource: 'initial', prompts: [] });
        expect(await history('now add a test for 100%')).toMatchObject({ completion: ' of it', historySource: 'follow-up' });
        expect((await history('Fix the build — 日')).completion).toBe('本語 too');
        expect((await history('nobody wrote this')).completion).toBe('');
    }, 60_000);

    it('asks the model with the closest prompts, and refuses it every permission', async () => {
        prefer({ enabled: true, ai: { model: 'fake-large' } });
        const found = await suggested({ prefix: 'Fix the lo complete: gin form', workspaceId: 'ws-a', processId: 'one', surface: 'queue' });
        expect(found).toMatchObject({ completion: 'gin form', source: 'ai', historySource: '' });
        expect(found.prompts).toHaveLength(1);
        expect(found.prompts[0]).toContain('- and push it');
        expect(found.lines.find(line => line.method === 'session.create')!.params).toMatchObject({ model: 'fake-large' });
        expect(found.lines).toContainEqual(expect.objectContaining({ params: expect.objectContaining({ result: { kind: 'reject' } }) }));
    }, 60_000);

    it('chooses a model from the live catalog and never replaces an unavailable explicit model', async () => {
        prefer({ enabled: true });
        const found = await suggested({ prefix: 'Dynamic complete: model', mode: 'ai' });
        expect(found.lines.find(line => line.method === 'session.model.switchTo')!.params).toMatchObject({ modelId: 'fake-large', reasoningEffort: 'low' });
        prefer({ enabled: true, ai: { model: 'retired-model' } });
        expect(await suggested({ prefix: 'Unavailable complete: hidden', mode: 'ai' })).toMatchObject({ completion: '', prompts: [] });
        prefer({ enabled: true });
    }, 60_000);

    it('reports unusable replies and skips only automatic models after three in a row', async () => {
        prefer({ enabled: true });
        for (let i = 0; i < 3; i++) {
            expect(await suggested({ prefix: `Unusable reply number ${i}`, mode: 'ai' })).toMatchObject({ completion: '' });
            expect(await status()).toEqual(i < 2 ? {
                model: 'fake-large', error: 'Model "fake-large" answered, but not with a usable suggestion.',
            } : { model: 'fake-small' });
        }
        const next = await suggested({ prefix: 'After unusable replies complete: recovered', mode: 'ai' });
        expect(next.lines.find(line => line.method === 'session.create')!.params).toMatchObject({ model: 'fake-small' });
        prefer({ enabled: true, ai: { model: 'fake-large' } });
        const explicit = await suggested({ prefix: 'Explicit retry complete: restored', mode: 'ai' });
        expect(explicit.lines.find(line => line.method === 'session.create')!.params).toMatchObject({ model: 'fake-large' });
        prefer({ enabled: true });
    }, 60_000);

    it('keeps a working model after three null replies and clears its prior failures', async () => {
        prefer({ enabled: true });
        for (let i = 0; i < 2; i++) {
            await suggested({ prefix: `Invalid before null ${i}`, mode: 'ai' });
        }
        for (let i = 0; i < 3; i++) {
            expect(await suggested({ prefix: `Valid null ${i} no suggestion`, mode: 'ai' })).toMatchObject({ completion: '' });
            expect(await status()).toEqual({ model: 'fake-large' });
        }
    }, 60_000);

    it('keeps an answer for the same text, and asks again for another place', async () => {
        const text = { prefix: 'Keep this complete: around', workspaceId: 'ws-a' };
        expect((await suggested(text)).prompts).toHaveLength(1);
        expect(await suggested(text)).toMatchObject({ completion: 'around', prompts: [] });
        expect((await suggested({ ...text, workspaceId: 'ws-b' })).prompts).toHaveLength(1);
        expect((await suggested({ ...text, surface: 'follow-up' })).prompts).toHaveLength(1);
        expect((await suggested({ ...text, surface: 'elsewhere' })).prompts).toEqual([]);
    }, 60_000);

    it('falls back to history only when it may, and when the model says nothing it can use', async () => {
        for (const mode of ['ai', 'hybrid', undefined, 'odd']) {
            expect((await suggested({ prefix: 'Fix the login', mode })).completion, String(mode)).toBe(mode === 'ai' ? '' : ' page');
        }
        prefer({ enabled: true, ai: { enabled: false } });
        expect((await suggested({ prefix: 'Fix the log' })).prompts).toEqual([]);
        expect((await suggested({ prefix: 'Fix the log', mode: 'ai' })).prompts).toHaveLength(1);
        prefer({ enabled: true, ai: { includeGlobalHistory: true, maxHistoryItems: 1, maxCompletionChars: 20 } });
        const everywhere = await suggested({ prefix: 'Fix the complete: much too long for this one' });
        expect(everywhere).toMatchObject({ completion: '' });
        expect(everywhere.prompts[0]).toContain('Past prompts');
    }, 60_000);

    it('gives up in time', async () => {
        prefer({ enabled: true, ai: { timeoutMs: 1000 } });
        const started = Date.now();
        const text = { prefix: 'Fix the login please wait' };
        expect(await ask(text)).toMatchObject({ completion: '' });
        // Nobody waits for the CLI to hear it.
        await expect.poll(() => fs.readFileSync(cliLog(), 'utf8'), { timeout: 10_000 }).toMatch(/session\.abort[^]*session\.detach/);
        log.push(plain(told()));
        expect(Date.now() - started).toBeLessThan(10_000);
        prefer({ enabled: true });
        const next = { prefix: 'After that complete: it works' };
        expect(await ask(next)).toMatchObject({ completion: 'it works', source: 'ai' });
        told();
    }, 60_000);

    it('starts the tool again when it is gone', async () => {
        expect((await ask({ prefix: 'Fix the login crash now' })).completion).toBe('');
        told();
        expect((await suggested({ prefix: 'Once more complete: with feeling' })).completion).toBe('with feeling');
    }, 60_000);

    describe.each(['codex', 'claude'] as const)('a server that runs on %s', agent => {
        /** What the tool was told since the last look. */
        const heard = () => {
            let text = fs.existsSync(toolLog(agent)) ? fs.readFileSync(toolLog(agent), 'utf8') : '';
            fs.rmSync(toolLog(agent), { force: true });
            if (agent === 'claude') {
                const records = text.split('\n').filter(Boolean).map(line => JSON.parse(line) as { pid: number; method?: string; params?: string[] });
                // Standalone catalog reads have their own tests; compare inference only.
                const discovery = new Set(records.filter(line => line.method === 'start'
                    && line.params?.includes('--tools') && !line.params.includes('--model')).map(line => line.pid));
                text = records.filter(line => !discovery.has(line.pid)).map(line => JSON.stringify(line)).join('\n') + '\n';
            }
            return text.replace(UUID, '<id>').replace(/"pid":\d+,/g, '');
        };
        /** Its lines; the JSON of each read, since only the order of its keys differs. */
        const lines = (text: string) => text.split('\n').map(line => { const at = line.indexOf('{'); return at < 0 ? line : [line.slice(0, at), JSON.parse(line.slice(at)) as unknown]; });
        beforeAll(async () => { await runOn(agent); });
        beforeEach(() => { heard(); });

        it('asks its model', async () => {
            const model = agent === 'claude' ? 'sonnet' : 'my-model';
            prefer({ enabled: true, ai: { model } });
            for (const mode of ['ai', 'hybrid']) {
                const text = { prefix: 'Fix the login please', workspaceId: 'ws-a', mode };
                const answer = await ask(text);
                const there = heard();
                expect(there).toContain(model);
                log.push({ text, answer, there: plain(lines(there)) });
            }
        }, 60_000);

        it('gives up in time', async () => {
            prefer({ enabled: true, ai: { timeoutMs: 1000 } });
            const started = Date.now();
            expect(await ask({ prefix: 'Fix the login and wait' })).toMatchObject({ completion: '' });
            expect(Date.now() - started).toBeLessThan(8000);
            // Nobody waits for the tool to hear it; the next test would.
            if (agent === 'codex') {await expect.poll(() => fs.readFileSync(toolLog(agent), 'utf8'), { timeout: 10_000 }).toContain('turn/interrupt');}
        }, 60_000);
    });

    it('takes the end from history for an agent that completes nothing', async () => {
        await runOn('freehand');
        expect(await suggested({ prefix: 'Fix the login' })).toMatchObject({ completion: ' page', source: 'history', prompts: [] });
        expect((await suggested({ prefix: 'Fix the login', mode: 'ai' })).completion).toBe('');
    }, 60_000);
});
