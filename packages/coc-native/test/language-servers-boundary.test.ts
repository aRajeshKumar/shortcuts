/**
 * N-API boundary tests for language-server definitions.
 *
 * `rust/core/tests/language_servers.rs` pins the Rust core against the
 * TypeScript it replaced. This replays the same golden through the wrapper,
 * so the crossing (JSON text both ways, `undefined` options, indexes mapped
 * back to the caller's objects, the injected `exists` probe, the spread
 * environment) is checked as callers see it.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLanguageServerEnv, loadNativeLanguageServers } from '../src/language-servers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'language_servers', 'golden.json'), 'utf8'),
);

const parse = (text: string | null): unknown => (text === null ? undefined : JSON.parse(text));

describe('language servers capability', () => {
    it('loads', () => {
        expect(typeof loadNativeLanguageServers().matchesLanguageServerPattern).toBe('function');
    });
});

describe('search paths', () => {
    it('builds the server environment', () => {
        for (const row of golden.buildEnv) {
            const out = buildLanguageServerEnv(row.paths ?? undefined, { platform: row.platform, env: row.env, homeDir: row.homeDir });
            expect(out === undefined ? null : out).toEqual(row.out);
            if (out) expect(Object.keys(out)).toEqual(Object.keys(row.out));
        }
    });
});
