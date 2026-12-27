/**
 * A chat's activity on EventService.Watch: the snapshot, a running turn's
 * events, its end, and the same again after a reconnect. What it holds is kept
 * in the snapshots, and is the same over every transport.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fromBinary, fromJson, toJson, type JsonValue } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GLOBAL_WORKSPACE_ID } from '@plusplusoneplusplus/coc-native';
import { ChatService, ProjectService, SettingScopeKind, SettingService, WatchResponseSchema, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { createBotControlMetadata } from '../helpers/stores/bot-control-metadata';
import { CHATS, addChat, at, ended, iso, reply, type Loose } from './front-chats';
import { expectLogged, loggedUpdates } from './answer-log';
import { open as watch, until, type Stream, type Transport } from './front-streams';
import { ScriptedAgent, type ScriptedTurn } from './scripted-agent';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const WS = 'ws-watched';
const TRANSPORTS: Transport[] = ['json', 'proto', 'gzip', 'socket'];
const HEARTBEAT = /"heartbeat":true|^0 5801$/;

interface Sent { activity?: { kind: string; data: Loose } }

describe.skipIf(why)('a chat watched in the Rust front', () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let agent: ScriptedAgent;
    let dir: string;

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-watched-')));
        agent = await ScriptedAgent.start();
        front = await startWithoutNode(dir, WS, {}, '', agent.env);
        await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: WS, rootPath: path.join(dir, 'repo'), name: 'watched' });
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        for (const [id, chat] of Object.entries(CHATS)) {await addChat(store, id, GLOBAL_WORKSPACE_ID, chat);}
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        agent?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    const events = (stream: Stream) => stream.sent.filter(message => !HEARTBEAT.test(message));
    const request = (chat: JsonValue) => ({ subscriptions: [{ id: 'c', chat: { activity: true, ...chat as object } }] });
    const running = (id: string, over = {}) => addChat(store, id, GLOBAL_WORKSPACE_ID, { status: 'running', ...over });
    async function open(transport: Transport, chat: JsonValue): Promise<Stream> {
        const stream = await watch(front.url, transport, request(chat));
        await until('it to follow the turn', () => messages(stream, transport).some(message => message.activity?.kind === 'heartbeat'));
        return stream;
    }
    /** The messages of a stream, read from its transport's encoding; what ends one is left out. */
    const messages = (stream: Stream, transport: Transport) => stream.sent.filter(message => /^([01] |m)/.test(message)).map(message => {
        const text = message.replace(/^(\d |m)/, '');
        return (transport === 'proto' ? toJson(WatchResponseSchema, fromBinary(WatchResponseSchema, Buffer.from(text, 'hex'))) : JSON.parse(text)) as Sent;
    });
    const activities = (stream: Stream, transport: Transport) => messages(stream, transport).flatMap(({ activity }) => activity ?? []);
    /** A chat whose turn has begun, and that turn. */
    async function turnOf(text: string): Promise<[string, ScriptedTurn]> {
        const { chat } = await createCocClient(ChatService, createCocTransport({ baseUrl: front.url })).createChat({ repoId: WS, text, title: 'Watched' });
        return [chat!.id, await agent.turn(text)];
    }

    it('sends every stored chat that has ended, and for one that is not there', async () => {
        const done = Object.entries(CHATS).filter(([, chat]) => !['running', 'queued'].includes(String(chat.status ?? 'completed'))).map(([id]) => id);
        expect(done.length).toBeGreaterThan(10);
        const log = new Map<string, string[]>();
        await Promise.all([...done, 'nowhere'].flatMap(chatId => [{ chatId }, { chatId, workspaceId: GLOBAL_WORKSPACE_ID }, { chatId, workspaceId: 'other' }]).map(async chat => {
            const stream = await watch(front.url, 'json', request(chat));
            await stream.ended;
            log.set(`${chat.chatId} ${'workspaceId' in chat ? chat.workspaceId : ''}`, loggedUpdates(events(stream)));
        }));
        expectLogged(Object.fromEntries([...log].sort(([a], [b]) => a < b ? -1 : 1)));
    }, 60_000);

    it('sends stored chats that have not ended', async () => {
        const log: Record<string, string[]> = {};
        for (const [chatId, chat] of Object.entries(CHATS)) {
            if (!['running', 'queued'].includes(String(chat.status))) {continue;}
            const stream = await open('json', { chatId });
            log[chatId] = loggedUpdates(events(stream));
            stream.close();
        }
        expectLogged(log);
    }, 60_000);

    /** What a chat's activity starts with. */
    async function snapshots(chatId: string): Promise<Loose[]> {
        const runs = (await store.getProcess(chatId))?.status === 'running';
        const stream = runs ? await open('json', { chatId }) : await watch(front.url, 'json', request({ chatId }));
        if (!runs) {await stream.ended;}
        stream.close();
        return activities(stream, 'json').filter(({ kind }) => kind === 'conversation-snapshot').map(({ data }) => data);
    }

    it('starts with the last turns of a long chat and who answers the running one', async () => {
        const turns = Array.from({ length: 169 }, (_, i) => i % 2
            ? { role: 'user', content: `Ask ${i}`, timeline: [], provider: i < 100 ? 'claude' : 'codex' }
            : reply({ content: `Reply ${i}`, provider: i < 100 ? 'claude' : 'codex' }));
        const session = { provider: 'codex', sessionId: 's', segmentId: 'seg-2', firstTurnIndex: 101, boundAt: iso(101) };
        const tokens = { tokenLimit: 1000, currentTokens: 500, systemTokens: 10, toolDefinitionsTokens: 20, conversationTokens: 30 };
        const id = await running('long-running', { conversationTurns: turns, activeProviderSession: session, ...tokens });
        const [snapshot] = await snapshots(id);
        const shown = snapshot.turns as { turnIndex: number }[];
        expect(shown.at(-1)!.turnIndex).toBe(169);
        expect(shown.length).toBeLessThan(170);
        expect(snapshot).toMatchObject({
            totalTurns: 170, hasMore: true, oldestTurnIndex: shown[0].turnIndex,
            activeProviderSession: { provider: 'codex', segmentId: 'seg-2' },
            sessionTokenLimit: 1000, sessionCurrentTokens: 500, sessionSystemTokens: 10, sessionToolTokens: 20, sessionConversationTokens: 30,
        });
        // The last turn is a finished reply, so nothing runs yet; the next question's turn does.
        expect(snapshot).not.toHaveProperty('runningTurn');
        await store.appendConversationTurn(id, turnIndex => ({ role: 'user', content: 'More', timeline: [], timestamp: at(200), turnIndex }));
        expect((await snapshots(id))[0]).toMatchObject({ totalTurns: 171, runningTurn: { turnIndex: 171, provider: 'codex', segmentId: 'seg-2' } });
    }, 60_000);

    it('sends a tool result of megabytes whole', async () => {
        const result = 'x'.repeat(4 * 1024 * 1024);
        const toolCall = { id: 'big', name: 'bash', status: 'completed', startTime: at(2), endTime: at(3), args: {}, result };
        const id = await addChat(store, 'big-result', GLOBAL_WORKSPACE_ID, { ...ended, conversationTurns: [reply({ toolCalls: [toolCall], timeline: [] })] });
        const [snapshot] = await snapshots(id);
        const [, answer] = snapshot.turns as { toolCalls: { result: string }[] }[];
        expect(answer.toolCalls[0].result === result).toBe(true);
    }, 60_000);

    it('says which chat app controls a chat only while that is switched on, and nothing private', async () => {
        const bot = (source: 'teams' | 'whatsapp', over = {}) => ({ metadata: { botControl: { ...createBotControlMetadata(source), ...over } } });
        const label = (source: 'teams' | 'whatsapp') => ({ state: 'active', source, controllerLabel: createBotControlMetadata(source).controllerLabel });
        const wanted: [string, Loose, unknown][] = [
            ['by-teams', bot('teams'), label('teams')], ['by-whatsapp', bot('whatsapp'), label('whatsapp')],
            ['with-link', bot('teams', { externalThreadUrl: 'https://teams.microsoft.com/l/message/a/b?token=private-value' }), label('teams')],
            ['forged', bot('teams', { controllerLabel: 'private-value' }), null], ['odd', { metadata: { botControl: 'private-value' } }, null], ['nobody', {}, null],
        ];
        for (const [id, chat] of wanted) {await addChat(store, id, GLOBAL_WORKSPACE_ID, { ...ended, ...chat });}
        await store.forkProcess('by-teams', 'forked');
        const settings = createCocClient(SettingService, createCocTransport({ baseUrl: front.url }));
        const set = (on: boolean) => settings.updateSettings({ scope: { kind: SettingScopeKind.SERVER }, values: { 'features.botManagedConversations': fromJson(ValueSchema, on) } });
        await set(true);
        for (const [id, , control] of [...wanted, ['forked', {}, null] as const]) {
            const sent = await snapshots(id);
            expect(sent, id).toMatchObject([{ botControl: control }]);
            expect(JSON.stringify(sent), id).not.toMatch(/controllerKey|externalThreadUrl|private-value/);
        }
        await running('warm-bot', bot('teams'));
        const warm = await watch(front.url, 'json', request({ chatId: 'warm-bot', warmOnly: true }));
        await until('the warm state', () => warm.sent.some(m => m.includes('"warm_status"')));
        expect(warm.sent.join()).not.toMatch(/botControl|conversation-snapshot/);
        warm.close();
        await set(false);
        for (const [id] of wanted) {expect((await snapshots(id))[0], id).not.toHaveProperty('botControl');}
    }, 90_000);

    it('tells only the warm state of a chat, when that is all that is watched', async () => {
        const [chatId, turn] = await turnOf('keep warm');
        const all = await open('json', { chatId, warmOnly: true });
        const other = await open('json', { chatId, warmOnly: true, warmProvider: 'codex' });
        turn.say('not sent');
        turn.end();
        await until('it to be warm', () => activities(all, 'json').some(({ data }) => data.status === 'warm'));
        expectLogged([all, other].map(stream => loggedUpdates(events(stream).map(event => event.replaceAll(chatId, 'CHAT')))));
        [all, other].forEach(s => s.close());
    }, 60_000);

    it('sends a turn over every transport, also after a reconnect', async () => {
        const [chatId, turn] = await turnOf('stream it');
        turn.say('First é');
        // The chat then starts with it, for every stream.
        await vi.waitFor(async () => expect(JSON.stringify(await snapshots(chatId))).toContain('First é'), { timeout: 20_000 });
        const kept: unknown[] = [];
        for (const round of ['first', 'reconnected']) {
            const streams = await Promise.all(TRANSPORTS.map(transport => open(transport, { chatId })));
            const seen = (at: number) => activities(streams[at], TRANSPORTS[at]).filter(({ kind }) => kind !== 'heartbeat' && kind !== 'warm_status');
            const all = (what: string, there: (kinds: string[]) => boolean) => until(`${round}: ${what}`, () => streams.every((_, at) => there(seen(at).map(({ kind }) => kind))));
            turn.tool({ type: 'tool-start', toolCallId: `t-${round}`, toolName: 'bash', parameters: { command: 'ls', 1: 'one' } });
            turn.tool({ type: 'tool-complete', toolCallId: `t-${round}`, result: 'a\nb' });
            turn.tool({ type: 'tool-start', toolCallId: `f-${round}`, toolName: 'bash', parameters: { command: 'false' } });
            turn.tool({ type: 'tool-failed', toolCallId: `f-${round}`, error: 'exit 1' });
            turn.say(` ${round} 😀`);
            await all('the turn', kinds => kinds.includes('tool-failed') && kinds.at(-1) === 'chunk');
            if (round === 'reconnected') {
                turn.end();
                await all('its end', kinds => kinds.includes('done'));
            }
            const [ours, ...others] = streams.map((_, at) => seen(at));
            for (const other of others) {expect(other).toEqual(ours);}
            kept.push(loggedUpdates(ours.map(activity => JSON.stringify(activity).replaceAll(chatId, 'CHAT').replace(/seg-\w+-\w+/g, 'SEGMENT').replace(/"duration":"\d+m?s"/, '"duration":"TIME"').replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, 'ID'))));
            streams.forEach(s => s.close());
        }
        expectLogged(kept);
        expect(JSON.stringify((await snapshots(chatId))[0].turns)).toContain('First é first 😀 reconnected 😀');
    }, 60_000);

    it('neither repeats nor loses text for a client that comes while the reply streams', async () => {
        const [chatId, turn] = await turnOf('talk a lot');
        const words = Array.from({ length: 400 }, (_, i) => `w${i} `);
        const talk = (async () => {
            for (let i = 0; i < words.length; i += 4) {
                words.slice(i, i + 4).forEach(word => turn.say(word));
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            turn.end();
        })();
        const readers: Promise<string>[] = [];
        for (let i = 0; i < 25; i++) {
            readers.push((async () => {
                const stream = await watch(front.url, 'json', request({ chatId }));
                await stream.ended;
                const sent = activities(stream, 'json').filter(({ kind }) => kind !== 'heartbeat' && kind !== 'warm_status');
                expect(sent.at(-1)?.kind).toBe('done');
                const turns = sent[0].data.turns as { role: string; content: string }[];
                const stored = turns.at(-1)!.role === 'assistant' ? turns.at(-1)!.content : '';
                return stored + sent.filter(a => a.kind === 'chunk').map(a => a.data.content).join('');
            })());
            await new Promise(resolve => setTimeout(resolve, 15));
        }
        await talk;
        for (const text of await Promise.all(readers)) {expect(text).toBe(words.join(''));}
    }, 60_000);
});
