/**
 * Export, import, a wipe and a restart: what coc-server answers, stores and
 * deletes. Every folder here is temporary. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NativeDatabase } from '@plusplusoneplusplus/coc-native';
import { expectLogged, loggedAnswer } from './answer-log';
import { overHttp, until } from './front-streams';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();
const NOW = '2026-05-04T03:02:01.000Z';

const ORIGIN = 'http://localhost:4000';

const chat = (id: string, more: object = {}) => ({
    id, type: 'clarification', promptPreview: `Ask ${id}`, fullPrompt: `Ask ${id} in full`, status: 'completed', startTime: NOW,
    endTime: '2026-05-04T05:02:01+02:00', metadata: { workspaceId: 'repo-a', model: 'm', type: 'clarification' }, result: 'Cut emoji: \ud83d', ...more,
});

function payload(more: object = {}) {
    return {
        version: 1, exportedAt: NOW, metadata: { processCount: 2, workspaceCount: 1, queueFileCount: 1 },
        processes: [
            chat('chat-1', {
                conversationTurns: [
                    { turnIndex: 0, role: 'user', content: 'Hi', timestamp: NOW, timeline: [] },
                    {
                        turnIndex: 1, role: 'assistant', content: 'Hello', timestamp: NOW, model: 'm',
                        toolCalls: [{ id: 't1', name: 'bash', args: { command: 'ls' }, status: 'completed', startTime: NOW, result: 'x' }],
                        timeline: [{ type: 'content', timestamp: NOW, content: 'Hello' }],
                    },
                ],
                pinnedAt: NOW, customTitle: 'Mine',
            }),
            chat('chat-2', { metadata: undefined, endTime: undefined, status: 'failed', error: 'no' }),
        ],
        workspaces: [{ id: 'repo-a', name: 'Repo A', rootPath: '/work/a', color: '#123456', remoteUrl: 'https://example.com/a.git' }],
        queueHistory: [
            { repoRootPath: '/work/a', repoId: 'repo-a', pending: [{ id: 'q1' }], history: [{ id: 'h1', 2: 'two', 1: 'one' }], isPaused: true },
            { repoRootPath: '/work/none', repoId: '' },
        ],
        preferences: { global: { theme: 'dark', unknownKey: { kept: [1, null] } } },
        imageBlobs: [{ taskId: 'q1', images: ['data:image/png;base64,AA=='] }],
        repoPreferences: [{ repoId: 'repo-a', repoRootPath: '/work/a', preferences: { defaultModel: 'm', unknown: 1, lastSkills: { ask: ['one'] } } }],
        scheduleHistory: [{
            repoId: 'repo-a', repoRootPath: '/work/a',
            schedules: [{ id: 'nightly', name: 'Nightly: "build"', cron: '0 1 * * *', params: { a: '1' }, status: 'active' }, { name: 'no id' }],
            scheduleRuns: [{ id: 'run-1', scheduleId: 'nightly', startedAt: NOW, status: 'completed', durationMs: 5 }],
        }],
        ...more,
    };
}

describe.skipIf(why !== undefined)(`Rust front export and import${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    beforeAll(async () => {
        front = await startRustFront();
    }, 120_000);
    afterAll(() => front?.close());

    const file = (...names: string[]) => path.join(front.dataDir, ...names);
    const write = (text: string, ...names: string[]) => {
        fs.mkdirSync(path.dirname(file(...names)), { recursive: true });
        fs.writeFileSync(file(...names), text);
    };
    const database = <T>(use: (db: NativeDatabase) => T): T => {
        const db = new NativeDatabase(file('processes.db'));
        try {return use(db);} finally {db.close();}
    };

    async function exported() {
        const res = await fetch(`${front.url}/api/admin/export`, { headers: { origin: ORIGIN } });
        const text = await res.text();
        const name = res.headers.get('content-disposition');
        expect(name).toMatch(/^attachment; filename="coc-export-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.json"$/);
        const headers = ['content-type', 'vary', 'access-control-allow-credentials', 'access-control-allow-methods', 'access-control-allow-headers'];
        return {
            status: res.status, headers: headers.map(header => res.headers.get(header)),
            origin: res.headers.get('access-control-allow-origin')?.toLowerCase(),
            text: text.replace(/"exportedAt":"[^"]*Z"/, '"exportedAt":""'),
        };
    }

    async function imported(body: unknown, query = '?mode=replace', type = 'application/json') {
        const res = await fetch(`${front.url}/api/admin/import${query}`, {
            method: 'POST', headers: { origin: ORIGIN, 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body),
        });
        return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
    }

    /** Every file of the data folder that an import or a wipe may touch. */
    function files(): Record<string, string> {
        const found: Record<string, string> = {};
        const names = ['repos', 'blobs', 'sandbox-local-files', 'preferences.json', 'teams-channel-bindings.json', 'config.yaml'];
        const add = (name: string) => {
            if (!fs.existsSync(file(name))) {return;}
            if (fs.statSync(file(name)).isDirectory()) {
                found[`${name}/`] = '';
                for (const entry of fs.readdirSync(file(name)).sort()) {add(path.join(name, entry));}
            } else {
                found[name] = fs.readFileSync(file(name), 'utf-8').replace(/"savedAt": "[^"]*"/, '"savedAt": ""');
            }
        };
        names.forEach(add);
        return found;
    }

    /** The columns of a row come in any order. */
    const sorted = (row: object) => Object.fromEntries(Object.entries(row).sort(([a], [b]) => a < b ? -1 : 1));
    const rows = () => database(db => Object.fromEntries(['queue_tasks', 'queue_repo_state', 'schedule_runs', 'documents', 'processes', 'conversation_turns', 'workspaces']
        // A turn's own id only counts up.
        .map(table => [table, db.prepare(`SELECT * FROM ${table}`).all().map(row => sorted(table === 'conversation_turns' ? { ...row, id: 0 } : row))])));

    /** What only this machine has, which a replace import deletes. */
    function litter() {
        for (const name of ['git-ops.json', 'delegated-jobs.json', 'remote-delegation-requests.json', 'remote-delegation-admissions.json', 'sentinel-mirror-outbox.json']) {
            write('{}', 'repos', 'repo-old', name);
        }
        for (const name of ['browser-screenshots/a.png', 'page-comments/a.json', 'sentinel-jobs/a/b.json', 'canvas-ext/generated/p-61/a.txt', 'canvas-ext/session-state/p-61/a.txt', 'schedules/old.yaml', 'schedules/notes.txt', 'notes/kept.md']) {
            write('id: old', 'repos', 'repo-old', ...name.split('/'));
        }
        write('{"defaultModel":"old"}', 'repos', 'repo-old', 'preferences.json');
        write('[]', 'blobs', 'old.images.json');
        write('kept', 'blobs', 'other.txt');
        write('secret', 'sandbox-local-files', 'a', 'b');
        write('{}', 'teams-channel-bindings.json');
        database(db => {
            db.prepare("INSERT OR REPLACE INTO documents (collection, workspace_id, id, json, updated_at) VALUES ('c', 'w', 'i', '{}', 1)").run();
            db.prepare("INSERT OR REPLACE INTO queue_repo_state (repo_id) VALUES ('repo-old')").run();
        });
    }

    /** The answer, files, rows and export after an import. */
    async function afterImport(body: unknown, query: string) {
        const answer = await imported(body, query);
        expect(answer).toMatchObject({ status: 200, type: 'application/json; charset=utf-8' });
        const seen = { files: files(), rows: rows(), export: (await exported()).text };
        expectLogged([['answer', answer.text], ...Object.entries(seen.files), ...Object.entries(seen.rows).map(([table, all]) => [table, JSON.stringify(all)])]
            .map(([name, text]) => loggedAnswer(name, answer.status, text, { [front.dataDir]: '<data>' })));
        return { ...seen, result: JSON.parse(answer.text) };
    }

    it('replaces everything', async () => {
        await imported(payload({ processes: [chat('old')], repoPreferences: [{ repoId: 'repo-old', preferences: { defaultModel: 'old' } }] }));
        litter();
        const { result, files: left, rows: stored } = await afterImport(payload({ canvases: [{ type: 'extension' }, { type: 'markdown' }, null] }), '?mode=replace');
        expect(result).toMatchObject({
            importedProcesses: 2, importedWorkspaces: 1, importedQueueFiles: 1, importedBlobFiles: 1, importedScheduleFiles: 1, importedRepoPreferenceFiles: 1,
            errors: [], droppedCanvasRecords: 1,
        });
        expect(Object.keys(left).filter(name => name.includes('old'))).toEqual(['repos/repo-old/', 'repos/repo-old/canvas-ext/', 'repos/repo-old/notes/', 'repos/repo-old/notes/kept.md'].map(name => name.replaceAll('/', path.sep).replace(/\\$/, '/')));
        expect(left).not.toHaveProperty('teams-channel-bindings.json');
        expect(stored.documents).toEqual([]);
    });

    it('exports what is stored', async () => {
        write('{ not json', 'repos', 'repo-b', 'schedules', 'odd.txt');
        write('id: b\nat: 2026-01-02\n', 'repos', 'repo-b', 'schedules', 'b.yaml');
        write('a: [1\n', 'repos', 'repo-b', 'schedules', 'broken.yaml');
        write('just text', 'repos', 'repo-b', 'schedules', 'text.yaml');
        const made = await exported();
        expectLogged([JSON.stringify([made.headers, made.origin]), loggedAnswer('export', made.status, made.text, { [front.dataDir]: '<data>' })]);
        const { metadata, processes, serverConfig, scheduleHistory } = JSON.parse(made.text);
        expect(metadata).toMatchObject({ processCount: 2, scheduleFileCount: 2, warnings: [expect.stringContaining('broken.yaml')] });
        expect(processes).toHaveLength(2);
        expect(serverConfig).toMatchObject({ terminal: { enabled: false } });
        expect(scheduleHistory).toHaveLength(2);
        expect(front.log()).toContain('first answer here: GET /api/admin/export');
        expect(front.log()).toContain('first answer here: POST /api/admin/import');
    });

    it('leaves out files that are not JSON, and says so', async () => {
        const broken = [['preferences.json'], ['repos', 'repo-c', 'preferences.json'], ['repos', 'repo-c', 'queues.json'], ['blobs', 'bad.images.json']];
        const kept = fs.readFileSync(file('preferences.json'), 'utf-8');
        for (const names of broken) {write('{ no', ...names);}
        const parsed = async () => {
            const { metadata, ...rest } = JSON.parse((await exported()).text);
            return { ...rest, metadata: { ...metadata, warnings: metadata.warnings.map((warning: string) => warning.replace(/(json): .*$/, '$1')) } };
        };
        expect((await parsed()).metadata.warnings.map((warning: string) => warning.replace(front.dataDir, '<data>').replaceAll(path.sep, '/')).sort()).toMatchInlineSnapshot(`
          [
            "Skipped global preferences file <data>/preferences.json",
            "Skipped image blob file <data>/blobs/bad.images.json",
            "Skipped queue file <data>/repos/repo-c/queues.json",
            "Skipped repo preferences file <data>/repos/repo-c/preferences.json",
            "Skipped schedule file <data>/repos/repo-b/schedules/broken.yaml: unexpected end of the stream within a flow collection (2:1)

           1 | a: [1
           2 | 
          -----^",
          ]
        `);
        write(kept, 'preferences.json');
        for (const names of broken.slice(1)) {fs.rmSync(file(...names));}
    });

    it('merges what is missing', async () => {
        await imported(payload());
        const { result, export: after } = await afterImport(payload({
            processes: [chat('chat-1', { promptPreview: 'changed' }), chat('chat-3'), chat('chat-3')],
            workspaces: [{ id: 'repo-a', name: 'Changed', rootPath: '/x' }, { id: 'repo-b', name: 'B', rootPath: '/b' }],
            queueHistory: [{ repoRootPath: '/work/a', repoId: 'repo-a', pending: [{ id: 'q1', changed: true }, { id: 'q2' }], history: [] }, { repoRootPath: '/x', repoId: 'repo-x' }],
            preferences: { global: { theme: 'light' } },
            imageBlobs: [{ taskId: 'q1', images: ['changed'] }, { taskId: 'q2', images: [] }],
            repoPreferences: [{ repoId: 'repo-a', preferences: { lastSkills: { plan: ['two'] } } }, { repoId: 'repo-b', preferences: {} }],
            scheduleHistory: [{ repoId: 'repo-a', schedules: [{ id: 'nightly', name: 'changed' }, { id: 'weekly', name: 'W' }], scheduleRuns: [] }],
        }), '?mode=merge');
        expect(result).toMatchObject({ importedProcesses: 1, importedWorkspaces: 1, importedScheduleFiles: 1, importedRepoPreferenceFiles: 2 });
        expect(result.errors).toEqual([expect.stringContaining('Failed to add process chat-3: [sqlite:'), expect.stringContaining('/x')]);
        expect(JSON.parse(after).preferences.global).toMatchObject({ theme: 'light', unknownKey: { kept: [1, null] } });
    });

    it('refuses what is no export, and deletes nothing', async () => {
        const before = { files: files(), rows: rows() };
        const refused: string[] = [];
        for (const [body, type] of [
            [payload(), 'text/plain'],
            ['{ no', undefined],
            ['', undefined],
            ['[]', undefined],
            [{ ...payload(), version: 2 }, undefined],
            [payload({ processes: [null] }), undefined],
            [payload({ scheduleHistory: [null] }), 'Application/JSON; charset=utf-8'],
        ] as const) {
            const { status, type: sent, text } = await imported(body, '', type);
            refused.push(`${status} ${sent} ${text}`);
        }
        expect(refused).toMatchInlineSnapshot(`
          [
            "415 application/json; charset=utf-8 {"error":"Import takes an application/json body","code":"UNSUPPORTED_MEDIA_TYPE"}",
            "400 application/json; charset=utf-8 {"error":"Invalid JSON body","code":"INVALID_JSON"}",
            "400 application/json; charset=utf-8 {"error":"Invalid payload: Missing required field: version","code":"BAD_REQUEST"}",
            "400 application/json; charset=utf-8 {"error":"Invalid payload: Missing required field: version","code":"BAD_REQUEST"}",
            "400 application/json; charset=utf-8 {"error":"Invalid payload: Unsupported schema version 2 (expected 1)","code":"BAD_REQUEST"}",
            "400 application/json; charset=utf-8 {"error":"Invalid payload: Field \\"processes\\" holds an empty entry","code":"BAD_REQUEST"}",
            "400 application/json; charset=utf-8 {"error":"Invalid payload: Field \\"scheduleHistory\\" holds an empty entry","code":"BAD_REQUEST"}",
          ]
        `);
        expect({ files: files(), rows: rows() }).toEqual(before);
    });

    /** Every file and link under `root`, with its text; the chat database by name only. */
    function tree(root: string, at = ''): Record<string, string> {
        return Object.assign({}, ...fs.readdirSync(path.join(root, at), { withFileTypes: true }).map(entry => {
            const name = path.join(at, entry.name);
            if (entry.isDirectory()) {return { [`${name}/`]: '', ...tree(root, name) };}
            if (entry.isSymbolicLink()) {return { [name]: 'a link' };}
            return { [name]: /^processes\.db(-wal|-shm)?$|\.log$/.test(entry.name) ? '' : fs.readFileSync(path.join(root, name), 'utf-8') };
        }));
    }

    async function call(method: string) {
        const res = await fetch(`${front.url}/rpc/coc.v1.ServerService/${method}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        return { status: res.status, body: await res.json() };
    }

    /**
     * What a wipe leaves of the data folder and of a repo elsewhere. `links`:
     * folders in the data folder that are links to that repo. Windows makes a
     * junction without special rights.
     */
    async function wipe(links: string[][]) {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-wipe-outside-'));
        try {
            fs.mkdirSync(path.join(outside, '.git'));
            for (const name of ['.git/HEAD', 'queues.json', 'preferences.json', 'nightly.yaml', 'a.images.json']) {fs.writeFileSync(path.join(outside, name), 'mine');}
            await imported(payload({ workspaces: [{ id: 'repo-a', name: 'Repo A', rootPath: outside }] }));
            litter();
            for (const names of links) {
                fs.mkdirSync(path.dirname(file(...names)), { recursive: true });
                fs.symlinkSync(outside, file(...names), 'junction');
            }
            write('old chats', 'processes.db.before-rust');
            expect(rows().processes).not.toEqual([]);
            const before = tree(outside);
            const answer = await call('WipeData');
            const wiped = { answer, tree: tree(front.dataDir), rows: rows(), outside: tree(outside), untouched: JSON.stringify(tree(outside)) === JSON.stringify(before) };
            expectLogged([Object.keys(wiped.tree), Object.keys(wiped.outside)]);
            return wiped;
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
            for (const names of links) {fs.rmSync(file(...names), { recursive: true, force: true });}
        }
    }

    it('wipes everything, and nothing outside the data folder', async () => {
        const old = ['repos', 'repo-old'];
        const wiped = await wipe([
            [...old, 'schedules', 'link'], [...old, 'browser-screenshots', 'link'], [...old, 'page-comments', 'link'],
            [...old, 'canvas-ext', 'generated', 'link'], ['sandbox-local-files', 'link'],
        ]);
        expect(wiped.untouched).toBe(true);
        expect(wiped.answer).toMatchObject({ status: 200, body: { deleted: { processes: '2', workspaces: '1', preferences: true } } });
        expect(wiped.answer.body.deleted.preservedFiles).toEqual([file('config.yaml')]);
        expect(Object.keys(wiped.tree)).toEqual(expect.arrayContaining(['config.yaml', 'processes.db', path.join('repos', 'repo-old', 'notes', 'kept.md'), path.join('blobs', 'other.txt')]));
        for (const gone of ['processes.db.before-rust', 'preferences.json', 'teams-channel-bindings.json', 'sandbox-local-files/']) {expect(Object.keys(wiped.tree)).not.toContain(gone);}
        for (const table of ['processes', 'conversation_turns', 'workspaces', 'documents', 'schedule_runs', 'queue_tasks', 'queue_repo_state']) {expect(wiped.rows[table], table).toEqual([]);}
        expect(front.log()).toContain('first answer here: coc.v1.ServerService/WipeData');
    });

    it('takes a data folder that someone moved and linked as part of the data', async () => {
        const wiped = await wipe([['repos', 'repo-moved'], ['repos', 'repo-b', 'schedules']]);
        expect(Object.keys(wiped.outside)).toEqual(['.git/', path.join('.git', 'HEAD'), 'a.images.json']);
    });

    it('works on after a wipe', async () => {
        await imported(payload());
        const watch = await overHttp(front.url, 'json', { subscriptions: [{ id: 'all', changes: {} }] });
        expect((await call('WipeData')).status).toBe(200);
        await until('the wipe to show', () => ['chats', 'projects', 'queue', 'schedules'].every(topic => watch.sent.join('').includes(`"topic":"${topic}"`)));
        watch.close();
        expect(await call('WipeData')).toMatchObject({ status: 200 });
        expect(JSON.parse((await imported(payload())).text)).toMatchObject({ importedProcesses: 2, errors: [] });
        expect(rows().processes).toHaveLength(2);
    });

    it('tells the pages', async () => {
        const watch = await overHttp(front.url, 'json', { subscriptions: [{ id: 'all', changes: {} }] });
        const changed = ['chats', 'projects', 'repos', 'queue', 'tasks', 'notes', 'schedules', 'comments', 'canvases'];
        await imported(payload());
        await until('the import to show', () => changed.every(topic => watch.sent.join('').includes(`"topic":"${topic}"`)));
        watch.close();
    });

    // Last: it ends the server.
    it('restarts, with the runs it cuts off noted', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-restart-'));
        const own = await startRustFront();
        try {
            const started = path.join(dir, 'started');
            // A restart does not stop it: it ends once its folder is gone.
            const script = `"${process.execPath}" -e "const fs = require('fs'); fs.writeFileSync(process.argv[1], ''); setInterval(() => fs.existsSync(process.argv[1]) || process.exit(), 100)" "${started}"`;
            const task = await fetch(`${own.url}/rpc/coc.v1.ChatService/CreateChat`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ task: { repoId: 'repo-a', workingDirectory: dir, type: 'run-script', displayName: 'Long', payload: { kind: 'run-script', script } } }),
            });
            expect(task.status, await task.clone().text()).toBe(200);
            await until('the script to run', () => fs.existsSync(started));
            const url = `${own.url}/rpc/coc.v1.ServerService/RestartServer`;
            const answers: unknown[] = [];
            const code = await own.endedBy(async () => {
                const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
                answers.push(res.status, await res.json());
            });
            const intent = JSON.parse(fs.readFileSync(path.join(own.dataDir, 'restart-intent.json'), 'utf-8'));
            const ended = { answers, code, reason: intent.reason, runs: intent.runs.length, keys: Object.keys(intent), kinds: intent.runs.map((run: object) => Object.keys(run)), here: own.log().includes('first answer here: coc.v1.ServerService/RestartServer') };
            expect(ended).toMatchObject({ here: true, answers: [200, {}], code: 75, reason: 'restart', runs: 1 });
            expect({ keys: ended.keys, kinds: ended.kinds }).toMatchInlineSnapshot(`
              {
                "keys": [
                  "version",
                  "id",
                  "reason",
                  "requestedAt",
                  "pid",
                  "runs",
                ],
                "kinds": [
                  [
                    "processId",
                    "taskId",
                    "interruptedAt",
                    "workspaceId",
                  ],
                ],
              }
            `);
        } finally {
            await own.close();
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }
    }, 120_000);
});
