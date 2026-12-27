/**
 * Tasks that run a shell script (`run-script`), such as scheduled ones: the chat and task it leaves. It is
 * stopped with its chat, and not run again after a kill cut it off. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NativeDatabase, NativeProcessStore } from '@plusplusoneplusplus/coc-native';
import { expectLogged } from './answer-log';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();
const REPO = 'ws-own-scripts';
const until = <T>(check: () => T | Promise<T>, timeout = 30_000) => vi.waitFor(check, { timeout, interval: 100 });

describe.skipIf(why !== undefined)(`Scripts without Node${why ? ` [skipped: ${why}]` : ''}`, () => {
    let dir: string;
    let root: string;
    let front: RustFront;

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-own-scripts-')));
        root = path.join(dir, 'repo');
        fs.mkdirSync(root);
        fs.writeFileSync(path.join(root, 'task.js'), [
            'const [, , out, err, code, ms] = process.argv;',
            "require('fs').appendFileSync('runs.txt', 'x');",
            'if (out) console.log(out);',
            'if (err) console.error(err);',
            'setTimeout(() => process.exit(Number(code)), Number(ms));',
        ].join('\n'));
        front = await startWithoutNode(dir, REPO);
        await call('CreateRepo', { id: REPO, rootPath: root, name: 'scripts' });
    }, 90_000);

    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    async function call(method: string, request: object): Promise<any> {
        const service = method === 'CreateRepo' ? 'ProjectService' : method.includes('Automation') ? 'AutomationService' : 'ChatService';
        const answer = await fetch(`${front.url}/rpc/coc.v1.${service}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
        const text = await answer.text();
        if (!answer.ok) {throw new Error(`${method} ${answer.status}: ${text}`);}
        return JSON.parse(text);
    }

    afterAll(async () => {
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    const script = (out: string, err: string, code: number, ms = 0) => `node task.js "${out}" "${err}" ${code} ${ms}`;
    const start = async (run: string, config: object = {}, payload: object = {}, more: object = {}): Promise<string> => (await call('CreateChat', { task: {
        type: 'run-script', repoId: REPO, payload: { kind: 'run-script', script: run, workingDirectory: root, ...payload }, config, ...more,
    } })).chat.id;

    /** The chat and its task as stored, without what differs between two runs. */
    async function ended(id: string) {
        const db = new NativeDatabase(path.join(front.dataDir, 'processes.db'));
        try {
            return await until(async () => {
                const task = db.prepare('SELECT * FROM queue_tasks WHERE id = ?').get(id.replace(/^queue_/, '')) as Record<string, unknown>;
                expect(['completed', 'failed', 'cancelled']).toContain(task.status);
                const chat = JSON.parse(JSON.stringify(await new NativeProcessStore(db).getDomainProcess(id)));
                expect(['completed', 'failed', 'cancelled']).toContain(chat.status);
                expect(chat.title || chat.error).toBeTruthy();
                const output = chat.rawStdoutFilePath && path.relative(front.dataDir, chat.rawStdoutFilePath).split(path.sep).join('/');
                const kept = chat.rawStdoutFilePath && fs.readFileSync(chat.rawStdoutFilePath, 'utf8');
                const { status, error, result } = task;
                const whole = { chat: { ...chat, rawStdoutFilePath: output }, kept, task: { status, error, result: result && JSON.parse(result as string) } };
                return JSON.parse(JSON.stringify(whole)
                    .replaceAll(JSON.stringify(root).slice(1, -1), 'ROOT').replaceAll(JSON.stringify(JSON.stringify(root).slice(1, -1)).slice(1, -1), 'ROOT')
                    .replaceAll(id, 'CHAT').replaceAll(id.replace(/^queue_/, ''), 'TASK')
                    .replace(/\d+ms/g, 'Nms').replace(/(durationMs\\?":)\d+/g, '$10').replace(/20\d\d-[\dT:.-]+Z/g, 'WHEN').replace(/(Run Script @ )[\d:]+/g, '$1WHEN'));
            });
        } finally {
            db.close();
        }
    }

    it.each([
        ['that works', script('hello', '', 0), {}, {}, 'completed'],
        ['with a name', script('', '', 0), {}, { displayName: 'Night check' }, 'completed'],
        ['that fails', script('hello', 'details', 3), {}, {}, 'failed'],
        ['that takes too long', script('hello', '', 0, 30_000), { timeoutMs: 1500 }, {}, 'failed'],
    ])('leaves the chat and task of a script %s', async (_name, run, config, more, status) => {
        const seen = await ended(await start(run, config, {}, more));
        expect(seen).toMatchObject({ chat: { status }, task: { status } });
        expectLogged(seen);
    }, 60_000);

    it('says why a script did not start', async () => {
        const seen = await ended(await start('exit 0', {}, { workingDirectory: path.join(root, 'gone') }));
        expect(seen).toMatchObject({ chat: { status: 'failed' }, task: { status: 'failed' } });
        expectLogged(seen);
    }, 60_000);

    it('ends a script with its chat', async () => {
        const beat = path.join(root, 'beat.txt');
        const id = await start(`node -e "setInterval(() => require('fs').appendFileSync('beat.txt', '.'), 100)"`);
        await until(() => expect(fs.existsSync(beat)).toBe(true));
        await call('StopChat', { id });
        const seen = await ended(id);
        const size = fs.statSync(beat).size;
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(fs.statSync(beat).size).toBe(size);
        expect(seen).toMatchObject({ chat: { status: 'cancelled' }, task: { status: 'cancelled' } });
        expectLogged(seen);
    }, 60_000);

    it('runs the script of a schedule', async () => {
        const { automation } = await call('CreateAutomation', { repoId: REPO, automation: {
            name: 'nightly', state: 'AUTOMATION_STATE_ACTIVE', onFailureStop: true,
            action: { kind: 'AUTOMATION_ACTION_KIND_SCRIPT', prompt: script('built', 'one test failed', 4) },
        } });
        const { run } = await call('RunAutomation', { id: automation.id });
        await until(async () => {
            const { automations } = await call('ListAutomations', { repoId: REPO });
            expect(automations.find(({ id }: { id: string }) => id === automation.id)).toMatchObject({
                state: 'AUTOMATION_STATE_STOPPED', lastRun: { id: run.id, status: 'AUTOMATION_RUN_STATUS_FAILED', error: 'Exit code 4' },
            });
        });
        expect((await ended(run.chatId)).kept).toContain('one test failed');
    }, 60_000);

    it('does not run a script again that a kill cut off, and runs the next one', async () => {
        const runs = path.join(root, 'runs.txt');
        fs.rmSync(runs, { force: true });
        const id = await start(script('whole', '', 0, 2000));
        await until(() => expect(fs.existsSync(runs)).toBe(true));
        await front.kill();
        front = await startWithoutNode(dir, REPO);
        expect(await ended(await start(script('next', '', 0)))).toMatchObject({ chat: { status: 'completed' } });
        expect(fs.readFileSync(runs, 'utf8')).toBe('xx');
        const { chat } = await call('GetChat', { id, view: 'CHAT_VIEW_FULL' });
        expect(chat.state).not.toBe('CHAT_STATE_WORKING');
        expect(chat.detail.error).toMatchInlineSnapshot(`"Interrupted by server restart"`);
    }, 120_000);
});
