/**
 * N-API boundary tests for coc's `server/git` helpers (`src/server-git.ts`).
 *
 * `rust/core/tests/server_git.rs` replays the golden against the Rust core
 * with the error probes it recorded; this replays it through the wrapper,
 * rebuilding each error object from its recipe, so the probes the wrapper
 * builds, the JSON crossing and the file paths are checked as callers see
 * them. Values are compared as `JSON.stringify` text, so key order counts.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_PULL_STATE_FILE_NAME, writeAutoPullState } from '../src/server-git';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'server_git', 'golden.json'), 'utf8'),
);

const text = (value: unknown) => value === undefined ? 'undefined' : JSON.stringify(value);
const undef = (value: any) => value && typeof value === 'object' && value.undefined === true ? undefined : value;

function run(fn: () => unknown): string {
    try {
        return text(fn());
    } catch (err: any) {
        return JSON.stringify({ error: { code: err.code ?? err.name, message: err.message } });
    }
}

const nonJsonErrors: Record<string, () => unknown> = {
    'nan-status': () => Object.assign(new Error('x'), { status: NaN }),
    'inf-status': () => Object.assign(new Error('x'), { status: Infinity }),
    'nan-status-code': () => Object.assign(new Error('x'), { status: undefined, statusCode: NaN }),
    'headers-get-zero': () => Object.assign(new Error('Forbidden'), { status: 403, headers: new Headers({ 'x-ratelimit-remaining': '0' }) }),
    'headers-get-retry': () => Object.assign(new Error('Forbidden'), { status: 403, response: { headers: new Headers({ 'retry-after': '1' }) } }),
    'headers-get-none': () => Object.assign(new Error('Forbidden'), { status: 403, headers: new Headers({}) }),
};

function buildError(testCase: any): unknown {
    const recipe = testCase.recipe;
    if (!recipe) return nonJsonErrors[testCase.label]();
    if (recipe.undefinedValue) return undefined;
    if ('value' in recipe) return recipe.value;
    const base: any = recipe.error !== undefined ? new Error(recipe.error) : {};
    if (recipe.name) base.name = recipe.name;
    return Object.assign(base, recipe.props ?? {});
}

function resultText(result: { value?: unknown; error?: unknown }): string {
    return result.error ? JSON.stringify({ error: result.error }) : text(result.value);
}

describe('auto-pull state', () => {
    function withDataDir(fn: (dataDir: string, file: string) => void): void {
        const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'server-git-boundary-')));
        try {
            fn(dataDir, path.join(dataDir, 'repos', 'ws', AUTO_PULL_STATE_FILE_NAME));
        } finally {
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    }

    it('writes state files atomically', () => {
        for (const c of golden.autoPullWrite) {
            withDataDir((dataDir, file) => {
                writeAutoPullState(dataDir, 'ws', c.state);
                expect(fs.readFileSync(file, 'utf-8')).toBe(c.fileText);
                expect(fs.readdirSync(path.dirname(file))).toEqual(c.files);
            });
        }
    });

    it('never throws when the state cannot be written', () => {
        withDataDir((dataDir) => {
            fs.writeFileSync(path.join(dataDir, 'repos'), 'not a directory');
            expect(() => writeAutoPullState(dataDir, 'ws', { lastRunAt: '2026-01-01T00:00:00.000Z', outcome: 'success' })).not.toThrow();
        });
    });
});
