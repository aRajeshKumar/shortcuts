/**
 * N-API boundary tests for preferences.
 *
 * `rust/core/tests/preferences.rs` pins the Rust core against the TypeScript
 * it replaced (coc's `server/preferences/*.ts`). This replays the same golden
 * through the wrapper, so the JSON crossing (`undefined` input, `undefined`
 * slots, V8 key order, numbers, the file paths the wrapper builds) is checked
 * as callers see it. Values are compared as `JSON.stringify` text, so key
 * order counts.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PREFERENCES_FILE_NAME, writePreferences, writeRepoPreferences, type PreferencesToolPolicy } from '../src/preferences';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'preferences', 'golden.json'), 'utf8'),
);

const policy = (name: string): PreferencesToolPolicy => golden.policies[name];
const input = (text: string): any => (text === 'undefined' ? undefined : JSON.parse(text));
const text = (value: unknown): string => (value === undefined ? 'undefined' : JSON.stringify(value));

describe('preferences golden (through the wrapper)', () => {
    let tmp: string;
    beforeEach(() => {
        tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-boundary-')));
    });
    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('writes files byte for byte', () => {
        golden.writeGlobal.forEach((c: any, n: number) => {
            const dir = path.join(tmp, `wg${n}`, 'nested');
            writePreferences(dir, input(c.data));
            expect(fs.readFileSync(path.join(dir, PREFERENCES_FILE_NAME), 'utf8'), c.data).toBe(c.file);
            expect(fs.existsSync(path.join(dir, `${PREFERENCES_FILE_NAME}.tmp`))).toBe(false);
        });
        golden.writeRepo.forEach((c: any, n: number) => {
            const dir = path.join(tmp, `wr${n}`);
            const written = writeRepoPreferences(dir, 'ws', input(c.data), policy(c.policy));
            const file = fs.readFileSync(path.join(dir, 'repos', 'ws', PREFERENCES_FILE_NAME), 'utf8');
            expect(file, c.data).toBe(c.file);
            expect(JSON.stringify(written, null, 2)).toBe(file);
        });
    });

    it('reports write failures with the Node error code', () => {
        const blocker = path.join(tmp, 'blocker');
        fs.writeFileSync(blocker, 'x');
        expect(() => writePreferences(blocker, {})).toThrow(/^(EEXIST|ENOTDIR)/);
    });
});
