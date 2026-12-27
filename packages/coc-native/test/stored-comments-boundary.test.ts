/**
 * N-API boundary tests for the stored task and diff comments
 * (`src/stored-comments.ts`); `rust/core/tests/task_comments.rs` pins the
 * Rust core. New comments get real ids and times here.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NativeDatabase } from '../src/sqlite';
import { hashDiffContext, isValidWorkspaceId } from '../src/stored-comments';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'task_comments', 'golden.json'), 'utf8'));

describe('task and diff comments (through the wrapper)', () => {
    let db: NativeDatabase;
    beforeEach(() => { db = new NativeDatabase(':memory:'); });
    afterEach(() => { db.close(); });

    it('checks ids and hashes diffs', () => {
        for (const c of golden.workspaceId) expect(isValidWorkspaceId(c.input), c.input).toBe(c.output);
        for (const c of golden.diffHash) expect(hashDiffContext(c.input)).toBe(c.output);
    });
});
