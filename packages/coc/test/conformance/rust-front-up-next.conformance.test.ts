/**
 * Tasks for a chat that works: they wait on its list and run one at a time, each
 * once, whatever is restarted. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@connectrpc/connect';
import { ChatMode, ChatService, ChatState, DeliveryMode, ProjectService, Role, UpNextHold, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const ASK = 'You ended your turn without closing your current task.';
const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });

describe.skipIf(why !== undefined)(`Rust front up next${why ? ` [skipped: ${why}]` : ''}`, () => {
    let agent: ScriptedAgent;
    let front: RustFront;
    let root: string;
    let chats: Client<typeof ChatService>;
    let project: string;
    let projectChat: string;
    let id: string;
    let first: ScriptedTurn;

    const serve = async () => {
        front = await startWithoutNode(root, 'repo', {}, '', agent.env);
        chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));
    };
    const chat = async () => (await chats.getChat({ id })).chat!;
    const send = (text: string, delivery = DeliveryMode.UP_NEXT) => chats.sendMessage({ chatId: id, text, delivery });
    const waiting = async () => (await chat()).upNext!.tasks.map(({ text }) => text);
    const taskId = async (text: string) => (await chat()).upNext!.tasks.find(task => task.text === text)!.id;
    const idle = async (hold?: UpNextHold) => until(async () => {
        const { state, upNext } = await chat();
        expect(state).not.toBe(ChatState.WORKING);
        expect(upNext!.hold).toBe(hold ?? UpNextHold.UNSPECIFIED);
    });
    /** Ends a turn as an agent does that closes its task. */
    const finish = async (turn: ScriptedTurn, says: string, outcome = 'done') => {
        expect((await turn.call('finish_task', { outcome })).text).toContain(`"outcome":"${outcome}"`);
        turn.say(says);
        turn.end();
    };
    /** What was said in the chat, without the texts that CoC adds. */
    const said = async () => {
        const { messages } = await chats.listMessages({ chatId: id });
        return messages.map(({ role, parts }) => `${role === Role.USER ? 'user' : 'agent'}: ${parts.map(({ kind }) => kind.case === 'text' ? kind.value : '').join('')}`);
    };

    beforeEach(async () => {
        root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-up-next-')));
        agent = await ScriptedAgent.start();
        await serve();
        const projects = createCocClient(ProjectService, createCocTransport({ baseUrl: front.url }));
        project = (await projects.createProject({ name: 'Tasks' })).project!.id;
        const create = async (text: string) => (await chats.createChat({ projectId: project, text, mode: ChatMode.AUTOPILOT })).chat!.id;
        // The first chat of a project coordinates its threads.
        projectChat = await create('the plan');
        (await agent.turn('the plan')).end();
        id = await create('the long work');
        first = await agent.turn('the long work');
    }, 60_000);
    afterEach(async () => {
        agent.close();
        await front.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }, 60_000);

    it('runs five tasks once each and in order, through a restart', async () => {
        const tasks = ['task one', 'task two', 'task three', 'task four', 'task five'];
        for (const task of tasks) {
            const { chat, message } = await send(task);
            expect(message!.id).toBe(chat!.upNext!.tasks.at(-1)!.id);
        }
        expect(await waiting()).toEqual(tasks);
        const { chats: rows } = await chats.listChats({ projectId: project });
        expect(rows.find(row => row.id === id)!.upNext!.tasks.map(({ text }) => text)).toEqual(tasks);
        await finish(first, 'long done');
        await finish(await agent.turn('task one'), 'one done');
        await agent.turn('task two');
        expect(await waiting()).toEqual(tasks.slice(2));

        await front.kill();
        await serve();
        // The one that was cut off goes on before the next.
        const again = await agent.turn('before repeating work.');
        expect(await waiting()).toEqual(tasks.slice(2));
        await finish(again, 'two done');
        await finish(await agent.turn('task three'), 'three done');
        await finish(await agent.turn('task four'), 'four done');
        await finish(await agent.turn('task five'), 'five done');
        await idle();
        expect(await waiting()).toEqual([]);
        expect((await said()).filter(line => !line.includes('Continue where'))).toEqual([
            'user: the long work', 'agent: long done',
            'user: task one', 'agent: one done',
            'user: task two', 'agent: two done',
            'user: task three', 'agent: three done',
            'user: task four', 'agent: four done',
            'user: task five', 'agent: five done',
        ]);
    }, 120_000);

    it('asks once about a task that was not closed, and then waits for the user', async () => {
        await send('task one');
        first.say('half done');
        first.end();
        const asked = await agent.turn('say in your reply what you need.');
        expect(asked.prompt).toContain(ASK);
        asked.say('still not');
        asked.end();
        await idle(UpNextHold.UNFINISHED);
        const { state } = await chat();
        expect(state).toBe(ChatState.NEEDS_YOU);

        // It goes on when the user says so.
        await chats.updateUpNext({ chatId: id, change: { case: 'resume', value: true } });
        await finish(await agent.turn('task one'), 'one done');
        await idle();
    }, 60_000);

    it('waits while the current task is blocked, until the answer let the agent close it', async () => {
        await send('task one');
        await finish(first, 'which colour?', 'blocked');
        await idle(UpNextHold.BLOCKED);
        await send('blue', DeliveryMode.STEER);
        await finish(await agent.turn('blue'), 'done in blue');
        await finish(await agent.turn('task one'), 'one done');
        await idle();
    }, 60_000);

    it('waits after a stop and after a turn that failed', async () => {
        await send('task one');
        await chats.stopChat({ id, keepQueued: true });
        await idle(UpNextHold.STOPPED);
        await chats.updateUpNext({ chatId: id, change: { case: 'resume', value: true } });
        const one = await agent.turn('task one');
        await send('task two');
        one.end('no more tokens');
        await idle(UpNextHold.FAILED);
        expect(await waiting()).toEqual(['task two']);
        await send('continue', DeliveryMode.STEER);
        await finish(await agent.turn('continue'), 'one done');
        await finish(await agent.turn('task two'), 'two done');
        await idle();
    }, 60_000);

    it('lets the user change the list, and starts a task at once in an idle chat', async () => {
        for (const task of ['one', 'two', 'three', 'four']) {await send(`task ${task}`);}
        const change = async (text: string, as: (task: string) => Parameters<typeof chats.updateUpNext>[0]['change']) =>
            chats.updateUpNext({ chatId: id, change: as(await taskId(text)) });
        await change('task two', value => ({ case: 'remove', value }));
        await change('task three', value => ({ case: 'edit', value: { id: value, text: 'task 3' } }));
        const before = await taskId('task one');
        await change('task four', value => ({ case: 'move', value: { id: value, before } }));
        expect(await waiting()).toEqual(['task four', 'task one', 'task 3']);
        await expect(chats.updateUpNext({ chatId: id, change: { case: 'remove', value: 'gone' } })).rejects.toThrow('does not wait any more');
        // It joins the running turn.
        await change('task one', value => ({ case: 'steer', value }));
        expect(await waiting()).toEqual(['task four', 'task 3']);
        await finish(first, 'long done');
        await finish(await agent.turn('task four'), 'four done');
        await finish(await agent.turn('task 3'), 'three done');
        await idle();
        await expect(chats.sendMessage({ chatId: projectChat, text: 'a task', delivery: DeliveryMode.UP_NEXT })).rejects.toThrow('A project chat has no list of tasks.');
        expect((await send('task now')).chat!.upNext!.tasks).toEqual([]);
        await finish(await agent.turn('task now'), 'now done');
        await idle();
    }, 60_000);
});
