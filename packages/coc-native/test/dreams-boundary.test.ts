/**
 * N-API boundary tests for coc's dreams.
 *
 * `rust/core/tests/dreams.rs` pins the Rust core against the TypeScript it
 * replaced. This replays the same golden through the wrapper, so the
 * crossing is checked as callers see it: store answers and errors
 * (`DreamCandidatePrefilterError` with its reasons), the stored lists' JSON
 * text (key order included), and the idle check. Whole runs are in
 * `dream-run-boundary.test.ts`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DreamCandidatePrefilterError, DreamStore } from '../src/dreams';
import { NativeDatabase } from '../src/sqlite';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    readFileSync(join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'dreams', 'golden.json'), 'utf8'),
);

/** JSON round trip: drops `undefined` fields the way the golden's writer did. */
const json = (value: unknown): unknown => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

/** Compared as JSON text, so key order counts. */
const text = (value: unknown): string => JSON.stringify(json(value));

describe('DreamStore', () => {
    for (const scenario of golden.store) {
        it(`replays "${scenario.name}"`, async () => {
            const db = new NativeDatabase(':memory:');
            try {
                const store = new DreamStore({ db });
                const rows = db.prepare("SELECT workspace_id, id, json FROM documents WHERE collection = 'dreams' ORDER BY workspace_id, id");
                for (const [index, step] of scenario.steps.entries()) {
                    const what = `${scenario.name} #${index} ${step.op}`;
                    if (step.op === 'seed') {
                        db.prepare("INSERT OR REPLACE INTO documents (collection, workspace_id, id, json, updated_at) VALUES ('dreams', ?, ?, ?, 0)")
                            .run(step.workspaceId, step.id, step.json);
                        continue;
                    }
                    store.setClockForTesting(step.nowMs, step.suffixes);
                    let result: unknown;
                    let error: any;
                    try {
                        result = await (store as any)[step.op](...step.args);
                    } catch (e) {
                        error = e;
                    }
                    if (step.error) {
                        expect(error?.message, what).toBe(step.error.message);
                        if (step.error.reasons) {
                            expect(error, what).toBeInstanceOf(DreamCandidatePrefilterError);
                            expect(error.reasons, what).toEqual(step.error.reasons);
                        } else {
                            expect(error, what).not.toBeInstanceOf(DreamCandidatePrefilterError);
                        }
                    } else {
                        expect(error, what).toBeUndefined();
                        expect(text(result), what).toBe(text(step.result));
                    }
                    const actualRows = (rows.all() as any[]).map(row => [row.workspace_id, row.id, row.json]);
                    const expectedRows = step.rows.map((row: any) => [row.workspace_id, row.id, row.json]);
                    expect(actualRows, `${what} rows`).toEqual(expectedRows);
                }
            } finally {
                db.close();
            }
        });
    }

    it('reports run changes to the hook and swallows its errors', async () => {
        const db = new NativeDatabase(':memory:');
        try {
            const seen: string[] = [];
            const store = new DreamStore({
                db,
                onRunChanged: run => {
                    seen.push(run.status);
                    throw new Error('hook failed');
                },
            });
            const run = await store.createRun({ workspaceId: 'ws', trigger: 'manual' });
            await store.completeRun('ws', run.id, { sourceRanges: [] });
            await expect(store.failRun('ws', run.id, { error: 'late' })).rejects.toThrow(/only running dream runs/);
            expect(seen).toEqual(['running', 'completed']);
            expect(run.id).toMatch(/^dream-run-\d+-[0-9a-z]{6}$/);
            expect(Date.parse(run.startedAt)).not.toBeNaN();
        } finally {
            db.close();
        }
    });
});
