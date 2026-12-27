/**
 * A message of a project on another server reaches the project's chat here,
 *XX
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ChatService, ProjectService, RemoteServerKind, ServerService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore, type AIProcess } from '@plusplusoneplusplus/forge';
import { DelegatedJobStore } from '../helpers/stores/delegated-job-store';
import { mutateRepoGroup } from '@plusplusoneplusplus/coc-native';
import { ScriptedAgent } from './scripted-agent';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const HOME = '11111111-1111-4111-8111-111111111111';
const ARM = '22222222-2222-4222-8222-222222222222';
const at = (front: RustFront) => createCocTransport({ baseUrl: front.url });
const identity = (dataDir: string, serverIdentity: string) =>
    fs.writeFileSync(path.join(dataDir, 'server-identity.json'), JSON.stringify({ version: 1, serverIdentity }));

describe.skipIf(why !== undefined)(`Rust front project messages${why ? ` [skipped: ${why}]` : ''}`, () => {
    const cleanups: (() => Promise<void> | void)[] = [];
    afterAll(async () => {
        for (const cleanup of cleanups.reverse()) {await cleanup();}
    }, 60_000);

    const folder = (name: string, serverIdentity: string) => {
        const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `coc-conformance-${name}-`)));
        cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
        const data = name === 'home' ? path.join(dataDir, 'data') : dataDir;
        fs.mkdirSync(data, { recursive: true });
        identity(data, serverIdentity);
        return dataDir;
    };

    /**
     * Send one message to a project chat like `chat`, and say what the chat and
     * the sender have in the end. `kills`: by which query each run of the
     * server is cut off, once it finds a row.
     */
    async function send(chat: Partial<AIProcess>, kills: readonly string[] = []) {
        const dataDir = folder('arm', ARM);
        fs.writeFileSync(path.join(dataDir, 'config.yaml'), 'skills:\n  autoUpdate: false\n  defaultSkills: []\n');
        const serve = () => startRustFront('127.0.0.1', {}, false, dataDir);
        let front: RustFront = await serve();
        cleanups.push(() => front.close());
        const { id: projectId } = (await createCocClient(ProjectService, at(front)).createProject({ name: 'Arm' })).project!;
        const store = new SqliteProcessStore({ dbPath: path.join(dataDir, 'processes.db') });
        cleanups.push(() => store.close());
        await store.addProcess({
            id: 'main', type: 'chat', status: 'completed', promptPreview: 'main', fullPrompt: 'main', startTime: new Date(), sdkSessionId: 'old',
            conversationTurns: [{ role: 'user', turnIndex: 0, timestamp: new Date(), content: 'first', timeline: [] }],
            ...chat, metadata: { type: 'chat', workspaceId: projectId, provider: 'claude', ...chat.metadata },
        } as unknown as AIProcess);
        await mutateRepoGroup(dataDir, projectId, file => ({ ...file, orchestratorProcessId: 'main' }));

        const homeDir = folder('home', HOME);
        const agent = await ScriptedAgent.start();
        const home = await startWithoutNode(homeDir, 'home', {}, '', agent.env);
        cleanups.push(() => home.close());
        // Before that server, which gives its running turn 10 seconds to stop.
        cleanups.push(() => agent.close());
        const [projects, servers, chats] = [createCocClient(ProjectService, at(home)), createCocClient(ServerService, at(home)), createCocClient(ChatService, at(home))];
        const homeId = (await projects.createProject({ name: 'Home' })).project!.id;
        const homeStore = new SqliteProcessStore({ dbPath: path.join(home.dataDir, 'processes.db') });
        cleanups.push(() => homeStore.close());
        const jobs = new DelegatedJobStore(homeStore.getDatabase(), home.dataDir);
        const armId = (await servers.createRemoteServer({ kind: RemoteServerKind.URL, label: 'Arm', address: front.url })).server!.id;
        const connect = () => servers.updateRemoteServer({ server: { id: armId, address: front.url }, updateMask: { paths: ['address'] } });
        await chats.createChat({ projectId: homeId, text: 'ask the other project', title: 'Asks' });
        const turn = await agent.turn('ask the other project');
        const steps = kills.map(sql => store.getDatabase().prepare(sql));
        // The other server is first reached a moment after it was added.
        const jobId = await vi.waitFor(async () => {
            const answer = JSON.parse((await turn.call('send_message', { project: 'Arm', content: 'Is it green?' })).text) as { resultDelivery?: { jobId: string; status: string } };
            expect(answer.resultDelivery).toMatchObject({ status: 'tracked' });
            return answer.resultDelivery!.jobId;
        }, { timeout: 60_000, interval: 200 });
        for (const step of steps) {
            await vi.waitFor(() => expect(step.get()).toBeDefined(), { timeout: 60_000, interval: 1 });
            await front.kill();
            front = await serve();
            await connect();
        }
        const result = await vi.waitFor(() => {
            const { terminal } = jobs.list(homeId)[0];
            expect(terminal).toBeDefined();
            return terminal!.result;
        }, { timeout: 90_000, interval: 100 });
        const after = (await store.getProcess('main'))!;
        const told = (after.conversationTurns ?? []).filter(turn => turn.relayRequestId === `peer:${HOME}:${jobId}`);
        return {
            result: { outcome: result.outcome, summary: result.summary, reason: result.reason },
            told: told.map(({ role, content }) => ({ role, content })),
            waiting: after.pendingMessages?.length ?? 0,
        };
    }

    const ONCE = [{ role: 'user', content: expect.stringContaining('Is it green?') }];

    it.each([
        { state: 'is idle', chat: {}, refused: undefined },
        { state: 'was stopped', chat: { status: 'cancelled' as const }, refused: undefined },
        { state: 'runs Ralph', chat: { metadata: { type: 'chat', mode: 'ralph' } }, refused: 'Remote follow-up target is unavailable or changed' },
    ])('gives a chat that $state the message, and the sender its reply or why it was refused', async ({ chat, refused }) => {
        const got = await send(chat);
        expect(got).toMatchObject({ told: refused ? [] : ONCE, waiting: 0, result: { outcome: 'failed' } });
        if (refused) {expect(got.result.reason).toBe(refused);}
    }, 180_000);

    // The steps of a message: it waits in its chat, has a task, and the task starts.
    it.each([
        { cutOff: 'once it waits', kill: "SELECT 1 FROM documents WHERE collection = 'chat-message-receipts'" },
        { cutOff: 'once it has its task', kill: "SELECT 1 FROM queue_tasks WHERE id LIKE 'pending-main%'" },
        { cutOff: 'once its turn starts', kill: "SELECT 1 FROM queue_tasks WHERE id LIKE 'pending-main%' AND started_at IS NOT NULL" },
    ])('gives the chat the message once when the servers are killed $cutOff', async ({ kill }) => {
        expect(await send({}, [kill])).toMatchObject({ told: ONCE, waiting: 0 });
    }, 180_000);
});
