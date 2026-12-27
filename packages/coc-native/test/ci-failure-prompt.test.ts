/**
 * buildCiFailurePrompt / buildBranchDeliveryContract Tests
 *
 * Locks the AC-03 "fix on the existing branch" contract into the auto-fix prompt:
 * the agent must stay on the PR's existing branch and push there, and must NOT
 * create a new PR, switch branches, hard-reset, or commit to `main`. Also covers
 * the existing prompt content (PR number, failing-check names + URLs) so the
 * additive contract does not regress AC-02's injected context.
 */

import { describe, it, expect } from 'vitest';
import { buildCiFixPrompt as buildCiFailurePrompt, buildConflictRepairPrompt } from '../src/shared-helpers';

describe('buildBranchDeliveryContract (AC-03)', () => {
    describe('conflict repair contract', () => {
        it('binds isolated existing-PR repair, preserved intent, validation and ambiguity escalation', () => {
            const prompt = buildConflictRepairPrompt({ prNumber: 42, prKey: 'github:host:example/repo:42',
                headRef: 'feature', headSha: 'head', baseRef: 'main', baseSha: 'base' });
            for (const required of ['isolated PR worktree', 'existing PR branch', 'commit history', "both sides' intended behavior",
                'No blind ours/theirs', 'weakened coverage', 'unrelated commits', 'ambiguous', 'before pushing',
                'targeted tests/build', 'push normally', 'submission workflow', 'approvals', 'fresh CI',
                'a newer target-branch commit alone is not a reason to stop', 'If the conflict is already gone',
                'Merge the latest commit from the named target branch', 'still attempt the normal push']) {
                expect(prompt).toContain(required);
            }
            expect(prompt).toContain('Stop if the PR identity, PR head, target branch name or permissions changed');
            expect(prompt).not.toContain('Stop if identity, head, base or permissions changed');
            expect(prompt).toContain('head: head');
            expect(prompt).toContain('tip when the conflict was detected: base');
        });
    });
});

describe('buildCiFailurePrompt', () => {
    it('names the PR and each failing check with its details URL', () => {
        const prompt = buildCiFailurePrompt(42, [
            { name: 'build', detailsUrl: 'https://ci/build' },
            { name: 'lint', detailsUrl: 'https://ci/lint' },
        ]);
        expect(prompt).toContain('#42');
        expect(prompt).toContain('build');
        expect(prompt).toContain('https://ci/build');
        expect(prompt).toContain('lint');
        expect(prompt).toContain('https://ci/lint');
    });

    it('embeds the full delivery contract', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'build' }]);
        expect(prompt).toMatch(/Do NOT create a new pull request/i);
        expect(prompt).toContain('git checkout');
        expect(prompt).toContain('git switch');
        expect(prompt).toContain('git reset --hard');
        expect(prompt).toMatch(/Do NOT commit to `main`/i);
    });

    it('threads the branch name through into the contract', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'build' }], 'ralph/ci-fix');
        expect(prompt).toContain('`ralph/ci-fix`');
    });

    it('still renders with no failing checks', () => {
        const prompt = buildCiFailurePrompt(7, []);
        expect(prompt).toContain('(no check details available)');
        // contract is present even when checks are unavailable
        expect(prompt).toContain('git reset --hard');
    });

    it('injects a truncated log excerpt as a fenced block when provided (AC-02)', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'build' }], undefined, 'error: boom\nstack frame');
        expect(prompt).toContain('Recent failure log excerpt');
        expect(prompt).toContain('error: boom');
        expect(prompt).toContain('stack frame');
        // fenced as a code block
        expect(prompt).toMatch(/```text\nerror: boom\nstack frame\n```/);
        // still binds the delivery contract after the excerpt
        expect(prompt).toContain('git reset --hard');
    });

    it('asks for every listed failure to be fixed in one push, re-running only the failing tests', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'ci' }, { name: 'coc-serve-smoke' }]);
        expect(prompt).toContain('Failing checks (2):\n- ci\n- coc-serve-smoke');
        expect(prompt).toContain('Fix every listed failure in ONE push');
        expect(prompt).toContain('Read the logs of EACH failing job');
        expect(prompt).toContain('Re-run only the failing tests/steps locally');
        expect(prompt).toContain('Do not push until every listed failure is either fixed or shown to be unrelated');
    });

    it('lists cancelled and still-running checks of the head when given', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'ci' }], undefined, undefined, {
            cancelledChecks: [{ name: 'coc-test (windows, 2)', detailsUrl: 'https://ci/w2' }],
            pendingChecks: [{ name: 'coc-serve-smoke' }],
        });
        expect(prompt).toMatch(/Cancelled checks[^\n]*\n- coc-test \(windows, 2\) — https:\/\/ci\/w2/);
        expect(prompt).toMatch(/Still running[^\n]*\n- coc-serve-smoke/);
        const plain = buildCiFailurePrompt(7, [{ name: 'ci' }]);
        expect(plain).not.toContain('Cancelled checks');
        expect(plain).not.toContain('Still running');
    });

    it('omits the excerpt block when no log excerpt is supplied', () => {
        const prompt = buildCiFailurePrompt(7, [{ name: 'build' }]);
        expect(prompt).not.toContain('Recent failure log excerpt');
        expect(prompt).not.toContain('```');
    });
});

describe('repair turns end after the push', () => {
    const ciPrompt = buildCiFailurePrompt(7, [{ name: 'build' }]);
    const conflictPrompt = buildConflictRepairPrompt({ prNumber: 7, prKey: 'k', headRef: 'f', headSha: 'h', baseRef: 'main', baseSha: 'b' });

    it.each([['CI', ciPrompt], ['conflict', conflictPrompt]])('%s prompt: check the push once, then end without waiting for CI', (_name, prompt) => {
        expect(prompt).toContain('check once that the push arrived');
        expect(prompt).toContain('end the turn');
        expect(prompt).toMatch(/Do NOT sleep, poll or wait for CI/);
        expect(prompt).toContain('CoC wakes this thread again if a check fails');
    });

    it('CI prompt: only the newest commit\'s run is acted on, and only this PR\'s failures', () => {
        expect(ciPrompt).toContain('failing run is for the PR\'s newest commit');
        expect(ciPrompt).toMatch(/older commit, say so and end the turn/);
        expect(ciPrompt).toMatch(/Never run `gh run rerun` on a run that is not for the PR's newest commit/);
        expect(ciPrompt).toMatch(/also fails on `main`, or a package server is broken\), say so and end the turn/);
        expect(ciPrompt).toContain('verify the PR identity and head before editing and pushing');
        expect(ciPrompt).not.toContain('Stop if identity, head, base or permissions changed');
    });
});
