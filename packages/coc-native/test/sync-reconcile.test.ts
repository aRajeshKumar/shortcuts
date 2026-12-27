/**
 * Sync Reconcile Primitive Tests
 *
 * Moved from packages/coc with the kernels it covers; parity with the
 * TypeScript they replaced is pinned by `rust/core/tests/sync_reconcile.rs`.
 *
 * Covers the detection layer the initial-reconcile phase is built on: marker
 * location/round-trip, the "collapse to null" tolerance rules, unrelated-history
 * error matching, the reconcile predicate, and the notes-tree emptiness walk.
 *
 * Then the merge itself: the union-merge planner's outcome rules, and the apply
 * layer that reads the two trees, synthesizes conflict blobs, and writes the
 * merged tree back out without ever deleting a file.
 */

import { describe, it, expect } from 'vitest';
import {
    planSyncUnionMerge as planUnionMerge, syncResolutionCommitMessage as resolutionCommitMessage,
    syncResolutionStrategyLabel as resolutionStrategyLabel, type NativeSyncMergeOutcome as MergeOutcome,
} from '../src/notes-sync';

// ── Resolution commit message + labels ───────────────────────────────────────

describe('resolutionStrategyLabel', () => {
    it('phrases each strategy, marking the lossy one plainly', () => {
        expect(resolutionStrategyLabel('ai')).toBe('combined (AI)');
        expect(resolutionStrategyLabel('simple')).toBe('combined (textual)');
        expect(resolutionStrategyLabel('keptRemoteFallback')).toBe("kept remote copy, this device's edit dropped");
    });
});

describe('resolutionCommitMessage', () => {
    it('enumerates each resolved file and its strategy in the body', () => {
        const msg = resolutionCommitMessage([
            { path: 'a.md', strategy: 'ai' },
            { path: 'b.md', strategy: 'keptRemoteFallback' },
        ]);
        expect(msg).toContain('Sync: resolved 2 conflicted notes');
        expect(msg).toContain('- a.md — combined (AI)');
        expect(msg).toContain("- b.md — kept remote copy, this device's edit dropped");
    });

    it('says "note" for a single file', () => {
        const msg = resolutionCommitMessage([{ path: 'a.md', strategy: 'simple' }]);
        expect(msg.split('\n')[0]).toBe('Sync: resolved 1 conflicted note');
    });

    it('is a bare subject with no body for an empty list', () => {
        expect(resolutionCommitMessage([])).toBe('Sync: resolved 0 conflicted notes');
    });
});

// ── planUnionMerge ───────────────────────────────────────────────────────────

describe('planUnionMerge', () => {
    const tree = (files: Record<string, string | Buffer>): Map<string, Buffer> =>
        new Map(Object.entries(files).map(([p, c]) => [p, Buffer.isBuffer(c) ? c : Buffer.from(c)]));

    const outcomeOf = (plan: ReturnType<typeof planUnionMerge>, p: string): MergeOutcome | undefined =>
        plan.entries.find(e => e.path === p)?.outcome;

    const PNG_A = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    const PNG_B = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]);

    it('adds a local-only file', () => {
        const plan = planUnionMerge(tree({ 'a.md': 'A' }), tree({}));
        expect(outcomeOf(plan, 'a.md')).toBe('addedFromLocal');
    });

    it('keeps a remote-only file — the mirror-delete bug this fixes', () => {
        const plan = planUnionMerge(tree({}), tree({ 'd.md': 'D' }));
        expect(outcomeOf(plan, 'd.md')).toBe('keptFromRemote');
    });

    it('treats byte-identical files as a no-op', () => {
        const plan = planUnionMerge(tree({ 'a.md': 'same' }), tree({ 'a.md': 'same' }));
        expect(outcomeOf(plan, 'a.md')).toBe('identical');
        expect(plan.combined).toEqual([]);
    });

    it('marks differing text on both sides for combining', () => {
        const plan = planUnionMerge(tree({ 'b.md': 'mine' }), tree({ 'b.md': 'theirs' }));
        expect(outcomeOf(plan, 'b.md')).toBe('combined');
        expect(plan.combined).toEqual(['b.md']);
    });

    it('never deletes: every path from either side survives the plan', () => {
        const plan = planUnionMerge(
            tree({ 'a.md': 'A', 'b.md': 'B-local', 'c.md': 'C' }),
            tree({ 'b.md': 'B-remote', 'd.md': 'D', 'e.md': 'E' }),
        );
        expect(plan.entries.map(e => e.path)).toEqual(['a.md', 'b.md', 'c.md', 'd.md', 'e.md']);
    });

    it('produces the north-star demo counts', () => {
        // Local A, B (edited), C  ×  remote B (different), D, E → 5 notes, B combined.
        const plan = planUnionMerge(
            tree({ 'a.md': 'A', 'b.md': 'B-local', 'c.md': 'C' }),
            tree({ 'b.md': 'B-remote', 'd.md': 'D', 'e.md': 'E' }),
        );
        expect(plan.counts).toEqual({
            'identical': 0,
            'addedFromLocal': 2,
            'keptFromRemote': 2,
            'combined': 1,
            'keptBothBinary': 0,
        });
        expect(plan.combined).toEqual(['b.md']);
        expect(plan.flagged).toEqual([]);
    });

    it('keeps both sides of a differing binary and flags it for review', () => {
        const plan = planUnionMerge(tree({ 'img.png': PNG_A }), tree({ 'img.png': PNG_B }));
        const entry = plan.entries.find(e => e.path === 'img.png');
        expect(entry?.outcome).toBe('keptBothBinary');
        // Remote keeps the original path; local is parked beside it.
        expect(entry?.localVariantPath).toBe('img.local.png');
        expect(plan.flagged).toEqual(['img.png']);
    });

    it('does not send a binary collision to the text conflict resolver', () => {
        const plan = planUnionMerge(tree({ 'img.png': PNG_A }), tree({ 'img.png': PNG_B }));
        expect(plan.combined).toEqual([]);
    });

    it('treats identical binaries as a no-op rather than keeping both', () => {
        const plan = planUnionMerge(tree({ 'img.png': PNG_A }), tree({ 'img.png': PNG_A }));
        expect(outcomeOf(plan, 'img.png')).toBe('identical');
        expect(plan.flagged).toEqual([]);
    });

    it('keeps both when only one side is binary', () => {
        const plan = planUnionMerge(tree({ 'note.md': 'text' }), tree({ 'note.md': PNG_A }));
        expect(outcomeOf(plan, 'note.md')).toBe('keptBothBinary');
    });

    it('dodges a real remote file when naming a binary variant', () => {
        const plan = planUnionMerge(
            tree({ 'img.png': PNG_A }),
            tree({ 'img.png': PNG_B, 'img.local.png': Buffer.from([0x01, 0x00]) }),
        );
        const entry = plan.entries.find(e => e.path === 'img.png');
        expect(entry?.localVariantPath).toBe('img.local-2.png');
        // ...and the pre-existing remote file is itself preserved, not clobbered.
        expect(outcomeOf(plan, 'img.local.png')).toBe('keptFromRemote');
    });

    it('gives two binary collisions distinct variant paths', () => {
        const plan = planUnionMerge(
            tree({ 'x/img.png': PNG_A, 'y/img.png': PNG_A }),
            tree({ 'x/img.png': PNG_B, 'y/img.png': PNG_B }),
        );
        const variants = plan.entries.filter(e => e.localVariantPath).map(e => e.localVariantPath);
        expect(variants).toEqual(['x/img.local.png', 'y/img.local.png']);
        expect(new Set(variants).size).toBe(2);
    });

    it('counts add up to the total number of paths', () => {
        const plan = planUnionMerge(
            tree({ 'a.md': 'A', 'same.md': 'S', 'b.md': 'mine', 'img.png': PNG_A }),
            tree({ 'same.md': 'S', 'b.md': 'theirs', 'img.png': PNG_B, 'd.md': 'D' }),
        );
        const total = Object.values(plan.counts).reduce((a, b) => a + b, 0);
        expect(total).toBe(plan.entries.length);
        expect(total).toBe(5);
    });

    it('is empty for two empty trees', () => {
        const plan = planUnionMerge(tree({}), tree({}));
        expect(plan.entries).toEqual([]);
        expect(plan.combined).toEqual([]);
        expect(plan.flagged).toEqual([]);
    });

    it('sorts entries so the same trees always plan the same way', () => {
        const plan = planUnionMerge(tree({ 'z.md': 'Z', 'a.md': 'A' }), tree({ 'm.md': 'M' }));
        expect(plan.entries.map(e => e.path)).toEqual(['a.md', 'm.md', 'z.md']);
    });

    it('is idempotent: re-planning an applied merge is a pure no-op', () => {
        // A reconcile that died before writing its marker re-runs against the tree
        // it already merged; nothing may be combined or flagged a second time.
        const merged = tree({ 'a.md': 'A', 'b.md': 'B-combined', 'c.md': 'C', 'd.md': 'D', 'e.md': 'E' });
        const plan = planUnionMerge(merged, merged);
        expect(plan.counts.identical).toBe(5);
        expect(plan.combined).toEqual([]);
        expect(plan.flagged).toEqual([]);
    });
});
