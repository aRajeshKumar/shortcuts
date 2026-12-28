/**
 * Creating, changing and deleting projects and their context items: the answers and the files. Changes
 * made at the same time must all be kept. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteProcessStore } from '../helpers/chat-store';
import { expectLogged } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();

type Body = Record<string, unknown>;
interface ProjectJson extends Body { id: string; name: string; sortOrder?: number }

const AT = '2030-01-02T03:04:05.067Z';

describe.skipIf(why !== undefined)(`Rust front project changes${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let store: SqliteProcessStore;
    let dir: string;
    let log: unknown[];

    const call = async (method: string, body: Body) => {
        const res = await fetch(`${front.url}/rpc/coc.v1.ProjectService/${method}`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'accept-encoding': 'identity' }, body: JSON.stringify(body),
        });
        return { status: res.status, type: res.headers.get('content-type'), json: await res.json() as Body };
    };
    /** Without the data folder and the times of the change. */
    const plain = (text: string) => text.replaceAll(JSON.stringify(front.dataDir).slice(1, -1), '<data>').replaceAll(JSON.stringify(dir).slice(1, -1), '<dir>')
        .replace(/"machine":"[^"]*"/g, '"machine":"<machine>"').replace(/"20(?!30)\d\d-[^"]*Z"/g, '"<now>"');
    /** The project files and the registered projects. */
    const kept = async () => {
        const { dataDir } = front;
        const files: Record<string, string> = {};
        for (const id of fs.readdirSync(path.join(dataDir, 'repos')).filter(name => name.startsWith('group-')).sort()) {
            files[id] = plain(fs.readFileSync(path.join(dataDir, 'repos', id, 'group.json'), 'utf8'));
        }
        const order = path.join(dataDir, 'project-order.json');
        const registered = (await store.getWorkspaces()).filter(w => w.id.startsWith('group-'));
        return { files, order: fs.existsSync(order) ? fs.readFileSync(order, 'utf8') : '', registered: JSON.parse(plain(JSON.stringify(registered))) };
    };
    /** Asks the server. The log has the answers, and what is kept in the end. */
    const ask = async (method: string, body: Body, status = 200) => {
        const answer = await call(method, body);
        const asked = `${method} ${JSON.stringify(body)}`;
        expect(answer.status, asked).toBe(status);
        log.push([asked.slice(0, 200), { ...answer, json: JSON.parse(plain(JSON.stringify(answer.json))) }]);
        return answer.json;
    };
    const create = async (body: Body) => (await ask('CreateProject', body)).project as ProjectJson;
    const update = async (id: string, project: Body, paths = Object.keys(project), status = 200) =>
        (await ask('UpdateProject', { project: { id, ...project }, updateMask: paths.join(',') }, status)).project as ProjectJson;

    beforeAll(async () => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-front-project-changes-')));
        front = await startRustFront();
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        for (const id of ['ws-a', 'ws-b', 'ws-c']) {
            fs.mkdirSync(path.join(dir, id));
            await store.registerWorkspace({ id, name: id, rootPath: path.join(dir, id) });
        }
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    beforeEach(() => { log = []; });
    // Changes made at once leave the files in no set order, so a test that logs nothing has no snapshot.
    afterEach(async () => { if (log.length > 0) {expectLogged([...log, await kept()]);} });

    it('creates projects', async () => {
        const full = await create({
            name: ' Full é ', repoIds: ['ws-a', 'ws-b'], icon: 'code', color: 'blue', runServerId: 'local',
            repos: [{ id: 'ws-b', description: 'The second', readOnly: true }, { id: 'ws-a', readOnly: false }],
        });
        expect(full).toMatchObject({ name: 'Full é', icon: 'code', runServerId: 'local' });
        expect((await create({ name: 'Full é' })).id).not.toBe(full.id);
        const bad: Body[] = [
            {}, { name: '  ' }, { name: 'x', icon: 'Not a key' }, { name: 'x', color: '#fff' }, { name: 'x', repoIds: ['none'] },
            { name: 'x', repos: [{ id: 'ws-a' }] }, { name: 'x', runServerId: 'elsewhere' }, { name: 'n'.repeat(500) },
        ];
        for (const body of bad) {await ask('CreateProject', body, 400);}
    });

    it('changes every field', async () => {
        const { id } = await create({ name: 'Fields', repoIds: ['ws-a'] });
        await update(id, { name: 'Renamed' });
        await update(id, { repos: [{ id: 'ws-c', description: 'Third' }, { id: 'ws-a', readOnly: true, description: '' }] });
        await update(id, { icon: 'rocket', color: 'green', instructions: 'Be kind.\n', memberChatsInRepos: true, usageLimitAutoRetry: false, runServerId: 'local' });
        await update(id, { projectChatModel: { provider: 'claude', model: 'opus', effort: 'high', effortTier: 'max' }, threadModel: { auto: true, provider: 'x' } });
        await update(id, { threadModel: { model: 'no provider' } });
        await update(id, { sandboxSetup: { 'ws-a': { command: 'npm ci', copy: ['.env'] } } });
        await update(id, { sandboxSetup: { 'ws-a': {}, 'ws-c': { copy: ['a', 'b'] } } });
        await update(id, { notifications: { needsInput: false, threads: true } });
        await update(id, { notifications: {} });
        await update(id, { adoptedAt: AT });
        await update(id, { threadMarks: { 't-1': { resolved: true } } });
        await update(id, { threadMarks: { 't-2': { remindAt: AT } }, pinnedThreads: { 't-1': { pinnedAt: AT }, 't-9': {} } });
        await update(id, { pinnedThreads: { 't-1': {} } });
        await update(id, { archivedAt: AT });
        await update(id, {}, ['archivedAt', 'icon', 'color', 'instructions', 'runServerId', 'memberChatsInRepos', 'usageLimitAutoRetry', 'projectChatModel', 'savedEnvironmentId']);
    });

    it('orders projects', async () => {
        const ids: string[] = [];
        for (const name of ['One', 'Two', 'Three']) {ids.push((await create({ name })).id);}
        expect((await update(ids[2], { sortOrder: 0 })).sortOrder ?? 0).toBe(0);
        await update(ids[0], { sortOrder: 99 });
        expect((await update(ids[1], { pinned: true })).sortOrder ?? 0).toBe(0);
        await update(ids[1], { pinned: true });
        await update(ids[0], { pinned: true, sortOrder: 1 });
        await update(ids[1], { pinned: false });
        await update(ids[1], { sortOrder: -1, name: 'Not saved' }, undefined, 400);
    });

    it('refuses bad changes', async () => {
        const { id } = await create({ name: 'Bad' });
        await ask('UpdateProject', {}, 400);
        await ask('UpdateProject', { project: { id } }, 400);
        const bad: Body[] = [
            { name: '' }, { icon: 'Not a key' }, { repos: [{ id: 'none' }] }, { runServerId: 'elsewhere' },
            { savedEnvironmentId: 'env_0123456789ab' }, { savedEnvironmentId: 'odd' }, { instructions: 'x'.repeat(200_000) },
        ];
        for (const project of bad) {await update(id, project, undefined, 400);}
        for (const missing of ['group-none', 'ws-a', '../group-x']) {await update(missing, { name: 'x' }, undefined, 404);}
    });

    it('changes what a project works on', async () => {
        const { id: projectId } = await create({ name: 'Context', repoIds: ['ws-a'] });
        fs.writeFileSync(path.join(dir, 'ws-a', 'README.md'), 'hi');
        await store.updateWorkspace('ws-c', { remoteUrl: 'https://github.com/acme/own.git' });
        const add = (repos: Body[], status = 200) => ask('CreateContextItems', { projectId, repos }, status);
        const { items } = await add([
            { url: ' https://github.com/acme/app.git ', branch: 'main', readOnly: true, note: ' The app ' },
            { url: 'https://github.com/ACME/app' }, { url: 'git@github.com:acme/own.git', note: 'Mine', branch: 'dev' },
            { url: 'https://dev.azure.com/org/project/_git/repo' }, { url: 'https://git.example.com/x/y.git' },
        ]) as { items: Body[] };
        expect(items.map(item => item.id)).toEqual(['ws-a', 'ws-c', 'repo:github.com/acme/app', expect.stringMatching(/^repo:/), expect.stringMatching(/^repo:/)]);
        const bad: Body[][] = [
            [], Array.from({ length: 51 }, () => ({ url: 'https://github.com/acme/app' })), [{}], [{ url: 'not a url' }],
            [{ url: 'https://github.com/acme/new' }, { url: 'https://github.com/acme/app', branch: '--upload-pack=x' }], [{ url: 'https://github.com/acme/new', note: 'n'.repeat(100_000) }],
        ];
        for (const repos of bad) {await add(repos, 400);}

        const set = (item: Body, paths = Object.keys(item).filter(key => key !== 'id'), status = 200) =>
            ask('UpdateContextItem', { projectId, item, updateMask: paths.join(',') }, status);
        for (const id of ['ws-c', 'repo:github.com/acme/app']) {
            await set({ id, branch: 'feature/x', readOnly: true, note: 'New note' });
            await set({ id }, ['branch', 'readOnly', 'note']);
        }
        await set({ id: 'ws-a', pinnedFiles: ['README.md'], note: 'Pinned' });
        await set({ id: 'ws-a', pinnedFiles: [] });
        await set({ id: 'repo:github.com/acme/app', pinnedFiles: ['docs/a.md'] });
        // The note is kept when the pins after it are refused.
        await set({ id: 'ws-a', note: 'Kept', pinnedFiles: ['none.md'] }, undefined, 400);
        await set({ id: 'ws-a', pinnedFiles: ['../ws-b/x'] }, undefined, 400);
        await set({ id: 'ws-a', branch: 'main' }, undefined, 400);
        await set({ id: 'ws-a', branch: '-x' }, undefined, 400);
        await set({ id: 'none', note: 'x' }, undefined, 404);
        await set({ id: 'none', pinnedFiles: [] }, undefined, 404);
        await set({ note: 'x' }, undefined, 400);
        await set({ id: 'ws-a' }, [], 400);
        await set({ id: 'ws-a', name: 'x', url: 'y' }, undefined, 400);
        await set({ id: 'ws-a', checkout: 'CHECKOUT_STATE_OWN' }, undefined, 400);
        await set({ id: 'ws-a', checkout: 'CHECKOUT_STATE_CLONING', note: 'x' }, undefined, 400);
        for (const id of ['ws-a', 'repo:none']) {await set({ id, checkout: 'CHECKOUT_STATE_CLONING' });}
        await ask('UpdateContextItem', { projectId, updateMask: 'note' }, 400);

        for (const itemId of ['ws-c', 'repo:github.com/acme/app', 'ws-a']) {await ask('DeleteContextItem', { projectId, itemId });}
        for (const itemId of ['ws-c', '']) {await ask('DeleteContextItem', { projectId, itemId }, 404);}
        for (const missing of ['', 'group-none', 'ws-a']) {
            await ask('CreateContextItems', { projectId: missing }, 404);
            await ask('UpdateContextItem', { projectId: missing, item: { id: 'x' }, updateMask: 'note' }, 404);
            await ask('UpdateContextItem', { projectId: missing, item: { id: 'x', checkout: 'CHECKOUT_STATE_CLONING' }, updateMask: 'checkout' }, 404);
            await ask('DeleteContextItem', { projectId: missing, itemId: 'x' }, 404);
        }
    });

    it('pauses and resumes', async () => {
        const { id } = await create({ name: 'Paused' });
        expect((await update(id, { pausedAt: AT })).pausedAt).toBeTruthy();
        expect((await update(id, {}, ['pausedAt'])).pausedAt).toBeUndefined();
    });

    it('deletes projects', async () => {
        const { id } = await create({ name: 'Short' });
        await ask('DeleteProject', { id });
        for (const gone of [id, '', 'ws-a', 'group-none']) {await ask('DeleteProject', { id: gone }, 404);}
        await ask('GetProject', { id }, 404);
        expect((await create({ name: 'Short' })).id).not.toBe(id);
    });

    it('names the projects that already write a repo', async () => {
        const res = await fetch(`${front.url}/rpc/coc.v1.SettingService/UpdateSettings`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: { kind: 'SETTING_SCOPE_KIND_SERVER' }, values: { 'features.repoGroupExclusiveWriter': true } }),
        });
        expect(res.status, await res.clone().text()).toBe(200);
        await create({ name: 'Writer', repoIds: ['ws-b'], repos: [{ id: 'ws-b', readOnly: false }] });
        const refused = await ask('CreateProject', { name: 'Late', repoIds: ['ws-b'], repos: [{ id: 'ws-b', readOnly: false }] }, 400);
        expect(refused.details).toBeTruthy();
    });

    it('keeps every change made at once', async () => {
        const { id } = (await call('CreateProject', { name: 'Busy' })).json.project as ProjectJson;
        const marks = Array.from({ length: 60 }, (_, n) => `t-${n}`);
        const answers = await Promise.all(marks.map((thread, n) => call('UpdateProject', {
            project: { id, threadMarks: { [thread]: { resolved: true } } }, updateMask: 'threadMarks',
        })));
        expect(answers.map(answer => answer.status)).toEqual(marks.map(() => 200));
        const { json } = await call('GetProject', { id });
        expect(Object.keys((json.project as Body).threadMarks as object).sort()).toEqual([...marks].sort());
    });
});
