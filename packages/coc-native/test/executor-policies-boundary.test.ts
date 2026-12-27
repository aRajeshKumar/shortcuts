/**
 * N-API boundary tests for the executors' policies.
 *
 * `rust/core/tests/executor_policies.rs` pins the Rust core against the
 * TypeScript it replaced (coc `server/executors/{tool-call-ledger,
 * chat-image-policy,chat-turn-policy-resolver,llm-tool-approval-gate}.ts`).
 * This replays the tool-call ledger part of the same golden through the
 * `executor-policies` wrapper, so the timeline slimming and JSON shapes are
 * checked too.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as policies from '../src/executor-policies';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'executor_policies', 'golden.json'), 'utf8'),
);

describe('tool-call ledger', () => {
    it('lists what the TypeScript listed', async () => {
        for (const c of golden.ledger) {
            const ledger = policies.createToolCallLedger({
                getLiveTimeline: () => c.live,
                getStoredTurns: async () => (c.stored ?? []).map((timeline: unknown) => ({ timeline })),
            });
            const entries = await ledger.list({ excludeId: c.excludeId ?? undefined, scope: c.stored ? 'any' : 'current' });
            // Callers stringify entries, so key order counts.
            expect(JSON.stringify(entries)).toBe(JSON.stringify(c.out));
        }
    });

    it('does not read stored turns for the current scope', async () => {
        let reads = 0;
        const ledger = policies.createToolCallLedger({
            getLiveTimeline: () => undefined,
            getStoredTurns: async () => { reads++; return []; },
        });
        expect(await ledger.list({ scope: 'current' })).toEqual([]);
        expect(reads).toBe(0);
    });
});
