// A fake `codex app-server --listen stdio://` for CodexClient tests (Rust and coc-native TS).
// Speaks the JSON-RPC subset CoC uses, shaped like codex-cli 0.170.0.
// A prompt containing "wait" holds its turn open until it is steered or
// interrupted; "write slowly" streams part of a message and holds it too.
// "wait_agent" holds it in a running `collaboration/wait_agent` call (after a
// sub-agent of its own starts, with "subagent"), which a steer ends; with
// "give up", the turn ends at once with the call still open; "stubbornly",
// a steer is taken and the wait goes on. "earlier helper" leaves a running
// sub-agent thread, as one an earlier turn spawned, that no item of the turn
// shows; "for the earlier helper", the wait names it. "done helper" starts a
// sub-agent that finishes at once, and the wait names it.
// `thread/loaded/list` and `thread/read` tell the sub-agent threads.
// FAKE_CODEX_LOG, when set, gets one line per spawn and request.
// FAKE_RPC picks the one-shot RPC behaviour: rate limits ('exit', 'hang',
// 'error', else a result) and compaction ('unsupported', 'compact-error',
// 'item', 'exit', else `thread/compacted`); resume of thread `missing` fails.
// FAKE_RESUME_FRAMES / FAKE_COMPACT_FRAMES (JSON arrays of {method, params})
// replace the notifications sent after a resume / compaction ack.
// FAKE_LOG_PARAMS adds each request's params to its log line.
// A prompt containing "approve" asks the client to approve a command ("patch":
// a file change, "mcp": an MCP tool call) and finishes with its answer.
// With FAKE_CODEX_LAST_LINE set, only a prompt's last line picks the script:
// what the user wrote, below what CoC adds.
// FAKE_TURN_START_MS is how long `turn/start` waits for its answer, and
// FAKE_INTERRUPT_MS how long `turn/interrupt` does.
// Started with `--listen ws://...` it listens there instead (listen.mjs) and, as
// Codex does, tells the clients of an answered request (`serverRequest/resolved`),
// of new and closed threads and of threads that begin to work, and gives a client that
// resumes a thread its newest turn and open question.
// FAKE_ACCOUNT_FILE holds the email of who is signed in. A sign-in with a code
// waits for the file with `.approved` behind its name, which holds the email of
// who approves it, or `denied`. FAKE_ACCOUNT_ERROR is what `account/read` fails with.
// The loops CoC runs get loop-replies.cjs's answers.
import readline from 'node:readline';
import fs from 'node:fs';
import loops from '../loop-replies.cjs';
import { listen } from './listen.mjs';

if (process.argv.slice(2).join(' ') === 'debug models') {
    console.log(JSON.stringify({ models: [{ slug: 'my-model', display_name: 'My model', visibility: 'list' }] }));
    process.exit(0);
}

const log = (line) => { if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, line + '\n'); };
log('spawn');
const shared = process.argv.some(arg => arg.startsWith('ws://'));
const write = shared ? listen(process.argv.at(-1), handle) : (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const send = (msg) => write({ jsonrpc: '2.0', ...msg });
const newest = new Map(); // threadId -> its newest turn, as a client that resumes it gets it
function notify(method, params) {
    const turn = newest.get(params?.threadId);
    if (method === 'turn/started') newest.set(params.threadId, { ...params.turn, items: [] });
    if (method === 'item/started') turn?.items.push({ ...params.item, completedAtMs: null });
    if (method === 'item/agentMessage/delta' && turn) turn.items.at(-1).text += params.delta;
    if (method === 'item/completed' && turn) {
        turn.items = [...turn.items.filter(item => item.id !== params.item.id), { ...params.item, completedAtMs: 1 }];
    }
    if (method === 'turn/completed' && turn) Object.assign(turn, params.turn);
    send({ method, params });
}
let threadSeq = 0;
let turnSeq = 0;
let itemSeq = 0;
const asked = new Map(); // server request id -> { threadId, turnId }
const active = new Map(); // threadId -> turnId (held turns)
const loaded = new Set();
const waits = new Map(); // threadId -> the running wait_agent item
const stubborn = new Set(); // threadIds whose wait a steer does not end
const children = new Map(); // sub-agent threadId -> { parent: threadId, running }
const textOf = (input) => input.filter(p => p.type === 'text').map(p => p.text).join(' ');

/** An agentMessage streamed as deltas; `text` may be longer than the deltas. */
function streamMessage(threadId, turnId, deltas, text) {
    const id = `msg-${++itemSeq}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id, text: '' } });
    for (const delta of deltas) notify('item/agentMessage/delta', { threadId, turnId, itemId: id, delta });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id, text } });
}

function finish(threadId, turnId, text) {
    const id = `msg-${++itemSeq}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id, text: '' } });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id, text } });
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: {
        last: { totalTokens: 15, inputTokens: 10, cachedInputTokens: 2, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 1 },
        total: { totalTokens: 15, inputTokens: 10, cachedInputTokens: 2, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 1 },
        modelContextWindow: null } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    active.delete(threadId);
}

function frames(json) {
    for (const { method, params } of JSON.parse(json)) notify(method, params);
}

function usage(threadId, total) {
    notify('thread/tokenUsage/updated', { threadId, turnId: 'c', tokenUsage: { last: { totalTokens: total }, total: { totalTokens: total * 10 } } });
}

/** Ask the client; the turn finishes when it answers. */
function ask(threadId, turnId, text) {
    const id = `srv-${asked.size + 1}`;
    const request = ({ method, params }) => {
        asked.set(id, { threadId, turnId, request: { id, method, params } });
        send({ id, method, params });
    };
    const base = { threadId, turnId, itemId: `exec-${id}` };
    if (text.includes('patch')) return request({ method: 'item/fileChange/requestApproval', params: { ...base, reason: null } });
    if (text.includes('mcp')) return request({ method: 'mcpServer/elicitation/request', params: { ...base, serverName: 'echo', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call' } } });
    if (text.includes('stdin')) return request({ method: 'item/commandExecution/requestApproval', params: { ...base, kind: 'writeStdin', command: 'cat' } });
    if (text.includes('nocmd')) return request({ method: 'item/commandExecution/requestApproval', params: { ...base, command: null } });
    request({ method: 'item/commandExecution/requestApproval', params: { ...base, command: "/bin/bash -lc 'dd if=/dev/zero of=/dev/null count=1'", cwd: '/tmp' } });
}

/** The user's message as Codex tells it. */
function told(threadId, turnId, { input, clientUserMessageId }) {
    const item = { type: 'userMessage', id: `u-${++itemSeq}`, clientId: clientUserMessageId ?? null, content: input };
    for (const method of ['item/started', 'item/completed']) notify(method, { threadId, turnId, item });
}

if (!shared) readline.createInterface({ input: process.stdin }).on('line', line => handle(JSON.parse(line)));

async function handle(msg) {
    if (!msg.method && asked.has(msg.id)) {
        if (!asked.get(msg.id)) return; // Another client answered.
        const { threadId, turnId } = asked.get(msg.id);
        asked.set(msg.id, null);
        if (shared) notify('serverRequest/resolved', { threadId, requestId: msg.id });
        const answer = msg.error ? `decision:${msg.error.message}` : msg.result.decision ? `decision:${msg.result.decision}` : `action:${msg.result.action}`;
        log(`answer ${answer}`);
        return finish(threadId, turnId, answer);
    }
    if (msg.method) log(`${msg.method}${msg.params?.config ? ' config' : ''}${process.env.FAKE_LOG_PARAMS ? ` ${JSON.stringify(msg.params ?? null)}` : ''}`);
    switch (msg.method) {
        case 'initialize':
            return send({ id: msg.id, result: { userAgent: 'fake' } });
        case 'thread/start': {
            // Each process counts from 1: the one that names a chat must not have the chat's id.
            const id = `${msg.params?.ephemeral ? 'side' : 'thread'}-${++threadSeq}`;
            loaded.add(id);
            send({ id: msg.id, result: { thread: { id } } });
            if (shared) notify('thread/started', { thread: { id, ephemeral: msg.params?.ephemeral === true, forkedFromId: null, parentThreadId: null } });
            return;
        }
        case 'thread/resume': {
            const { threadId } = msg.params;
            if (threadId === 'missing') return send({ id: msg.id, error: { code: -32600, message: 'thread not found' } });
            loaded.add(threadId);
            const turn = msg.params.initialTurnsPage && newest.get(threadId);
            send({ id: msg.id, result: { thread: { id: threadId }, initialTurnsPage: { data: turn ? [turn] : [] } } });
            for (const open of asked.values()) if (shared && open?.threadId === threadId) write({ jsonrpc: '2.0', ...open.request }, msg.id);
            if (process.env.FAKE_RESUME_FRAMES) frames(process.env.FAKE_RESUME_FRAMES);
            else if (process.env.FAKE_RPC !== undefined) usage(threadId, 5000);
            return;
        }
        case 'thread/settings/update':
            return send({ id: msg.id, result: {} });
        case 'thread/unsubscribe': {
            const { threadId } = msg.params;
            send({ id: msg.id, result: { status: 'unsubscribed' } });
            if (!msg.last) return;
            loaded.delete(threadId);
            notify('thread/closed', { threadId });
            return;
        }
        case 'account/login/start': {
            const loginId = 'login-1', approved = `${process.env.FAKE_ACCOUNT_FILE}.approved`;
            send({ id: msg.id, result: { type: 'chatgptDeviceCode', loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345' } });
            const poll = setInterval(() => {
                if (!fs.existsSync(approved)) return;
                clearInterval(poll);
                const email = fs.readFileSync(approved, 'utf8');
                fs.rmSync(approved);
                const success = email !== 'denied';
                if (success) fs.writeFileSync(process.env.FAKE_ACCOUNT_FILE, email);
                notify('account/login/completed', { loginId: 'another', success: true, error: null });
                notify('account/login/completed', { loginId, success, error: success ? null : 'device auth failed with status 400 Bad Request' });
            }, 20);
            return;
        }
        case 'account/logout':
            fs.rmSync(process.env.FAKE_ACCOUNT_FILE, { force: true });
            return send({ id: msg.id, result: {} });
        case 'account/read':
            if (process.env.FAKE_ACCOUNT_ERROR) return send({ id: msg.id, error: { code: -32000, message: process.env.FAKE_ACCOUNT_ERROR } });
            if (process.env.FAKE_ACCOUNT_FILE) {
                const file = process.env.FAKE_ACCOUNT_FILE;
                const account = fs.existsSync(file) ? { type: 'chatgpt', email: fs.readFileSync(file, 'utf8'), planType: 'plus' } : null;
                return send({ id: msg.id, result: { account, requiresOpenaiAuth: true } });
            }
            return send({ id: msg.id, result: JSON.parse(process.env.FAKE_ACCOUNT ?? '{"account":{"type":"chatgpt","email":"codex@example.com","planType":"plus"},"requiresOpenaiAuth":true}') });
        case 'account/rateLimits/read': {
            const mode = process.env.FAKE_RPC;
            if (mode === 'exit') { process.stderr.write('not signed in'); process.exit(2); }
            if (mode === 'hang') return;
            if (mode === 'error') return send({ id: msg.id, error: { code: -32000, message: 'rate limits unavailable' } });
            const result = process.env.FAKE_RATE_LIMITS ? JSON.parse(process.env.FAKE_RATE_LIMITS) : { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300 } } };
            return send({ id: msg.id, result });
        }
        case 'thread/compact/start': {
            const mode = process.env.FAKE_RPC;
            const { threadId } = msg.params;
            if (mode === 'unsupported') return send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
            if (mode === 'compact-error') return send({ id: msg.id, error: { code: -32000, message: 'compaction failed' } });
            if (mode === 'exit') { process.stderr.write('crashed while compacting'); process.exit(4); }
            send({ id: msg.id, result: {} });
            if (process.env.FAKE_COMPACT_FRAMES) return frames(process.env.FAKE_COMPACT_FRAMES);
            usage('other-thread', 1);
            usage(threadId, 3000);
            usage(threadId, 1200);
            if (mode === 'item') notify('item/completed', { threadId, turnId: 'c', item: { type: 'contextCompaction', id: 'cc' } });
            else notify('thread/compacted', { threadId, turnId: 'c' });
            return;
        }
        case 'turn/start': {
            const { threadId, input } = msg.params;
            if (process.env.FAKE_TURN_START_MS) await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_TURN_START_MS)));
            if (!loaded.has(threadId)) return send({ id: msg.id, error: { code: -32600, message: 'thread not loaded' } });
            const turnId = `turn-${++turnSeq}`;
            send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress' } } });
            if (shared) notify('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } });
            notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
            const text = loops.loopReply(textOf(input))
                ?? (process.env.FAKE_CODEX_LAST_LINE ? loops.withoutGoal(textOf(input).split('\n').at(-1)) : textOf(input));
            told(threadId, turnId, msg.params);
            if (text.includes('fail')) {
                notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message: 'model refused' } } });
                return;
            }
            if (text.includes('hit the limit')) {
                notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message: "You've hit your usage limit." } } });
                return;
            }
            if (text.includes('crash now')) { process.stderr.write('oops'); process.exit(3); }
            if (text.includes('write slowly')) {
                // Text still being written when the turn is stopped; with "files",
                // a finished sentence and then a file change.
                const id = `msg-${++itemSeq}`;
                notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id, text: '' } });
                for (const delta of ['Once upon a time, ', 'a fox found a lantern'])
                    notify('item/agentMessage/delta', { threadId, turnId, itemId: id, delta });
                if (text.includes('files')) {
                    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id, text: 'Once upon a time, a fox found a lantern' } });
                    const change = { type: 'fileChange', id: `f-${++itemSeq}`, status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: '+a' }] };
                    notify('item/started', { threadId, turnId, item: { ...change, status: 'inProgress' } });
                    notify('item/completed', { threadId, turnId, item: change });
                }
                active.set(threadId, turnId);
                return;
            }
            if (text.includes('files')) {
                const item = { type: 'fileChange', id: `f-${++itemSeq}`, status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: '+a' }] };
                notify('item/started', { threadId, turnId, item: { ...item, status: 'inProgress' } });
                notify('item/completed', { threadId, turnId, item });
                notify('turn/plan/updated', { threadId, turnId, explanation: null, plan: [{ step: 'write a.txt', status: 'completed' }, { step: 'test', status: 'pending' }] });
            }
            if (text.includes('stream')) {
                streamMessage(threadId, turnId, ['Hel', 'lo'], 'Hello');
                // The completed text carries a tail the deltas missed.
                streamMessage(threadId, turnId, ['World'], 'World!');
                return finish(threadId, turnId, 'done');
            }
            if (text.includes('approve')) return ask(threadId, turnId, text);
            if (text.includes('wait_agent')) {
                if (text.includes('earlier helper')) children.set('agent-0', { parent: threadId, running: true });
                if (text.includes('done helper')) {
                    children.set('agent-2', { parent: threadId, running: false });
                    for (const kind of ['started', 'completed']) {
                        notify('item/completed', { threadId, turnId, item: { type: 'subAgentActivity', id: `s-${++itemSeq}`, kind, agentThreadId: 'agent-2', agentPath: '/root/done' } });
                    }
                }
                if (text.includes('subagent')) {
                    children.set('agent-1', { parent: threadId, running: true });
                    notify('item/completed', { threadId, turnId, item: { type: 'subAgentActivity', id: `s-${++itemSeq}`, kind: 'started', agentThreadId: 'agent-1', agentPath: '/root/helper' } });
                }
                const named = text.includes('done helper') ? ['agent-2'] : text.includes('for the earlier helper') ? ['agent-0'] : [];
                const wait = { type: 'collabAgentToolCall', id: `w-${++itemSeq}`, tool: 'wait', status: 'inProgress', senderThreadId: threadId, receiverThreadIds: named, agentsStates: {} };
                notify('item/started', { threadId, turnId, item: wait });
                if (text.includes('give up')) return finish(threadId, turnId, 'gave up');
                waits.set(threadId, wait);
                if (text.includes('stubbornly')) stubborn.add(threadId);
                active.set(threadId, turnId);
                return;
            }
            if (text.includes('wait')) { active.set(threadId, turnId); return; }
            return finish(threadId, turnId, `echo: ${text}`);
        }
        case 'turn/steer': {
            const { threadId, expectedTurnId, input } = msg.params;
            const turnId = active.get(threadId);
            if (!turnId || turnId !== expectedTurnId) {
                return send({ id: msg.id, error: { code: -32600, message: `expected active turn id \`${expectedTurnId}\` but found \`${turnId}\`` } });
            }
            send({ id: msg.id, result: { turnId } });
            if (stubborn.has(threadId)) return;
            const wait = waits.get(threadId);
            if (wait) {
                waits.delete(threadId);
                notify('item/completed', { threadId, turnId, item: { ...wait, status: 'completed' } });
            }
            told(threadId, turnId, msg.params);
            return finish(threadId, turnId, `steered: ${textOf(input)}`);
        }
        case 'turn/interrupt': {
            const { threadId, turnId } = msg.params;
            if (process.env.FAKE_INTERRUPT_MS) await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_INTERRUPT_MS)));
            send({ id: msg.id, result: {} });
            active.delete(threadId);
            waits.delete(threadId);
            stubborn.delete(threadId);
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted', error: null } });
            return;
        }
        case 'thread/loaded/list':
            return send({ id: msg.id, result: { data: [...loaded, ...children.keys()], nextCursor: null } });
        case 'thread/read': {
            const { threadId } = msg.params;
            const child = children.get(threadId);
            if (!child && !loaded.has(threadId)) return send({ id: msg.id, error: { code: -32600, message: 'thread not loaded' } });
            const parentThreadId = child?.parent ?? null;
            const status = (child ? child.running : active.has(threadId)) ? { type: 'active', activeFlags: [] } : { type: 'idle' };
            return send({ id: msg.id, result: { thread: { id: threadId, parentThreadId, status, turns: [] } } });
        }
        default:
            if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'unknown' } });
    }
}
