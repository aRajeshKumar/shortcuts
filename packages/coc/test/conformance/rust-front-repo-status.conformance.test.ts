/**
 * The git status in repo lists. Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConnectError, createClient, type Client } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { toJson } from '@bufbuild/protobuf';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GitService, ProjectService, RepoGitSchema } from '@plusplusoneplusplus/coc-api';
import { SqliteProcessStore } from '../helpers/chat-store';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front' : rustFrontUnavailable();

describe.skipIf(why !== undefined)(`Rust front repo status${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let client: Client<typeof ProjectService>;
    let dir: string;
    const ids: string[] = [];

    const git = (cwd: string, ...args: string[]) => {
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
    };
    const transport = () => createConnectTransport({ baseUrl: `${front.url}/rpc`, httpVersion: '1.1' });

    async function repo(id: string, prepare: (root: string) => void = () => undefined): Promise<void> {
        const rootPath = path.join(dir, id);
        fs.mkdirSync(rootPath);
        prepare(rootPath);
        const store = new SqliteProcessStore({ dbPath: path.join(front.dataDir, 'processes.db') });
        await store.registerWorkspace({ id, name: id, rootPath, ...(id === 'plain' ? {} : { remoteUrl: `https://github.com/owner/${id}.git` }) });
        store.close();
        ids.push(id);
    }
    const status = async (refresh: boolean) => {
        const { repos } = await client.listRepos({ ids, git: true, refresh });
        return Object.fromEntries(repos.map(r => [r.id, r.git && toJson(RepoGitSchema, r.git)]));
    };

    beforeAll(async () => {
        front = await startRustFront();
        client = createClient(ProjectService, transport());
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-conformance-status-')));
        const commit = (root: string, name: string) => { git(root, 'commit', '-q', '--allow-empty', '-m', name); };
        const init = (root: string) => { git(root, 'init', '-q', '-b', 'main'); commit(root, 'one'); };
        await repo('plain');
        await repo('folder');
        await repo('gone', root => fs.rmdirSync(root));
        await repo('broken', root => fs.writeFileSync(path.join(root, '.git'), 'nonsense'));
        await repo('unborn', root => git(root, 'init', '-q', '-b', 'tôpic/a-b'));
        await repo('clean', init);
        await repo('untracked', root => { init(root); fs.writeFileSync(path.join(root, 'new.txt'), 'new\n'); });
        await repo('detached', root => { init(root); commit(root, 'two'); git(root, 'checkout', '-q', '--detach', 'HEAD~1'); });
        await repo('diverged', root => {
            init(root);
            git(root, 'branch', 'base');
            commit(root, 'theirs');
            commit(root, 'theirs too');
            git(root, 'switch', '-q', '-c', 'topic', 'base');
            commit(root, 'ours');
            git(root, 'branch', '-q', '--set-upstream-to=main');
        });
        await repo('upstream-gone', root => {
            init(root);
            git(root, 'config', 'branch.main.remote', 'origin');
            git(root, 'config', 'branch.main.merge', 'refs/heads/main');
            git(root, 'remote', 'add', 'origin', 'https://github.com/owner/x.git');
        });
    }, 180_000);
    afterAll(async () => {
        await front?.close();
        if (dir) {fs.rmSync(dir, { recursive: true, force: true });}
    });

    it('is read at first and after a refresh', async () => {
        const first = await status(false);
        const remote = (id: string) => ({ remoteUrl: `https://github.com/owner/${id}.git` });
        const on = (id: string, branch: string) => ({ ...remote(id), isGitRepo: true, branch });
        expect(first).toEqual({
            plain: {}, folder: remote('folder'), gone: remote('gone'), broken: remote('broken'),
            unborn: on('unborn', 'tôpic/a-b'), clean: on('clean', 'main'), untracked: { ...on('untracked', 'main'), dirty: true },
            detached: { ...on('detached', expect.any(String)), detached: true },
            diverged: { ...on('diverged', 'topic'), ahead: 1, behind: 2, upstream: 'main' },
            'upstream-gone': { ...on('upstream-gone', 'main'), upstream: 'origin/main' },
        });
        expect((await status(true)).broken).toEqual({ error: true });
    });

    it('says which repos the pages show', async () => {
        const report = (clientId: string, repoId: string) =>
            client.reportActiveRepo({ clientId, repoId }).then(r => r.activeRepoIds, e => ConnectError.from(e).message);
        expect(await report('tab-a', ' clean ')).toEqual(['clean']);
        expect(await report('tab-b', 'unborn')).toEqual(['clean', 'unborn']);
        expect(await report(' tab-a ', 'broken')).toEqual(['broken', 'unborn']);
        expect(await report('tab-b', 'no-such-repo')).toBe('[not_found] repo no-such-repo not found');
        expect(await report(' ', 'clean')).toBe('[invalid_argument] client_id is required');
        expect(await report('tab-b', '')).toEqual(['broken']);
        // A phone's and a page's count together.
        const phone = await client.reportActiveRepo({ clientId: 'phone', repoId: 'clean' }, { headers: { 'X-Coc-Device': 'phone' } });
        expect(phone.activeRepoIds).toEqual(['broken', 'clean']);
        expect((await client.reportActiveRepo({ clientId: 'tab-a', repoId: '' })).activeRepoIds).toEqual(['clean']);
    });

    it('is kept until a refresh or a change made through the server', async () => {
        const root = path.join(dir, 'clean');
        fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
        expect((await status(false)).clean).not.toHaveProperty('dirty');
        expect((await status(true)).clean).toMatchObject({ dirty: true });
        const changes = createClient(GitService, transport());
        fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
        await changes.run({ repoId: 'clean', op: { case: 'stage', value: { paths: ['a.txt', 'b.txt'] } } });
        // No read of that change is left to see the commit, which the server doesn't hear of.
        expect((await status(true)).clean).toMatchObject({ dirty: true });
        git(root, 'commit', '-q', '-m', 'all');
        expect((await status(false)).clean).toMatchObject({ dirty: true });
        await changes.run({ repoId: 'clean', op: { case: 'branchCreate', value: { name: 'made' } } });
        await vi.waitFor(async () => expect((await status(false)).clean).not.toHaveProperty('dirty'), { timeout: 20_000, interval: 100 });
    });
});
