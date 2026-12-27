/**
 * N-API boundary tests for the executors' decisions.
 *
 * `rust/core/tests/executor_decisions.rs` pins the Rust core against the
 * TypeScript it replaced (coc `server/executors/{conversation-handoff,
 * prompt-builder,skill-config-resolver}.ts`). This replays the handoff part of
 * the same golden through the `executor-decisions` wrapper, so the turn
 * slimming is checked too.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as decisions from '../src/executor-decisions';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'executor_decisions', 'golden.json'), 'utf8'),
);

describe('conversation handoff', () => {
    it('renders what the TypeScript rendered', () => {
        for (const c of golden.handoff) {
            const input = { ...c.input };
            // Full turns cross: the wrapper slims them.
            expect(decisions.buildConversationHandoff(input) ?? null).toBe(c.out);
        }
    });
});
