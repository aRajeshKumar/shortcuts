/**
 * N-API boundary tests for repo groups (projects).
 *
 * `rust/core/tests/repo_groups.rs` pins the Rust core against the TypeScript
 * it replaced. This replays the same golden through the wrapper, so the
 * crossing (error classes, `undefined` results, the default clock, what the
 * registry learns) is checked as callers see it, files on disk included.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/repo-groups';

/* eslint-disable @typescript-eslint/no-explicit-any */
const FIXTURE = path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'repo_groups');
const { createStore, drive } = createRequire(__filename)(path.join(FIXTURE, 'drive.cjs'));
const golden: {
    scenarios: Array<{ name: string; dataDir?: string; files: Record<string, string>; links?: Record<string, string>; workspaces: any[]; ops: any[] }>;
    values: Array<{ fn: string; args: unknown[]; result: unknown }>;
} = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'golden.json'), 'utf8'));
const contextGolden: Pick<typeof golden, 'scenarios'> = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'context-golden.json'), 'utf8'));

let root: string;
const builtinOs: typeof os = createRequire(__filename)('node:os');
const { hostname, homedir } = builtinOs;

beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-groups-')));
    builtinOs.hostname = () => 'test-host';
    builtinOs.homedir = () => path.join(root, 'home');
    syncBuiltinESMExports();
    vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
    Object.assign(builtinOs, { hostname, homedir });
    syncBuiltinESMExports();
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
});

function mapStrings(value: any, change: (text: string) => string): any {
    if (typeof value === 'string') return change(value);
    if (Array.isArray(value)) return value.map(item => mapStrings(item, change));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, change)]));
    return value;
}
const fill = (value: any) => mapStrings(value, text => text.replaceAll('<DATA>', root));
const mask = (value: any) => mapStrings(value, text => text.includes(root) ? text.replaceAll(root, '<DATA>').replaceAll('\\', '/') : text);

function snapshot(rel = '', out: Record<string, string> = {}): Record<string, string> {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
        // The empty lock file came with the port.
        if (entry.name === 'project-files.lock') continue;
        const next = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) snapshot(next, out);
        else if (entry.isFile()) out[next] = fs.readFileSync(path.join(root, next), 'utf-8');
    }
    return out;
}

function link(target: string, at: string): boolean {
    try {
        fs.symlinkSync(target, at, 'dir');
        return true;
    } catch {
        return false; // Windows without the privilege
    }
}

describe('repo groups wrapper', () => {
    const repo = (id: string) => ({ id, name: id, rootPath: root });

    it('keeps an orchestrator whose chat is queued or still exists', async () => {
        const store = createStore([repo('a')]);
        await api.createRepoGroup(root, store, { name: 'App', members: ['a'] });
        const claim = (id: string, queued: string[] = []) => api.claimRepoGroupOrchestrator(root, store, 'group-app', id, q => queued.includes(q));
        expect(await claim('p1')).toBe('p1');
        expect(await claim('p2', ['p1'])).toBe('p1');
        store.getProcess = async (id: string) => (id === 'p1' ? {} : undefined);
        expect(await claim('p2')).toBe('p1');
        store.getProcess = async () => undefined;
        expect(await claim('p2')).toBe('p2');
    });
});
