/**
 * What `GetServer` says, in both encodings, with what a wipe would delete
 * (`data_stats`). Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ServerService } from '@plusplusoneplusplus/coc-api';
import { NativeDatabase } from '@plusplusoneplusplus/coc-native';
import { sameServiceAnswer } from './front-parity';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();

describe.skipIf(why !== undefined)(`Rust front server info${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    beforeAll(async () => {
        front = await startRustFront();
    }, 120_000);
    afterAll(() => front?.close());
    const get = async (request: object = {}) => (await sameServiceAnswer(front.url, ServerService, 'getServer', request) as { server: Record<string, unknown> }).server;

    it('says what it runs with', async () => {
        const server = await get();
        expect(server.methods).toContain('coc.v1.ServerService/GetServer');
        expect(server).toMatchObject({ dataDir: front.dataDir, bindAddress: '127.0.0.1', features: { batchReadsGzip: true } });
        expect(server).not.toHaveProperty('voice');
        expect(await get({ readMask: 'dataStats,voice' })).toMatchObject({ dataStats: { backend: 'sqlite' }, voice: { models: expect.any(Array) } });
    });

    it('follows the settings', async () => {
        const save = async (change: object) => {
            const scope = { kind: 'SETTING_SCOPE_KIND_SERVER' };
            const res = await fetch(`${front.url}/rpc/coc.v1.SettingService/UpdateSettings`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope, ...change }),
            });
            expect(res.status).toBe(200);
        };
        await save({ values: { 'serve.serverName': 'Lab', 'chat.usageLimitAutoRetry': false, 'ralph.enabled': true } });
        const server = await get();
        expect(server).toMatchObject({ name: 'Lab', configRevision: '1', features: { ralphEnabled: true } });
        expect(server).not.toHaveProperty('usageLimitAutoRetry');
        await save({ removeKeys: ['serve.serverName'] });
        expect((await get()).name).not.toBe('Lab');
    });

    it('counts what a wipe would delete', async () => {
        const write = (text: string, ...names: string[]) => {
            const file = path.join(front.dataDir, ...names);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
        };
        const database = (use: (db: NativeDatabase) => void) => {
            const db = new NativeDatabase(path.join(front.dataDir, 'processes.db'));
            try {use(db);} finally {db.close();}
        };
        const at = '2026-05-04T03:02:01.000Z';
        const chat = (id: string) => ({ id, type: 'clarification', promptPreview: id, fullPrompt: id, status: 'completed', startTime: at, metadata: { workspaceId: 'repo-a' } });
        const payload = {
            version: 1, exportedAt: at, metadata: { processCount: 2, workspaceCount: 1, queueFileCount: 1 },
            processes: [chat('chat-1'), chat('chat-2')],
            workspaces: [{ id: 'repo-a', name: 'Repo A', rootPath: '/work/a' }],
            queueHistory: [{ repoRootPath: '/work/a', repoId: 'repo-a', pending: [{ id: 'q1' }], history: [] }],
            preferences: { global: { theme: 'dark' } },
            repoPreferences: [{ repoId: 'repo-a', repoRootPath: '/work/a', preferences: { defaultModel: 'm' } }],
            scheduleHistory: [{
                repoId: 'repo-a', repoRootPath: '/work/a',
                schedules: [{ id: 'nightly', name: 'Nightly', cron: '0 1 * * *', params: {}, status: 'active' }],
                scheduleRuns: [{ id: 'run-1', scheduleId: 'nightly', startedAt: at, status: 'completed', durationMs: 5 }],
            }],
        };
        const imported = await fetch(`${front.url}/api/admin/import?mode=replace`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
        });
        expect(imported.status).toBe(200);
        write('{}', 'repos', 'repo-old', 'git-ops.json');
        write('{}', 'repos', 'repo-b', 'git-ops.json');
        write('id: old', 'repos', 'repo-old', 'schedules', 'old.yaml');
        write('not a schedule', 'repos', 'repo-old', 'schedules', 'notes.txt');
        write('{}', 'repos', 'loose.json');
        write('secret', 'sandbox-local-files', 'a');
        fs.mkdirSync(path.join(front.dataDir, 'skills'), { recursive: true });
        database(db => db.prepare("INSERT OR REPLACE INTO queue_repo_state (repo_id) VALUES ('repo-old')").run());

        const { dataStats } = await get({ readMask: 'dataStats' });
        expect(dataStats).toEqual({
            stats: {
                processes: '2', workspaces: '1', queues: expect.any(String), schedules: '3', gitOps: '2', repoPreferences: '1', preferences: true,
                preservedFiles: [path.join(front.dataDir, 'config.yaml'), path.join(front.dataDir, 'skills')],
            },
            backend: 'sqlite',
            dbPath: path.join(front.dataDir, 'processes.db'),
        });

        // A damaged database is counted as far as it goes, and said.
        database(db => db.exec('ALTER TABLE workspaces RENAME TO workspaces_kept'));
        try {
            const { dataStats: damaged } = await get({ readMask: 'dataStats' }) as { dataStats: { stats: { errors: string[] } } };
            expect(damaged.stats.errors).toEqual([
                expect.stringMatching(/^Failed to count process store data: .*no such table: workspaces/),
                expect.stringMatching(/^Failed to count workspaces: .*no such table: workspaces/),
            ]);
        } finally {
            database(db => db.exec('ALTER TABLE workspaces_kept RENAME TO workspaces'));
        }
    });
});
