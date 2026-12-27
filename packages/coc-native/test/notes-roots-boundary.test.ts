/**
 * N-API boundary test for notes roots and task roots.
 *
 * Replays `rust/core/tests/fixtures/notes_roots/golden.json` (recorded from
 * the pre-port `notes-root-resolver.ts`, `notes-roots-ops.ts` and
 * `task-root-resolver.ts`) through the TypeScript wrapper: the path-only
 * cases in both `path` flavours. The file system scenarios replay in Rust only
 * (`rust/core/tests/notes_roots.rs`).
 */

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import * as notesRoots from '../src/notes-roots';

/* eslint-disable @typescript-eslint/no-explicit-any */
const fixtures = path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'notes_roots');
const golden: any = JSON.parse(fs.readFileSync(path.join(fixtures, 'golden.json'), 'utf8'));

const hostFlavour = process.platform === 'win32' ? 'win32' : 'posix';
const platformOf = (flavour: string): NodeJS.Platform => (flavour === 'win32' ? 'win32' : 'linux');

function pure(record: any): unknown {
    const [a0, a1] = record.args;
    const platform = platformOf(record.flavour);
    switch (record.fn) {
        case 'resolveTaskRoot': return notesRoots.resolveTaskRoot(a0, platform);
        case 'resolveAllTaskRoots': return notesRoots.resolveAllTaskRoots(a0, a1, platform);
        case 'taskRootPathComparisonKey':
            // The wrapper keeps the TypeScript signature (host `path`, platform
            // only picks lowercasing); the other flavour goes to the binding.
            return record.flavour === hostFlavour
                ? notesRoots.taskRootPathComparisonKey(a0, a1)
                : notesRoots.loadNativeNotesRoots().taskRootPathComparisonKey(a0, a1 === 'win32', record.flavour === 'win32');
        case 'validateNotesRootPath': return notesRoots.validateNotesRootPath(a0) ?? null;
        case 'encodeRootPath': return notesRoots.encodeRootPath(a0);
        default: throw new Error(`unknown fn ${record.fn}`);
    }
}

describe('notes roots: path-only golden', () => {
    it('matches every recorded case in both flavours', () => {
        expect(golden.pure.length).toBeGreaterThan(300);
        for (const record of golden.pure) {
            expect(pure(record), `${record.fn} ${record.flavour} ${JSON.stringify(record.args)}`).toEqual(record.result);
        }
    });
});
