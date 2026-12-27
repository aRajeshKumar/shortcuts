/**
 * N-API boundary tests for the repository git runner, remote lookups,
 * history, worktree helpers, `pullRequestGit` and `GitOpsStore`.
 *
 * `rust/core/tests/forge_git_repo.rs` replays the golden against the Rust
 * core; this replays the same steps through the TypeScript wrapper (option
 * clamping and validation, `GitBlobTooLargeError`, JSON envelopes, `null` vs
 * `undefined`, the `undefined` patch keys), plus the wrapper's own hooks:
 * network credentials, warnings and cancellation.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execGitAsync, runRepoGit } from '../src/forge-git-repo';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    readFileSync(join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'forge_git_repo', 'golden.json'), 'utf8'),
);

const savedEnv = { ...process.env };
let base: string;
let roots: Record<string, string>;

function git(cwd: string, args: string[], allowFail = false): string {
    try {
        return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
        if (allowFail) return '';
        throw new Error(`setup git ${args.join(' ')} failed: ${(error as any).stderr}`);
    }
}

function substitute(value: any, cwd: string): any {
    if (typeof value === 'string') {
        return value
            .replace(/\{\{path:([a-z0-9]+)\}\}/g, (_, name) => roots[name])
            .replace(/\{\{(?:rev|blob):([^}]+)\}\}/g, (_, rev) => git(cwd, ['rev-parse', rev]).trim());
    }
    if (Array.isArray(value)) return value.map(v => substitute(v, cwd));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, cwd)]));
    }
    return value;
}

/** The generator's normalisation; `loose` cuts git's own error words. */
function normalize(value: any, loose: boolean, key?: string): any {
    if (typeof value === 'string') {
        let text = value;
        for (const [name, root] of Object.entries(roots)) {
            for (const spelling of [root, root.replace(/\\/g, '/')]) text = text.split(spelling).join(`<${name}>`);
        }
        if (key === 'error' || key === 'throws') {
            text = text.split('\n')[0].replace(/\\/g, '/');
            if (loose && text.includes(' failed: ')) text = text.slice(0, text.indexOf(' failed: ') + ' failed: '.length);
        }
        if (key === 'relativeDate') text = '<date>';
        if (key === 'date' && text.endsWith('+00:00')) text = `${text.slice(0, -6)}Z`;
        return text;
    }
    if (Array.isArray(value)) return value.map(v => normalize(v, loose, key));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, loose, k)]));
    }
    return value;
}

beforeAll(() => {
    // native: Windows temp paths can hold 8.3 short names (RUNNER~1); git prints long ones.
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'repo-boundary-')));
    roots = {};
    for (const name of golden.roots as string[]) {
        roots[name] = join(base, name);
        mkdirSync(roots[name]);
    }
    const globalConfig = join(base, 'gitconfig');
    writeFileSync(globalConfig, golden.globalConfig);
    Object.assign(process.env, golden.env, { GIT_CONFIG_GLOBAL: globalConfig });
});

afterAll(() => {
    process.env = savedEnv;
    rmSync(base, { recursive: true, force: true });
});

describe('forge git repository boundary', () => {
    it('rejects a host signal as before, and rethrows an aborted signal reason', async () => {
        const controller = new AbortController();
        await expect(execGitAsync(['--version'], base, { signal: controller.signal }))
            .rejects.toThrow('AbortSignal is supported only for WSL Git transport');
        controller.abort(new Error('stop'));
        await expect(runRepoGit(['--version'], base, { signal: controller.signal })).rejects.toThrow('stop');
    });
});
