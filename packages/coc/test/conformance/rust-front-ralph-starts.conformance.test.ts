/**
 * Starting Ralph sessions (CreateAutomation `ralph`): launches, interviews, the start of an
 * interview's goal here or elsewhere, and Ask chats that become an interview. Checks the answers,
 * session files, tasks, chats and worktrees. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NativeDatabase, RalphGrillingStore, RalphSessionStore, reconcileRalphGrillingGoal } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore, type AIProcess } from '../helpers/chat-store';
import { expectLogged, lines, loggedAnswer } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

type Loose = Record<string, any>;

const why = rustFrontUnavailable();
const [REPO, PLAIN] = ['ws-start', 'ws-plain'];
const AT = '2026-12-01T10:00:00.000Z';
const GOAL = '## Goal\nMake it work é 😀\n\n## Notes\nnone';

describe.skipIf(why !== undefined)(`Rust front Ralph starts${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let root: string;
    const settings = (on: boolean) => ['ralph:', `  enabled: ${on}`, 'features:', `  gitWorktreeExecution: ${on}`, `  autoAgentProviderRouting: ${on}`];
    const folder = (repo = REPO) => path.join(root, repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder(), encoding: 'utf8' });

    async function start(ralph: Loose, on = front): Promise<{ status: number; body: Loose }> {
        const answer = await fetch(`${on.url}/rpc/coc.v1.AutomationService/CreateAutomation`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ralph }),
        });
        return { status: answer.status, body: await answer.json() as Loose };
    }

    function rows(sql: string, ...values: string[]): Loose[] {
        const db = new NativeDatabase(path.join(front.dataDir, 'processes.db'));
        try {
            return db.prepare(sql).all(...values) as Loose[];
        } finally {
            db.close();
        }
    }
    const tasks = (session: string) => rows('SELECT * FROM queue_tasks WHERE instr(payload, ?) ORDER BY rowid', session)
        // The queue of a new worktree is not paused, so its task may have started.
        .map(task => task.status === 'running' ? { ...task, status: 'queued', started_at: null, queue_position: 0 } : task)
        .map(({ payload, config, ...task }) => ({ ...Object.fromEntries(Object.entries(task).sort()), payload: inOrder(JSON.parse(payload)), config: JSON.parse(config) }));
    /** The place of a field that is filled in later does not matter. */
    const inOrder = ({ workingDirectory, provider, ...payload }: Loose) => ({ ...payload, workingDirectory, provider });

    /** Everything a start left behind of a session and its chat. */
    async function left(session: string, chat?: string): Promise<string> {
        const repo = path.join(front.dataDir, 'repos', REPO);
        const files = path.join(repo, 'ralph-sessions', session);
        const goal = path.join(repo, 'notes', 'Plans', `${session}.goal.md`);
        const process = chat ? await store.getProcess(chat) : undefined;
        return JSON.stringify({
            files: fs.existsSync(files) ? Object.fromEntries(fs.readdirSync(files).map(name => [name, fs.readFileSync(path.join(files, name), 'utf8')])) : 'none',
            goal: fs.existsSync(goal) ? fs.readFileSync(goal, 'utf8') : 'none',
            tasks: tasks(session),
            worktrees: rows('SELECT json FROM documents WHERE collection = ? AND id = ?', 'git-worktrees', session),
            chat: process && { metadata: process.metadata, turns: process.conversationTurns, preview: process.lastMessagePreview },
        }, null, 1);
    }

    /** Without what differs between runs: ids, times and folders. */
    const alike = (value: string, names: string[] = []) => [[root, 'ROOT'], [front.dataDir, 'DATA'], ...names.map((name, at) => [name, `NAME${at}`])].reduce((text, [from, to]) => text.replaceAll(from, to), value)
        .replaceAll(/ralph-1[789]\d{11}-[a-z0-9]{1,6}/g, 'SESSION').replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'UUID')
        .replaceAll(/(coc\/[\w-]+)-[0-9a-f]{8}\b/g, '$1-HASH').replaceAll(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, at => at === AT ? 'then' : 'now')
        .replaceAll(/(": )1[789]\d{11}(?=[,\n])/g, '$10').replaceAll(/(?<!\d)1[789]\d{11}(-\w+)?\b/g, 'made').replaceAll(/"queue_position": \d+/g, '"queue_position": 0');

    const withoutCommits = (text: string) => text.replaceAll(/\b[0-9a-f]{40}\b/g, 'COMMIT');

    interface Asked { names?: string[]; chat?: string; session?: string; ralph: Loose }

    let log: string[] = [];
    beforeEach(() => { log = []; });
    afterEach(() => expectLogged(log));

    /** Asks for what `make` returns for a new name. The log has the answer and what it left behind. */
    async function ask(make: (name: string) => Asked | Promise<Asked>): Promise<{ status: number; body: Loose; left: string; asked: Asked }> {
        const asked = await make(`name-${Math.random().toString(36).slice(2, 8)}`);
        const { status, body } = await start(asked.ralph);
        const session = asked.session ?? body.ralph?.sessionId;
        const there = session ? alike(await left(session, asked.chat), asked.names) : '';
        log.push(loggedAnswer(alike(JSON.stringify(asked.ralph), asked.names), status, withoutCommits(alike(JSON.stringify(body), asked.names))));
        if (there) {log.push(...lines(JSON.parse(withoutCommits(there))));}
        return { status, body, left: there, asked };
    }

    const refused = async (make: (name: string) => Asked | Promise<Asked>): Promise<string> => {
        const { status, body } = await ask(make);
        expect(status).not.toBe(200);
        return body.message as string;
    };
    const launch = (over: Loose) => () => ({ ralph: { launch: { goalSpec: ` ${GOAL} `, repoId: REPO, ...over } } });

    async function addChat(id: string, over: Loose = {}, metadata: Loose = {}, turns: Loose[] = []): Promise<void> {
        await store.addProcess({
            id, type: 'chat', promptPreview: 'p', fullPrompt: 'p', status: 'completed', startTime: new Date(AT), endTime: new Date(AT), workingDirectory: folder(),
            metadata: { type: 'chat', workspaceId: REPO, mode: 'ask', provider: 'claude', ...metadata },
            conversationTurns: turns.map((turn, turnIndex) => ({ timestamp: new Date(AT), turnIndex, timeline: [], ...turn })), ...over,
        } as unknown as AIProcess);
    }

    /** A finished interview, whose goal the user can start. */
    async function interview(name: string, over: Loose = {}, metadata: Loose = {}): Promise<{ chat: string; session: string; names: string[]; revision: string }> {
        const [chat, session] = [`queue_${name}`, `ralph-${name}`];
        await addChat(chat, over, { ralph: { phase: 'grilling', sessionId: session }, ...metadata }, [{ role: 'user', content: 'Ask me' }, { role: 'assistant', content: `Done.\n${GOAL}` }]);
        await new RalphSessionStore({ dataDir: front.dataDir }).initSession(REPO, session, { originalGoal: '', phase: 'grilling', maxIterations: 4 });
        await new RalphGrillingStore(front.dataDir).write({ workspaceId: REPO, sessionId: session, processId: chat });
        const process = (await store.getProcess(chat))!;
        const { state, patch } = await reconcileRalphGrillingGoal(front.dataDir, { workspaceId: REPO, sessionId: session, process: process as never });
        if (patch) {await store.updateProcess(chat, { metadata: { ...process.metadata, ...patch } as never });}
        return { chat, session, names: [name], revision: state?.goal?.revision ?? 'none' };
    }
    type Interview = Awaited<ReturnType<typeof interview>>;
    const starting = ({ chat, session, names, revision }: Interview, over: Loose = {}): Asked =>
        ({ chat, session, names, ralph: { interview: { chatId: chat, goalSpec: GOAL, goalRevision: revision, ...over } } });

    /** Asks for more of an earlier one. */
    const again = (earlier: Asked, ralph: Loose = earlier.ralph) => ask(() => ({ ...earlier, ralph }));

    beforeAll(async () => {
        root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-ralph-starts-')));
        front = await startRustFront('127.0.0.1', {
        }, false, undefined, settings(true));
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        for (const repo of [REPO, PLAIN]) {fs.mkdirSync(folder(repo));}
        git('init', '-q', '-b', 'main');
        fs.writeFileSync(path.join(folder(), 'a.txt'), 'a');
        git('add', '.');
        git('commit', '-qm', 'one');
        for (const [method, request] of [
            ...[REPO, PLAIN].map(id => ['ProjectService/CreateRepo', { id, rootPath: folder(id), name: id }] as const),
            // Paused, so that no task starts.
            ['ChatService/UpdateQueue', { controls: { paused: true }, updateMask: 'paused' }],
            ...[REPO, PLAIN].map(id => ['ChatService/UpdateQueue', { repoId: id, controls: { paused: true }, updateMask: 'paused' }] as const),
        ] as const) {
            const answer = await fetch(`${front.url}/rpc/coc.v1.${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
            expect(answer.status, await answer.text()).toBe(200);
        }
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it('says what it can start', async () => {
        expect((await ask(() => ({ ralph: { capabilities: {} } }))).body).toEqual({ ralph: { capabilities: { grilling: true, approvedStart: true, version: 1 } } });
        await refused(() => ({ ralph: {} }));
        for (const kind of ['interview', 'approval', 'promote']) {
            expect(await refused(() => ({ ralph: { [kind]: {} } }))).toBe('chat_id is required');
            await refused(() => ({ ralph: { [kind]: { chatId: 'queue_none', goalSpec: GOAL } } }));
        }
    }, 60_000);

    it('launches a goal', async () => {
        const done = await ask(launch({}));
        expect(done.status).toBe(200);
        expect(done.left).toContain(`\\"baselineSha\\": \\"${git('rev-parse', 'HEAD').trim()}\\"`);
        expect(done.left).toContain('Ralph iteration 1');
        await ask(launch({ entryPoint: 'execute', title: ` ${'long é😀 '.repeat(20)}`, folderPath: folder(PLAIN), workingDirectory: folder(PLAIN), ai: { provider: 'codex', model: ' gpt ', reasoningEffort: 'low' } }));
        await ask(launch({ folderPath: folder(), spawnedFromChatId: 'queue_x', ai: { effortTier: 'high', autoProviderRouting: true } }));
        await ask(launch({ repoId: PLAIN, worktree: { enabled: false } }));
        await ask(launch({ worktree: { enabled: false } }));
        fs.writeFileSync(path.join(front.dataDir, 'repos', REPO, 'preferences.json'), JSON.stringify({ maxRalphIterations: 7 }));
        expect((await ask(launch({}))).left).toContain('\\"maxIterations\\": 7');
    }, 90_000);

    it.each([
        ['without a goal', { goalSpec: ' \n' }], ['with an unknown way in', { entryPoint: 'x' }], ['with an unknown provider', { ai: { provider: 'x' } }],
        ['with an unknown tier', { ai: { effortTier: 'max' } }], ['with a worktree that is no request', { worktree: { enabled: 'yes' } }], ['from a bad base', { worktree: { enabled: true, baseRef: '-x' } }],
        ['from a base that is not there', { worktree: { enabled: true, baseRef: 'none' } }], ['in a worktree of no repo', { repoId: '', worktree: { enabled: true } }],
        ['in a worktree of an unknown repo', { repoId: 'none', worktree: { enabled: true } }], ['in a worktree of a folder without Git', { repoId: PLAIN, worktree: { enabled: true } }],
        ['as an interview of no repo', { entryPoint: 'grill', repoId: '' }], ['as an interview of an unknown repo', { entryPoint: 'grill', repoId: 'none' }], ['as an interview in a worktree', { entryPoint: 'grill', worktree: { enabled: true } }],
        ['with an id that is none', { requestId: 'x' }], ['with an id but no repo', { requestId: randomUUID(), repoId: '' }], ['with an id in an unknown repo', { requestId: randomUUID(), repoId: 'none' }],
    ])('launches nothing %s', async (_name, over) => {
        await refused(launch(over));
    }, 60_000);

    it('launches in a worktree', async () => {
        const done = await ask(launch({ worktree: { enabled: true, baseRef: ' main ' } }));
        expect(done).toMatchObject({ status: 200, body: { ralph: { worktree: { status: 'active', branch: expect.stringMatching(/^coc\/goal-/) } } } });
        expect(fs.readdirSync(done.body.ralph.worktree.path)).toContain('a.txt');
        fs.writeFileSync(path.join(folder(), 'b.txt'), 'b');
        expect((await ask(launch({ goalSpec: '# ', worktree: { enabled: true } }))).body.ralph.worktreeWarning).toContain('uncommitted');
        fs.rmSync(path.join(folder(), 'b.txt'));
    }, 60_000);

    it('opens an interview', async () => {
        const done = await ask(launch({ entryPoint: 'grill' }));
        expect(done).toMatchObject({ status: 200, body: { ralph: { phase: 'grilling', repoId: REPO } } });
        expect(done.left).toContain('Save the final synthesized ## Goal artifact');
        await ask(launch({ entryPoint: 'grill', title: ' My goal ', ai: { provider: 'copilot', model: 'm', reasoningEffort: 'high' } }));
        await ask(launch({ entryPoint: 'grill', ai: { effortTier: 'low', autoProviderRouting: true } }));
    }, 60_000);

    it('launches once for an id', async () => {
        for (const over of [{}, { entryPoint: 'execute', title: 'T', worktree: { enabled: true } }, { entryPoint: 'grill' }]) {
            const ids = [randomUUID(), randomUUID().toUpperCase()];
            const first = await ask(() => ({ ralph: { launch: { goalSpec: GOAL, repoId: REPO, requestId: ids[0], spawnedFromChatId: 'queue_x', ...over } }, names: [ids.shift()!] }));
            expect(first.status).toBe(200);
            const twice = await again(first.asked);
            expect(twice.body).toEqual(first.body);
            expect(await refusedAgain(first.asked, { goalSpec: 'other' })).toContain('already belongs to another goal');
        }
    }, 90_000);
    const refusedAgain = async (earlier: Asked, over: Loose) => {
        const { status, body } = await again(earlier, { launch: { ...earlier.ralph.launch, ...over } });
        expect(status).not.toBe(200);
        return body.message as string;
    };

    it('remembers a launch that failed or was cut off', async () => {
        const admission = (id: string) => path.join(front.dataDir, 'repos', REPO, 'ralph-sessions', `ralph-approved-${id}`, 'admission.json');
        for (const [entryPoint, status, result, message] of [
            ['grill', 'rejected', { ok: false, error: 'Because' }, 'Because'], ['grill', 'rejected', undefined, 'was rejected'],
            ['execute', 'admitting', undefined, 'uncertain'], ['execute', 'rejected', undefined, undefined],
        ] as const) {
            const { status: code, body } = await ask(name => {
                const id = randomUUID();
                fs.mkdirSync(path.dirname(admission(id)), { recursive: true });
                fs.writeFileSync(admission(id), JSON.stringify({ goalSpec: GOAL, entryPoint, status, result }));
                return { names: [name], session: `ralph-approved-${id}`, ralph: { launch: { goalSpec: GOAL, repoId: REPO, requestId: id, entryPoint } } };
            });
            if (message) {expect(body.message).toContain(message);} else {expect(code).toBe(200);}
        }
        // Queued, but nobody could say so.
        const cut = await ask(name => {
            const id = randomUUID();
            return { names: [name], session: `ralph-approved-${id}`, ralph: { launch: { goalSpec: GOAL, repoId: REPO, requestId: id, entryPoint: 'execute' } } };
        });
        fs.writeFileSync(admission(cut.asked.ralph.launch.requestId), JSON.stringify({ goalSpec: GOAL, entryPoint: 'execute', status: 'admitting' }));
        const queued = await again(cut.asked);
        expect(queued).toMatchObject({ status: 200, body: { ralph: { phase: 'executing' } } });
        expect(queued.left).toContain('admitted');
    }, 90_000);

    it('starts the goal of an interview, once', async () => {
        const done = await ask(async name => starting(await interview(name)));
        expect(done.status).toBe(200);
        expect(done.left).toContain('\\"status\\":\\"admitted\\"');
        expect(done.left).toContain('\\"phase\\": \\"executing\\"');
        expect((await again(done.asked)).body).toEqual(done.body);
        await ask(async name => starting(await interview(name), { repoId: REPO, ai: { provider: 'codex' }, worktree: { enabled: true } }));
        // The user may have edited the text they reviewed.
        await ask(async name => starting(await interview(name, {}, { ralph: { phase: 'grilling', sessionId: `ralph-${name}`, maxIterations: 9 } }), { goalSpec: '## Goal\nLess' }));
        // Interviews of old versions have no state.
        const old = await ask(async name => {
            await addChat(name, {}, { ralph: { phase: 'grilling', sessionId: `s-${name}` }, workspaceId: undefined });
            return { chat: name, session: `s-${name}`, names: [name], ralph: { interview: { chatId: `queue_${name}`, goalSpec: 'Just do it', repoId: REPO } } };
        });
        expect(old.status).toBe(200);
    }, 90_000);

    it('starts one goal when asked twice at the same time', async () => {
        const one = await interview('race');
        const [a, b] = await Promise.all([start(starting(one).ralph), start(starting(one).ralph)]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(a.body).toEqual(b.body);
        expect(tasks('ralph-race')).toHaveLength(1);
    }, 60_000);

    it.each<[string, Loose, Loose, Loose]>([
        ['without a goal', { goalSpec: ' ' }, {}, {}], ['of an unknown provider', { ai: { provider: 'x' } }, {}, {}], ['in a wrong worktree', { worktree: { enabled: 1 } }, {}, {}],
        ['that still runs', {}, { status: 'running' }, {}], ['that is none', {}, {}, { ralph: 'none' }], ['that is over', {}, {}, { ralph: { phase: 'executing', sessionId: 'x' } }],
        ['without a session', {}, {}, { ralph: { phase: 'grilling' } }], ['of another repo', { repoId: PLAIN }, {}, {}], ['that changed', { goalRevision: 'old' }, {}, {}],
        ['whose goal says nothing', { goalSpec: 'Do it' }, {}, {}], ['with a base that is not there', { worktree: { enabled: true, baseRef: 'none' } }, {}, {}],
    ])('does not start an interview %s', async (_name, over, chat, metadata) => {
        await refused(async name => {
            const made = await interview(name);
            await store.updateProcess(made.chat, { ...chat, metadata: { ...(await store.getProcess(made.chat))!.metadata!, ...metadata } } as never);
            return starting(made, over);
        });
    }, 60_000);

    it('does not start a goal that changed on disk, or before the answers', async () => {
        const goalOf = (session: string) => path.join(front.dataDir, 'repos', REPO, 'notes', 'Plans', `${session}.goal.md`);
        const changed = async (name: string) => {
            const made = await interview(name);
            fs.writeFileSync(goalOf(made.session), '## Goal\nOther');
            return made;
        };
        expect(await refused(async name => starting(await changed(name)))).toContain('stale');
        const pending = async (name: string) => {
            const made = await interview(name);
            await store.updateProcess(made.chat, { pendingAskUser: { questions: [], batchId: 'b' } } as never);
            return made;
        };
        expect(await refused(async name => starting(await pending(name)))).toContain('pending interview questions');
    }, 60_000);

    const reserve = (made: Interview, over: Loose = {}): Asked => ({ ...starting(made), ralph: { approval: { chatId: made.chat, targetKey: `srv:${PLAIN}`, goalSpec: GOAL, goalRevision: made.revision, ...over } } });

    it('approves a start elsewhere, and keeps what ran there', async () => {
        const done = await ask(async name => reserve(await interview(name)));
        expect(done.body.ralph.requestId).toMatch(/^[0-9a-f-]{36}$/);
        const { asked, body } = done;
        expect((await again(asked)).body).toEqual(body);
        const no = async (over: Loose) => {
            const tried = await again(asked, { approval: { ...asked.ralph.approval, ...over } });
            expect(tried.status).not.toBe(200);
        };
        await no({ targetKey: 'srv:other' });
        await no({ goalSpec: 'other' });
        // Not here, before it runs there.
        expect((await again(asked, { interview: { chatId: asked.chat, goalSpec: GOAL } })).body.message).toContain('another target');
        const receipt = (execution: Loose, requestId = body.ralph.requestId) =>
            ({ approval: { chatId: asked.chat, requestId, execution: { repoId: PLAIN, sessionId: 's', chatId: 'queue_c', ...execution } } });
        for (const wrong of [receipt({ remote: true }, 'x'), receipt({ repoId: 'none', remote: true }), receipt({})]) {expect((await again(asked, wrong)).status).not.toBe(200);}
        expect((await again(asked, receipt({ remote: true }))).body).toEqual({ ralph: { admitted: true } });
        expect((await again(asked, receipt({ remote: true }))).body).toEqual({ ralph: { admitted: true } });
        expect((await again(asked, receipt({ remote: true, sessionId: 'other' }))).body.message).toContain('another execution');
        expect((await again(asked)).body.ralph.execution).toMatchObject({ repoId: PLAIN, remote: true });
        expect((await again(asked, { interview: { chatId: asked.chat, goalSpec: GOAL } })).body.ralph).toMatchObject({ chatId: 'queue_c', sessionId: 's' });
    }, 90_000);

    it('checks that an approved goal runs on this server', async () => {
        for (const stored of [true, false]) {
            const { asked, body } = await ask(async name => reserve(await interview(name), { targetKey: `srv:${REPO}` }));
            const run = stored ? undefined : (await start({ launch: { goalSpec: GOAL, repoId: REPO } })).body.ralph;
            if (stored) {await addChat('ran', {}, { ralph: { phase: 'executing', sessionId: 's-ran' } });}
            const at = { repoId: REPO, sessionId: run?.sessionId ?? 's-ran', chatId: run?.chatId ?? 'ran' };
            const receipt = (over: Loose) => again(asked, { approval: { chatId: asked.chat, requestId: body.ralph.requestId, execution: { ...at, ...over } } });
            expect((await receipt({ sessionId: 'other' })).status).not.toBe(200);
            expect((await receipt({})).body).toEqual({ ralph: { admitted: true } });
            if (stored) {await store.removeProcess('ran');}
        }
    }, 90_000);

    it.each<[string, Loose, Loose, Loose]>([
        ['without a target', { targetKey: '' }, {}, {}], ['with a long target', { targetKey: 'x'.repeat(501) }, {}, {}], ['of a running interview', {}, { status: 'running' }, {}],
        ['of a goal that changed', { goalRevision: 'old' }, {}, {}], ['of a goal that says nothing', { goalSpec: 'x' }, {}, {}], ['of another chat', {}, {}, { ralph: 'none' }],
        ['of what it did not reserve', { execution: { repoId: PLAIN, remote: true }, requestId: 'x' }, {}, {}],
    ])('approves no start %s', async (_name, over, chat, metadata) => {
        await refused(async name => {
            const made = await interview(name);
            await store.updateProcess(made.chat, { ...chat, metadata: { ...(await store.getProcess(made.chat))!.metadata!, ...metadata } } as never);
            return reserve(made, over);
        });
    }, 60_000);

    const chatted = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'What for? ##  Goal\nShip it\n' }];
    const promote = (over: Loose = {}, chat: Loose = {}, metadata: Loose = {}, turns: Loose[] = chatted) => async (name: string): Promise<Asked> => {
        await addChat(`queue_${name}`, chat, metadata, turns);
        return { chat: `queue_${name}`, names: [name], ralph: { promote: { chatId: `queue_${name}`, ...over } } };
    };

    it('turns an Ask chat into an interview', async () => {
        const done = await ask(promote({ extraGuidance: ' Keep it **small** é😀 ' }));
        expect(done.status).toBe(200);
        expect(done.left).toContain('Ship it');
        expect(done.left).toContain('"displayOnly": true');
        expect((await again(done.asked)).body.message).toBe('Process already has a Ralph context');
        await ask(promote({ repoId: REPO }, { workingDirectory: undefined }, { folderPath: folder() }, [{ role: 'assistant', content: 'No goal' }]));
        const bare = await ask(async name => {
            await addChat(name, {}, {}, chatted);
            return { chat: name, names: [name], ralph: { promote: { chatId: `queue_${name}` } } };
        });
        expect(bare.status).toBe(200);
    }, 60_000);

    it.each<[string, Loose, Loose, Loose, Loose[]?]>([
        ['that runs', {}, { status: 'running' }, {}], ['that may write', {}, {}, { mode: 'autopilot' }], ['that is no chat', {}, {}, { type: 'x' }],
        ['without a reply', {}, {}, {}, [{ role: 'user', content: 'Hi' }]], ['with too much guidance', { extraGuidance: 'x'.repeat(2001) }, {}, {}],
    ])('leaves a chat %s as it is', async (_name, over, chat, metadata, turns) => {
        await refused(promote(over, chat, metadata, turns));
    }, 60_000);

    it('starts no interviews while they are off, and no worktrees', async () => {
        const off = await startRustFront('127.0.0.1', {
        }, false, undefined, settings(false));
        try {
            for (const request of [
                { capabilities: {} }, { launch: { goalSpec: GOAL, repoId: REPO, entryPoint: 'grill' } }, { launch: { goalSpec: GOAL, repoId: REPO, requestId: randomUUID() } },
                { launch: { goalSpec: GOAL, repoId: REPO, worktree: { enabled: true } } },
            ]) {
                const { status, body } = await start(request, off);
                log.push(loggedAnswer(alike(JSON.stringify(request)), status, alike(JSON.stringify(body))));
            }
            const auto = await start({ launch: { goalSpec: GOAL, repoId: REPO, ai: { autoProviderRouting: true } } }, off);
            expect(auto.body.message).toBe('Failed to enqueue the first iteration: Auto provider routing requires features.autoAgentProviderRouting: true.');
        } finally {
            await off.close();
        }
    }, 120_000);
});
