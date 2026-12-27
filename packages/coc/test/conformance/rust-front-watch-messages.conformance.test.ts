/**
 * A chat's row and messages on EventService.Watch (what the phone apps
 * follow): the chat, the messages after a known one, a growing reply, a
 * rewind, a chat that waits in its queue first, and the same again after a
 * reconnect.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromBinary, toJson, type JsonValue } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GLOBAL_WORKSPACE_ID } from '@plusplusoneplusplus/coc-native';
import { AutomationActionKind, AutomationService, ChatMode, ChatService, ChatView, ProjectService, WatchResponseSchema, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { CHATS, addChat } from './front-chats';
import { sameAnswer } from './front-parity';
import { expectLogged, loggedUpdates } from './answer-log';
import { open as watch, until, type Stream, type Transport } from './front-streams';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const WS = 'ws-messages';
const TRANSPORTS: Transport[] = ['json', 'proto', 'gzip', 'socket'];
const HEARTBEAT = /"heartbeat":true|^0 5801$/;
/** Past one read of the chat, which is once a second. */
const nextRead = () => new Promise(resolve => setTimeout(resolve, 1_600));

interface Sent { chat?: object; message?: { id: string; parts?: { id: string }[] }; part?: { messageId: string; part: { id: string } }; removedMessageId?: string; ended?: object }

describe.skipIf(why)('a chat\'s messages watched in the Rust front', () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let dir: string;
    let agent: ScriptedAgent;
    const chats = () => createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-messages-')));
        agent = await ScriptedAgent.start();
        front = await startWithoutNode(dir, WS, {}, '', agent.env);
        await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: WS, rootPath: path.join(dir, 'repo'), name: 'messages' });
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        for (const [id, chat] of Object.entries(CHATS)) {await addChat(store, id, GLOBAL_WORKSPACE_ID, chat);}
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        agent?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    /** A chat whose turn has begun, and that turn. */
    async function turnOf(text: string): Promise<[string, ScriptedTurn]> {
        const { chat } = await chats().createChat({ repoId: WS, text, title: 'Messages' });
        return [chat!.id, await agent.turn(text)];
    }
    const events = (stream: Stream) => stream.sent.filter(message => !HEARTBEAT.test(message));
    async function open(transport: Transport, chat: JsonValue): Promise<Stream> {
        const stream = await watch(front.url, transport, { subscriptions: [{ id: 'm', chat }] });
        await until('it to send the chat', () => events(stream).length > 0);
        return stream;
    }
    /** The messages of a stream, read from its transport's encoding. */
    const read = (stream: Stream) => events(stream).filter(message => /^([01] |m)/.test(message)).map(message => {
        const text = message.replace(/^(\d |m)/, '');
        return (text.startsWith('{') ? JSON.parse(text) : toJson(WatchResponseSchema, fromBinary(WatchResponseSchema, Buffer.from(text, 'hex')))) as Sent;
    });

    /** What a client shows after all of a stream's events. */
    function shown(stream: Stream) {
        let chat: object | undefined;
        const messages = new Map<string, NonNullable<Sent['message']>>();
        for (const sent of read(stream)) {
            chat = sent.chat ?? chat;
            if (sent.message) {messages.set(sent.message.id, sent.message);}
            if (sent.removedMessageId) {messages.delete(sent.removedMessageId);}
            if (sent.part) {
                const { messageId, part } = sent.part;
                const parts = messages.get(messageId)?.parts ?? [];
                messages.set(messageId, { ...messages.get(messageId)!, parts: [...parts.filter(p => p.id !== part.id), part] });
            }
        }
        return { chat, messages: [...messages.values()] };
    }

    it('sends every stored chat, and one that is not there', async () => {
        const log = new Map<string, string[]>();
        await Promise.all([...Object.keys(CHATS), 'nowhere'].map(async chatId => {
            const stream = await open('json', { chatId, afterMessageId: 'none', toolOutputMaxBytes: 5, keepToolNames: ['Bash'], omitAttachmentData: true });
            await nextRead();
            log.set(chatId, loggedUpdates(events(stream)));
            stream.close();
        }));
        const later = await open('json', { chatId: 'plan', afterMessageId: 't0' });
        await nextRead();
        log.set('plan after t0', loggedUpdates(events(later)));
        later.close();
        expectLogged(Object.fromEntries([...log].sort(([a], [b]) => a < b ? -1 : 1)));
    }, 60_000);

    it('sends a reply as it grows over every transport, also after a reconnect', async () => {
        const [chatId, turn] = await turnOf('grow');
        turn.say('First');
        for (const round of ['first', 'reconnected']) {
            const streams = await Promise.all(TRANSPORTS.map(transport => open(transport, { chatId, afterMessageId: 't0' })));
            const change = async (what: string, there: string, change: () => void) => {
                change();
                await until(`${round}: ${what}`, () => streams.every(s => JSON.stringify(read(s)).includes(there)));
                await nextRead();
                const [ours, ...others] = streams.map(shown);
                for (const other of others) {expect(other, `${round}: ${what}`).toEqual(ours);}
                return ours.messages;
            };
            await change('more text', round === 'first' ? 'First first' : `After first ${round}`, () => turn.say(` ${round}`));
            await change('a tool call', `call-${round}`, () => {
                turn.tool({ type: 'tool-start', toolCallId: `call-${round}`, toolName: 'bash', parameters: { command: 'ls', 1: 'one' } });
                turn.tool({ type: 'tool-complete', toolCallId: `call-${round}`, result: 'a\nb' });
            });
            const messages = await change('text after it', `After ${round}`, () => turn.say(`After ${round}`));
            expect(messages.filter(({ id }) => id === 't1')).toHaveLength(1);
            streams.forEach(s => s.close());
        }
        turn.end();
    }, 90_000);

    it('ends the reply, takes rewound messages away and ends with the chat', async () => {
        const [id, turn] = await turnOf('end');
        turn.say('So');
        const stream = await open('json', { chatId: id, afterMessageId: 'none' });
        for (let i = 0; i < 40; i++) {
            await new Promise(resolve => setTimeout(resolve, 20));
            turn.say(` w${i}`);
        }
        // Both read the reply while it streams.
        const chat = await chats().getChat({ id, view: ChatView.LIGHT });
        expect(chat.chat?.id).toBe(id);
        const renamed = await chats().updateChat({ chat: { id, title: 'Written' }, updateMask: { paths: ['title'] } });
        expect(renamed.chat?.title).toBe('Written');
        await sameAnswer(front.url, 'getChat', { id });
        turn.end();
        await until('the end of the reply', () => JSON.stringify(shown(stream).chat).includes('CHAT_STATE_IDLE'));
        await nextRead();
        expect(JSON.stringify(shown(stream).messages.at(-1))).toMatch(/So w0 .*w39/);
        expect(shown(stream).chat).toMatchObject({ title: 'Written', state: 'CHAT_STATE_IDLE' });
        await chats().sendMessage({ chatId: id, text: 'again' });
        const next = await agent.turn('again');
        next.say('Once more');
        next.end();
        await until('the next reply', () => shown(stream).messages.length === 4 && JSON.stringify(shown(stream).chat).includes('CHAT_STATE_IDLE'));
        await chats().deleteMessage({ chatId: id, messageId: 't2' });
        await until('the rewind', () => events(stream).some(message => message.includes('"removedMessageId":"t2"')));
        await nextRead();
        expect(shown(stream).messages.map(({ id }) => id)).toEqual(['t0', 't1']);
        await chats().deleteChat({ id });
        await until('the end', () => events(stream).some(message => message.includes('"ended"')));
        stream.close();
    }, 60_000);

    it('shows a chat that waits in its queue, then follows it', async () => {
        const repoId = 'ws-waiting';
        await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: repoId, rootPath: dir, name: 'waiting' });
        const pause = (paused: boolean) => chats().updateQueue({ repoId, controls: { paused }, updateMask: { paths: ['paused'] } });
        await pause(true);
        const automations = createCocClient(AutomationService, createCocTransport({ baseUrl: front.url }));
        const { automation } = await automations.createAutomation({ repoId, automation: { name: 'later', action: { kind: AutomationActionKind.SCRIPT, prompt: `"${process.execPath}" -e "console.log(1)"` } } });
        void automations.runAutomation({ id: automation!.id }).catch(() => undefined);
        let task: string | undefined;
        for (const end = Date.now() + 15_000; !task && Date.now() < end;) {
            const item = (await chats().getQueue({ repoId })).queue?.queued[0]?.kind;
            task = item?.case === 'task' ? item.value.id : undefined;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        const stream = await open('json', { chatId: `queue_${task}` });
        expect(events(stream)[0]).toContain('"queue"');
        await pause(false);
        await until('the chat to end', () => /CHAT_STATE_(IDLE|DONE)/.test(events(stream).at(-1)!));
        stream.close();
    }, 60_000);

    it('watches a chat with a queued follow-up while its queue is paused', async () => {
        const repoId = 'ws-watch-waiting';
        const rootPath = path.join(dir, repoId);
        fs.mkdirSync(rootPath);
        await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: repoId, rootPath, name: repoId });
        await chats().updateQueue({ repoId, controls: { paused: true }, updateMask: { paths: ['paused'] } });
        const { id } = (await chats().createChat({ repoId, text: 'First waiting message', mode: ChatMode.ASK })).chat!;
        const sent = await chats().sendMessage({ chatId: id, text: 'Second waiting message' });
        expect(sent.delivery?.delivery).toBe('queued');
        const stream = await open('json', { chatId: id, afterMessageId: 'none' });
        await until('the first message', () => events(stream).some(event => event.includes('First waiting message')));
        await nextRead();
        expect(shown(stream).messages).toHaveLength(1);
        expect(JSON.stringify(shown(stream).chat)).toContain('Second waiting message');
        stream.close();

        const activity = await watch(front.url, 'json', { subscriptions: [{ id: 'm', chat: { chatId: id, activity: true } }] });
        await until('the activity snapshot', () => events(activity).some(event => event.includes('conversation-snapshot')));
        expect(events(activity).join()).toContain('First waiting message');
        activity.close();
    }, 60_000);
});
