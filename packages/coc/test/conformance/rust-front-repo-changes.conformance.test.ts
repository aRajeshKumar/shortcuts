/**
 * Registering, changing and forgetting repos: the answers and the rows that are kept. Runs with
 * COC_CONFORMANCE_TARGET=rust-front.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteProcessStore } from '../helpers/chat-store';
import { expectLogged } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();

type Body = Record<string, unknown>;
interface RepoJson extends Body { id: string; name: string; rootPath: string }

describe.skipIf(why !== undefined)(`Rust front repo changes${why ? ` [skipped: ${why}]` : ''}`, () => {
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
    /** Without this machine's folder, and the ids made from it. */
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(dir).slice(1, -1), '<dir>').replace(/ws-v2-[0-9a-z]+/g, '<id>'));
    /** The registered repos, without the server's own workspaces inside its data directory. */
    const kept = async () =>
        (await store.getWorkspaces()).filter(w => !w.rootPath?.startsWith(front.dataDir)).sort((a, b) => a.id < b.id ? -1 : 1);
    /** Asks the server. The log has the answers, and the repos it kept in the end. */
    const ask = async (method: string, body: Body, status = 200) => {
        const answer = await call(method, body);
        const asked = `${method} ${JSON.stringify(body)}`;
        expect(answer.status, asked).toBe(status);
        log.push(plain([asked, answer]));
        return answer.json;
    };
    const create = async (body: Body) => (await ask('CreateRepo', body)).repo as RepoJson;
    const update = async (id: string, repo: Body, status = 200) =>
        (await ask('UpdateRepo', { repo: { id, ...repo }, updateMask: Object.keys(repo).join(',') }, status)).repo as RepoJson;
    const folder = (name: string, remotes: Record<string, string> = {}) => {
        const root = path.join(dir, name);
        fs.mkdirSync(root);
        if (Object.keys(remotes).length) {execFileSync('git', ['init', '-q'], { cwd: root });}
        for (const [remote, url] of Object.entries(remotes)) {execFileSync('git', ['remote', 'add', remote, url], { cwd: root });}
        return root;
    };

    beforeAll(async () => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-front-repo-changes-')));
        front = await startRustFront();
        store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
    }, 180_000);
    afterAll(async () => {
        store?.close();
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    beforeEach(() => { log = []; });
    afterEach(async () => expectLogged([...log, plain((await kept()).map(repo => [repo.name, repo]).sort())]));

    it('registers folders', async () => {
        const root = folder('With é', { upstream: 'https://github.com/acme/up.git', origin: 'https://github.com/acme/app.git' });
        const repo = await create({ rootPath: ` ${root}${path.sep} ` });
        expect(repo).toMatchObject({ name: 'With é', rootPath: root, remoteUrl: 'https://github.com/acme/app.git', isGitRepo: true });
        // The same folder again keeps its registration.
        expect(await create({ rootPath: path.join(root, 'x', '..'), name: 'Other', color: 'red' })).toEqual(repo);
        expect(await create({ rootPath: folder('one', { fork: 'git@github.com:acme/fork.git' }), name: ' One ', color: '#123456' }))
            .toMatchObject({ name: 'One', color: '#123456', remoteUrl: 'git@github.com:acme/fork.git' });
        const plain = folder('plain');
        expect((await create({ rootPath: plain, remoteUrl: 'https://example.com/r.git' })).isGitRepo).toBeFalsy();
        // An id registers the folder under that id, also when it is known.
        expect((await create({ id: ' fixed ', rootPath: plain })).id).toBe('fixed');
        expect((await create({ id: 'fixed', rootPath: root, name: 'Moved' })).rootPath).toBe(root);
        expect((await create({ rootPath: path.join(dir, 'not there') })).missing).toBe(true);
        for (const rootPath of ['', '  ', 'relative/folder', './x']) {await ask('CreateRepo', { rootPath }, 400);}
    });

    it('changes fields', async () => {
        const { id } = await create({ rootPath: folder('fields'), name: 'Fields' });
        expect(await update(id, { name: 'Renamed', description: 'About "it"\n', color: 'blue' })).toMatchObject({ name: 'Renamed', color: 'blue' });
        await update(id, { rootPath: folder('moved', { origin: 'https://github.com/acme/m.git' }), remoteUrl: 'https://github.com/acme/m.git' });
        await update(id, { name: '', color: '', description: '', remoteUrl: '' });
        await update(id, {});
        // Named in the mask but not sent.
        await ask('UpdateRepo', { repo: { id, name: 'x' }, updateMask: 'description,name' });
        await ask('UpdateRepo', { repo: { id, name: 'Not saved' }, updateMask: 'name,isGitRepo' }, 400);
        await ask('UpdateRepo', {}, 400);
        await ask('UpdateRepo', { repo: { name: 'x' }, updateMask: 'name' }, 400);
        await update('none', { name: 'x' }, 404);
    });

    it('forgets repos and keeps their folders', async () => {
        const root = folder('gone');
        const { id } = await create({ rootPath: root });
        await ask('DeleteRepo', { id });
        expect(fs.existsSync(root)).toBe(true);
        await ask('DeleteRepo', { id }, 404);
        await ask('DeleteRepo', {}, 400);
        for (const kept of ['global', 'group-none']) {await ask('DeleteRepo', { id: kept }, 404);}
        expect((await create({ rootPath: root })).id).toBe(id);
    });

    it('never forgets a project as a repo', async () => {
        const { id } = (await call('CreateProject', { name: 'Kept' })).json.project as RepoJson;
        expect((await call('DeleteRepo', { id })).status).toBe(404);
        expect((await call('GetProject', { id })).status).toBe(200);
    });
});
