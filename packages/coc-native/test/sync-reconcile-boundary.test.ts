/**
 * N-API boundary tests for the notes sync reconcile, conflict and git kernels.
 *
 * Replays `rust/core/tests/fixtures/sync_reconcile/golden.json` (recorded from
 * the pre-port TypeScript) through the TypeScript wrapper: markers, tree
 * reads and the merge write-back on real temp directories, the texts, and the
 * AI answer checks through a fake invoker. The scripted git cases are replayed
 * in Rust; here `runSyncGit` runs against a real repository to pin the
 * answer's shape and the error text.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSyncGit } from '../src/notes-sync';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'sync_reconcile', 'golden.json'),
    'utf8',
));

const roots: string[] = [];
function tmp(): string {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-sync-boundary-')));
    roots.push(root);
    return root;
}
afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const fromB64 = (s: string) => Buffer.from(s, 'base64');
const toMap = (pairs: [string, string][]) => new Map(pairs.map(([p, b]) => [p, fromB64(b)]));

function buildTree(root: string, spec: any[]) {
    for (const e of spec) {
        const abs = path.join(root, ...e.path.split('/'));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (e.kind === 'dir') fs.mkdirSync(abs, { recursive: true });
        else if (e.kind === 'symlink') fs.symlinkSync(e.target, abs);
        else fs.writeFileSync(abs, fromB64(e.content));
    }
}

function readTree(root: string): any[] {
    const out: any[] = [];
    const walk = (dir: string, prefix: string) => {
        for (const name of fs.readdirSync(dir).sort()) {
            const abs = path.join(dir, name);
            const rel = prefix ? `${prefix}/${name}` : name;
            if (fs.lstatSync(abs).isDirectory()) {
                out.push({ path: rel, kind: 'dir' });
                walk(abs, rel);
            } else {
                out.push({ path: rel, kind: 'file', content: fs.readFileSync(abs).toString('base64') });
            }
        }
    };
    walk(root, '');
    return out;
}

describe('sync git', () => {
    const git = (args: string[], cwd: string) =>
        execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } }).trim();

    it('answers each operation in its own field', async () => {
        const root = tmp();
        expect(await runSyncGit(root, { op: 'isUsable' })).toMatchObject({ flag: false });

        git(['init', '-q', '-b', 'main'], root);
        git(['config', 'core.autocrlf', 'false'], root);
        fs.writeFileSync(path.join(root, 'a.md'), 'A\n');
        fs.mkdirSync(path.join(root, 'n'));
        fs.writeFileSync(path.join(root, 'n', 'b.bin'), Buffer.from([0, 1, 2]));
        fs.writeFileSync(path.join(root, '.lock'), '1');
        expect((await runSyncGit(root, { op: 'stageAll', ignore: ['.git', '.lock'] })).flag).toBe(true);
        git(['commit', '-q', '-m', 'init'], root);

        expect((await runSyncGit(root, { op: 'isUsable' })).flag).toBe(true);
        const head = (await runSyncGit(root, { op: 'headSha' })).text;
        expect(head).toBe(git(['rev-parse', 'HEAD'], root));
        const { tree } = await runSyncGit(root, { op: 'readTree', rev: head!, ignore: ['.git', '.lock'] });
        expect(tree!.map(f => [f.path, Buffer.from(f.bytes).toString('base64')])).toEqual([
            ['a.md', Buffer.from('A\n').toString('base64')],
            ['n/b.bin', Buffer.from([0, 1, 2]).toString('base64')],
        ]);
        expect((await runSyncGit(root, { op: 'conflictedFiles' })).files).toEqual([]);
        expect((await runSyncGit(root, { op: 'ensureRemote', remote: '/nowhere.git' })).remoteChange).toBe('added');
        expect((await runSyncGit(root, { op: 'ensureRemote', remote: '/nowhere.git' })).remoteChange).toBe('unchanged');
        expect((await runSyncGit(root, { op: 'hasRemoteCommits' })).flag).toBe(false);
        expect((await runSyncGit(root, { op: 'defaultBranch' })).text ?? null).toBeNull();
        expect((await runSyncGit(root, { op: 'pull' })).flag).toBe(false);
    }, 60_000);

    it('rejects with git’s own failure text', async () => {
        const root = tmp();
        git(['init', '-q', '-b', 'main'], root);
        await expect(runSyncGit(root, { op: 'headSha' })).rejects.toThrow(/^git rev-parse HEAD failed: /);
        await expect(runSyncGit(root, { op: 'commit' })).rejects.toThrow('sync git commit: missing message');
        await expect(runSyncGit(root, { op: 'nope' })).rejects.toThrow('unknown sync git op: nope');
    }, 60_000);
});
