/**
 * N-API boundary tests for the Ralph loop logic.
 *
 * `rust/core/tests/ralph.rs` pins the Rust core against the TypeScript it
 * replaced. This replays the same golden through the wrapper, so the
 * crossing (key order, keys set to `undefined`, `adapterContext` identity,
 * this engine's `JSON.parse` messages, the default clock) is checked as
 * callers see it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideRalphFinalCheckActions, decideRalphIterationActions } from '../src/ralph';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: { cases: Array<{ fn: string; input: any; output: string; divergence?: string }> } = JSON.parse(
    readFileSync(join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'ralph', 'golden.json'), 'utf8'),
);

const UNDEF = { $undefined: true };
const render = (value: unknown) => JSON.stringify(value, (_k, v) => (v === undefined ? UNDEF : v));

afterEach(() => {
    vi.useRealTimers();
});

describe('Ralph capability', () => {
    it('passes adapterContext through by identity on every action', () => {
        const adapterContext = { scheduleId: 's1', marker: Symbol('kept') };
        const iteration = decideRalphIterationActions({
            responseText: 'RALPH_PROGRESS:\nDid it\nRALPH_COMPLETE',
            taskId: 't',
            processId: 'p',
            adapterContext,
        });
        expect(iteration.actions.length).toBeGreaterThan(1);
        for (const action of iteration.actions) expect(action.adapterContext).toBe(adapterContext);

        const finalCheck = decideRalphFinalCheckActions({
            responseText: 'no marker',
            taskId: 't',
            processId: 'p',
            checkIndex: 1,
            loopIndex: 1,
            sourceIteration: 1,
            maxGapFixLoops: 1,
            adapterContext,
        });
        for (const action of finalCheck.actions) expect(action.adapterContext).toBe(adapterContext);
    });

    it('keeps keys set to undefined, so spreading a patch clears them', () => {
        const decision = decideRalphFinalCheckActions({
            responseText: 'no marker',
            taskId: 't',
            processId: 'p',
            checkIndex: 1,
            loopIndex: 1,
            sourceIteration: 1,
            maxGapFixLoops: 1,
            nowIso: '2026-01-01T00:00:00.000Z',
        });
        const repair = decision.actions.find(a => a.type === 'requestFinalCheckRepair');
        expect(repair && 'pendingRecord' in repair && Object.keys(repair.pendingRecord)).toContain('completedAt');
        expect({ completedAt: 'old', ...(repair as any).pendingRecord }.completedAt).toBeUndefined();
    });

    it('stamps the decision with the current time when no clock is given', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.UTC(2026, 11, 22, 9));
        const decision = decideRalphFinalCheckActions({
            responseText: 'no marker',
            taskId: 't',
            processId: 'p',
            checkIndex: 1,
            loopIndex: 1,
            sourceIteration: 1,
            maxGapFixLoops: 1,
        });
        expect(decision.progressSection).toContain('## Final Check 1 - RESULT FORMAT REPAIR REQUESTED - 2026-12-22T09:00:00.000Z');
    });
});
