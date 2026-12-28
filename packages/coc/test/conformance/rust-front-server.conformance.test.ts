/**
 * The usage aggregates of `ServerService` (`ListTokenUsage`, `ListTurnPerformance`) in both encodings,
 * but for `generated_at`, the time of the call. Maps must keep their order. Runs with
 * COC_CONFORMANCE_TARGET=rust-front.
 */
import * as http from 'http';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromBinary, fromJsonString, toBinary, toJsonString } from '@bufbuild/protobuf';
import { ServerService } from '@plusplusoneplusplus/coc-api';
import { TurnPerformanceStore, type TurnPerformanceEvent } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore, type AIProcess } from '../helpers/chat-store';
import { loggedAnswer } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front' : rustFrontUnavailable();

type Method = 'listTokenUsage' | 'listTurnPerformance';
interface Answer { status: number; type?: string; body: Buffer }

function post(baseUrl: string, method: Method, request: object, proto = false): Promise<Answer> {
    const { input, name } = ServerService.method[method];
    const text = JSON.stringify(request);
    const body = proto ? Buffer.from(toBinary(input, fromJsonString(input, text))) : Buffer.from(text);
    const url = new URL(`/rpc/${ServerService.typeName}/${name}`, baseUrl);
    return new Promise((resolve, reject) => {
        const req = http.request(url, {
            method: 'POST', headers: { 'content-type': `application/${proto ? 'proto' : 'json'}`, 'content-length': body.length },
        }, res => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
                resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'], body: Buffer.concat(chunks) });
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}

const T0 = Date.UTC(2026, 0, 2, 23, 30, 0, 0);
const at = (hours: number) => new Date(T0 + hours * 3600_000);
type Loose = Record<string, unknown>;

const usage = (input: number, over: Loose = {}) => ({
    inputTokens: input, outputTokens: 33.5, cacheReadTokens: 900, cacheWriteTokens: 2, totalTokens: input + 33.5, turnCount: 2, ...over,
});
/** Chats: models in an order a JavaScript object reorders, priced and unpriced, days in several zones. */
const CHATS: Array<{ id: string; startTime: Date; metadata: Loose; usage?: unknown }> = [
    { id: 'zeta', startTime: at(0), metadata: { model: 'zeta-model' }, usage: usage(100.4, { duration: 1500.5, cost: 0.25 }) },
    { id: 'ten', startTime: at(0.5), metadata: { model: '10' }, usage: usage(1) },
    { id: 'two', startTime: at(1), metadata: { model: '2' }, usage: usage(2.5, { actualUsdCost: 0.5, displayedUsdCostSource: 'native' }) },
    { id: 'sonnet', startTime: at(2), metadata: { model: 'claude-sonnet-4.6', provider: 'claude' }, usage: usage(12000, { estimatedUsdCost: 0.01, costBreakdown: { inputUsd: 0.01, cachedInputUsd: 0, cacheWriteUsd: 0, outputUsd: 0.002 }, pricingSource: 'x', pricingUnavailable: true }) },
    { id: 'gpt', startTime: at(-30), metadata: { model: 'gpt-5' }, usage: usage(5000) },
    { id: 'provider', startTime: at(-30), metadata: { provider: 'codex' }, usage: usage(7) },
    { id: 'unknown', startTime: at(-60), metadata: {}, usage: usage(9) },
    { id: 'none', startTime: at(0), metadata: { model: 'none' } },
    { id: 'recent', startTime: new Date(Date.now() - 3600_000), metadata: { model: 'zeta-model' }, usage: usage(11) },
    { id: 'week', startTime: new Date(Date.now() - 5 * 86400_000), metadata: { model: 'gpt-5' }, usage: usage(13, { turnCount: 1 }) },
];

const event = (id: string, over: Partial<TurnPerformanceEvent> = {}): TurnPerformanceEvent => ({
    id, processId: 'zeta', turnIndex: 0, workspaceId: 'ws', provider: 'claude', model: 'm', effortTier: null, mode: 'ask', kind: 'chat',
    enqueuedAt: null, startedAt: at(0).toISOString(), firstOutputAt: at(0.01).toISOString(), endedAt: at(0.02).toISOString(),
    ttftMs: 120, queueWaitMs: null, generationMs: 1000, wallMs: 4000, inputTokens: 10, outputTokens: 40, totalTokens: 50,
    tpsGeneration: 12.5, tpsWall: 10, status: 'completed', ...over,
});
const EVENTS: TurnPerformanceEvent[] = [
    event('e1'),
    event('e2', { turnIndex: 1, ttftMs: null, firstOutputAt: null, outputTokens: null, tpsGeneration: null, tpsWall: null }),
    event('e3', { processId: 'ten', provider: null, status: 'errored' }),
    event('e4', { processId: 'ten', provider: 'codex', model: '10', outputTokens: 2.5, ttftMs: 333.3, kind: null, workspaceId: null }),
    event('e5', { processId: 'ten', turnIndex: 2, model: '2', ttftMs: 1, tpsGeneration: 99.125, startedAt: new Date(Date.now() - 3600_000).toISOString() }),
    event('e6', { processId: 'two', status: 'cancelled' }),
    event('e7', { processId: 'two', turnIndex: 10, model: 'é 😀', ttftMs: 77.7777, startedAt: at(30).toISOString() }),
];

describe.skipIf(why !== undefined)(`Rust front server usage${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;

    beforeAll(async () => {
        front = await startRustFront();
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        for (const chat of CHATS) {
            await store.addProcess({
                id: chat.id, type: 'chat', promptPreview: chat.id, fullPrompt: chat.id, status: 'completed', startTime: chat.startTime,
                metadata: { type: 'chat', workspaceId: 'ws', ...chat.metadata }, ...(chat.usage ? { cumulativeTokenUsage: chat.usage } : {}),
            } as unknown as AIProcess);
        }
        const turns = new TurnPerformanceStore(store.getDatabase());
        for (const e of EVENTS) {expect(turns.record(e)).toBe(true);}
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
    });

    const log: string[] = [];
    /** Asks in both encodings, which must say the same but for the time of the call. The log names the days that depend on today. */
    async function ask(method: Method, request: object): Promise<Answer> {
        const { output } = ServerService.method[method];
        const [answer, inProto] = await Promise.all([post(front.url, method, request), post(front.url, method, request, true)]);
        const name = `${method} ${JSON.stringify(request)}`;
        const steady = (text: string) => ({ ...JSON.parse(text) as Loose, generatedAt: '' });
        const text = answer.body.toString();
        expect([inProto.status, answer.type], name).toEqual([answer.status, 'application/json']);
        expect(steady(inProto.status === 200 ? toJsonString(output, fromBinary(output, inProto.body)) : inProto.body.toString()), name).toEqual(steady(text));
        log.push(loggedAnswer(name, answer.status, text.replace(/"generatedAt":"[^"]*"/, '').replace(/"(?!2025-12|2026-01-0)\d{4}-\d\d-\d\d"/g, '"RECENT"')));
        return answer;
    }

    it('adds up the token usage', async () => {
        for (const request of [
            {}, { days: 1 }, { days: 7 }, { days: 30 }, { days: -1 }, { days: 2147483647 },
            { timeZone: 'America/Los_Angeles' }, { timeZone: 'Asia/Kolkata', days: 7 }, { timeZone: 'Pacific/Chatham' },
            { timeZone: 'Nope/Zone' }, { timeZone: 'utc' }, { timeZone: 'A'.repeat(64) }, { timeZone: 'A'.repeat(65) },
        ]) {await ask('listTokenUsage', request);}
        const answer = JSON.parse((await ask('listTokenUsage', {})).body.toString()) as { days: Array<{ byModel: Loose }> };
        // Integer-like keys come first.
        expect(Object.keys(answer.days.find(day => '10' in day.byModel)!.byModel).slice(0, 2)).toEqual(['2', '10']);
    }, 60_000);

    it('groups the turn performance', async () => {
        for (const request of [
            {}, { groupBy: ['model'] }, { groupBy: ['workspace'] }, { groupBy: ['kind'] }, { groupBy: ['turnIndex'] }, { groupBy: ['day'] },
            { groupBy: ['turnIndex,model', 'model'] }, { groupBy: [' provider , day ', ''] }, { groupBy: ['day', 'kind', 'workspace', 'provider', 'model', 'turnIndex'] },
            { firstTurnOnly: true }, { chatId: 'ten' }, { chatId: 'ten', firstTurnOnly: true, groupBy: ['model'] }, { chatId: 'nobody' },
            { days: 1 }, { days: 1, groupBy: ['model'] }, { days: -2 },
        ]) {await ask('listTurnPerformance', request);}
        // Checked before any read.
        for (const groupBy of [['colour'], ['model, nope'], [',', 'Model']]) {
            const answer = await ask('listTurnPerformance', { groupBy });
            expect(answer.status).toBe(400);
        }
    }, 60_000);

    it('fails on a damaged chat, naming what failed', async () => {
        store.getDatabase().exec("UPDATE processes SET start_time = 'not a time' WHERE id = 'gpt'");
        for (const proto of [true, false]) {
            const answer = await post(front.url, 'listTokenUsage', {}, proto);
            expect([answer.status, answer.type]).toEqual([500, 'application/json']);
            expect(JSON.parse(answer.body.toString())).toMatchObject({ code: 'internal', message: expect.stringMatching(/^reading the token usage failed: /) });
        }
        expect(log).toMatchSnapshot();
    });
});
