/**
 * Tests for a thread row's PR chip: the CI line it shows, and loading the
 * PR's state and checks through the repo whose remote is the PR's.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const getForOrigin = vi.fn();
const getChecksForOrigin = vi.fn();
vi.mock('../../../../src/react/repos/cloneRegistry', () => ({
    getCocClientForWorkspace: () => ({ pullRequests: { getForOrigin, getChecksForOrigin } }),
}));
vi.mock('../../../../src/react/contexts/ReposContext', () => ({
    useReposOptional: () => ({ repos: [{ workspace: { id: 'ws1', remoteUrl: 'https://github.com/o/r.git' }, gitInfo: { remoteUrl: 'https://github.com/o/r.git' } }] }),
}));

import { ThreadPrChip, ThreadPrList, ThreadPrSummary, ciLabel, prRepoLabel, splitMergedPrs, threadPrStatus, type ThreadPrEntry } from '../../../../src/react/features/projects-shell/ThreadPrChip';
import { ThreadOutputsBar } from '../../../../src/react/features/projects-shell/ThreadList';
import { clearLinkChipCache } from '../../../../src/react/shared/link-chips/linkChipData';

const summary = (over: Partial<Record<string, number>>) => ({ total: 0, passing: 0, failing: 0, pending: 0, skipped: 0, warning: 0, cancelled: 0, unknown: 0, ...over });

describe('ciLabel', () => {
    it('puts failures first, then running, then passing', () => {
        expect(ciLabel(summary({ total: 3, failing: 1, pending: 1, passing: 1 }))).toEqual({ text: '1 check failing', tone: 'fail' });
        expect(ciLabel(summary({ total: 3, failing: 2, passing: 1 }))?.text).toBe('2 checks failing');
        expect(ciLabel(summary({ total: 2, pending: 1, passing: 1 }))).toEqual({ text: 'Checks running', tone: 'running' });
        expect(ciLabel(summary({ total: 2, passing: 2 }))).toEqual({ text: 'Checks passing', tone: 'pass' });
    });

    it('shows nothing without checks, or with only skipped ones', () => {
        expect(ciLabel(null)).toBeNull();
        expect(ciLabel(summary({}))).toBeNull();
        expect(ciLabel(summary({ total: 1, skipped: 1 }))).toBeNull();
    });
});

describe('ThreadPrChip', () => {
    beforeEach(() => {
        clearLinkChipCache();
        getForOrigin.mockReset();
        getChecksForOrigin.mockReset();
    });

    it.each(['open', 'draft'])('shows conflicts instead of passing checks for a %s PR', async status => {
        getForOrigin.mockResolvedValue({ id: '9', number: 9, title: 'Fix it', status, url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main', mergeability: { state: 'conflicting' } });
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'security', status: 'success', source: 'github-checks' }] });
        render(<ThreadPrChip pr={{ workspaceId: 'ws1', number: '9' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-ci')).toHaveTextContent('Merge conflicts'));
        expect(screen.getByTestId('projects-thread-pr-ci')).toHaveAttribute('data-tone', 'fail');
        expect(screen.getByTestId('projects-thread-pr')).not.toHaveTextContent('Checks passing');
        fireEvent.mouseEnter(screen.getByTestId('pr-hover-trigger'));
        await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(screen.getByTestId('pr-card-ci')).toHaveTextContent('Checks passing');
    });

    it('counts conflicts as failing in the header summary and shows them in its rows', async () => {
        getForOrigin.mockImplementation(async (_origin: string, number: string) => ({
            id: number, number: Number(number), title: `PR ${number}`, status: 'open',
            url: `https://github.com/o/r/pull/${number}`, sourceBranch: 'a', targetBranch: 'main',
            mergeability: { state: number === '9' ? 'conflicting' : 'mergeable' },
        }));
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'security', status: 'success', source: 'github-checks' }] });
        render(<ThreadPrSummary prs={['9', '10'].map(number => ({ key: number, ref: { workspaceId: 'ws1', number } }))} />);
        await screen.findByText('1 failing');
        fireEvent.mouseEnter(screen.getByTestId('projects-thread-pr-summary-hover'));
        const rows = await screen.findAllByTestId('projects-thread-pr-summary-row');
        expect(rows[0]).toHaveTextContent('Merge conflicts');
        expect(rows[1]).toHaveTextContent('Checks passing');
    });

    it('loads a bound PR\'s state and CI by workspace and number', async () => {
        getForOrigin.mockResolvedValue({ id: '9', number: 9, title: 'Fix it', status: 'open', url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main' });
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'ci', status: 'running', source: 'github-checks' }] });
        render(<ThreadPrChip pr={{ workspaceId: 'ws1', number: '9' }} />);
        await waitFor(() => expect(screen.getByRole('img', { name: 'Checks running' })).toBe(screen.getByTestId('projects-thread-pr-ci')));
        expect(screen.getByTestId('projects-thread-pr-ci').textContent).toBe('');
        const chip = screen.getByTestId('projects-thread-pr');
        expect(chip.getAttribute('data-state')).toBe('open');
        expect(chip.getAttribute('href')).toBe('https://github.com/o/r/pull/9');
        expect(getForOrigin).toHaveBeenCalledWith(expect.any(String), '9', { workspaceId: 'ws1' });
    });

    it('shares the list PR read and checks with an open thread, including a bound PR', async () => {
        getForOrigin.mockResolvedValue({ id: '9', number: 9, title: 'Fix it', status: 'open', url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main' });
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'ci', status: 'running', source: 'github-checks' }] });
        render(<>
            <ThreadPrList prs={[{ key: 'row', ref: { url: 'https://github.com/o/r/pull/9', name: 'r' } }]} />
            <ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done', boundPrs: [{ workspaceId: 'ws1', number: '9' }] }} />
        </>);
        await waitFor(() => expect(screen.getAllByTestId('projects-thread-pr-ci').map(chip => chip.getAttribute('aria-label'))).toEqual(['Checks running', 'Checks running']));
        expect(screen.getAllByTestId('projects-thread-pr').map(chip => chip.getAttribute('href'))).toEqual([
            'https://github.com/o/r/pull/9', 'https://github.com/o/r/pull/9',
        ]);
        expect(getForOrigin).toHaveBeenCalledTimes(1);
        expect(getChecksForOrigin).toHaveBeenCalledTimes(1);
    });

    it('summarizes several PRs with their CI trouble and lists titles', async () => {
        getForOrigin.mockImplementation(async (_ws: string, number: string) => ({ id: number, number: Number(number), title: `Title ${number}`, status: 'open', url: `https://github.com/o/r/pull/${number}`, sourceBranch: 'a', targetBranch: 'main' }));
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'ci', status: 'failure', source: 'github-checks' }] });
        render(<ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done', boundPrs: [{ workspaceId: 'ws1', number: '9' }, { workspaceId: 'ws1', number: '10' }] }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-summary').textContent).toBe('2 open2 failing▾'));
        fireEvent.click(screen.getByTestId('projects-thread-pr-summary'));
        expect(screen.getAllByTestId('projects-thread-pr-summary-row').map(row => row.textContent)).toEqual([
            expect.stringContaining('#9Title 9'), expect.stringContaining('#10Title 10'),
        ]);
    });

    it('hides CI once the PR is merged', async () => {
        const mergedAt = new Date(Date.now() - 2 * 60_000).toISOString();
        getForOrigin.mockResolvedValue({ id: '9', number: 9, title: 'Fix it', status: 'merged', url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main', mergedAt });
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'ci', status: 'failure', source: 'github-checks' }] });
        render(<ThreadPrChip pr={{ workspaceId: 'ws1', number: '9' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr').getAttribute('data-state')).toBe('merged'));
        expect(screen.queryByTestId('projects-thread-pr-ci')).toBeNull();
        fireEvent.mouseEnter(screen.getByTestId('pr-hover-trigger'));
        expect(await screen.findByTestId('pr-card-merged-at')).toHaveTextContent('2m ago');
    });

    it('reads a PR of an unregistered repo by the repo\'s URL', async () => {
        getForOrigin.mockResolvedValue({ id: '3', number: 3, title: 'Elsewhere', status: 'open', url: 'https://github.com/other/repo/pull/3', sourceBranch: 'a', targetBranch: 'main' });
        getChecksForOrigin.mockResolvedValue({ checks: [] });
        render(<ThreadPrChip pr={{ url: 'https://github.com/other/repo/pull/3', name: 'other' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr').getAttribute('data-state')).toBe('open'));
        expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('live');
        expect(getForOrigin).toHaveBeenCalledWith('gh_other_repo', '3', { workspaceId: 'https://github.com/other/repo' });
    });

    it('stays a plain link when an unregistered repo cannot be read', async () => {
        getForOrigin.mockRejectedValue(new Error('Repo not found'));
        render(<ThreadPrChip pr={{ url: 'https://github.com/other/repo/pull/3', name: 'other' }} />);
        const chip = screen.getByTestId('projects-thread-pr');
        await waitFor(() => expect(chip.textContent).toBe('#3Unknown'));
        expect(chip.getAttribute('data-state')).toBe('');
        expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('unknown');
        expect(chip.getAttribute('aria-label')).toBe('other #3 · Unknown (live status unavailable)');
    });

    it('shows a sandbox PR\'s stored state when live detail is unavailable', async () => {
        getForOrigin.mockRejectedValue(new Error('Repo not found'));
        render(<ThreadPrChip pr={{ url: 'https://github.com/other/repo/pull/4', name: 'other', state: 'merged' }} />);
        const chip = screen.getByTestId('projects-thread-pr');
        expect(chip.getAttribute('data-state')).toBe('merged');
        await waitFor(() => expect(chip.getAttribute('aria-label')).toBe('other #4 · Merged (last reported, live status unavailable)'));
        const pill = screen.getByTestId('projects-thread-pr-state');
        expect(pill.textContent).toBe('Merged');
        expect(pill.getAttribute('data-source')).toBe('stored');
        expect(screen.queryByTestId('projects-thread-pr-ci')).toBeNull();
    });
});

describe('threadPrStatus', () => {
    const ready = (state: 'open' | 'merged' | 'closed') => ({ status: 'ready' as const, value: { title: 't', state, checks: null } });

    it('prefers the live state over the stored one', () => {
        expect(threadPrStatus(ready('merged'), 'open')).toEqual({ state: 'merged', source: 'live', label: 'Merged' });
        expect(threadPrStatus(ready('closed'))).toEqual({ state: 'closed', source: 'live', label: 'Closed' });
    });

    it('falls back to the stored state, saying it is not live', () => {
        expect(threadPrStatus({ status: 'loading' }, 'open')).toMatchObject({ state: 'open', source: 'stored', label: 'Open', note: 'last reported, checking live status' });
        expect(threadPrStatus({ status: 'error' }, 'open')).toMatchObject({ source: 'stored', note: 'last reported, live status unavailable' });
        expect(threadPrStatus(null, 'merged')).toMatchObject({ source: 'stored', label: 'Merged' });
    });

    it('says Checking… while loading and Unknown when nothing is known', () => {
        expect(threadPrStatus({ status: 'loading' })).toMatchObject({ state: null, source: 'checking', label: 'Checking…' });
        expect(threadPrStatus({ status: 'error' })).toMatchObject({ state: null, source: 'unknown', label: 'Unknown' });
        expect(threadPrStatus(null)).toMatchObject({ state: null, source: 'unknown', label: 'Unknown' });
    });
});

describe('ThreadPrChip state pill', () => {
    const detail = (status: string) => ({ id: '9', number: 9, title: 'Fix it', status, url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main' });

    beforeEach(() => {
        clearLinkChipCache();
        getForOrigin.mockReset();
        getChecksForOrigin.mockReset().mockResolvedValue({ checks: [] });
    });
    afterEach(() => { vi.useRealTimers(); });

    it.each([['merged', 'Merged'], ['closed', 'Closed']])('moves from Open to %s on the next minute refresh', async (status, label) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        getForOrigin.mockResolvedValueOnce(detail('open')).mockResolvedValue(detail(status));
        render(<ThreadPrChip pr={{ url: 'https://github.com/o/r/pull/9', name: 'r', state: 'open' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('live'));
        expect(screen.getByTestId('projects-thread-pr-state').textContent).toBe('Open');

        await act(async () => { vi.advanceTimersByTime(61_000); });
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-state').textContent).toBe(label));
        expect(screen.getByTestId('projects-thread-pr').getAttribute('data-state')).toBe(status);
        expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('live');
    });

    it('says Checking… while a bound PR loads, then its state', async () => {
        let resolve!: (value: unknown) => void;
        getForOrigin.mockReturnValue(new Promise(r => { resolve = r; }));
        render(<ThreadPrChip pr={{ workspaceId: 'ws1', number: '9' }} />);
        expect(screen.getByTestId('projects-thread-pr-state').textContent).toBe('Checking…');
        expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('checking');
        await act(async () => { resolve(detail('merged')); });
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-state').textContent).toBe('Merged'));
    });

    it('says Unknown when the live read fails and nothing is stored', async () => {
        getForOrigin.mockRejectedValue(new Error('offline'));
        render(<ThreadPrChip pr={{ workspaceId: 'ws1', number: '9' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('unknown'));
        expect(screen.getByTestId('projects-thread-pr-state').textContent).toBe('Unknown');
        expect(screen.getByTestId('projects-thread-pr').getAttribute('aria-label')).toBe('#9 · Unknown (live status unavailable)');
    });

    it('keeps the stored state, marked as last reported, when the live read fails', async () => {
        getForOrigin.mockRejectedValue(new Error('offline'));
        render(<ThreadPrChip pr={{ url: 'https://github.com/o/r/pull/9', name: 'r', state: 'open' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr').getAttribute('aria-label')).toBe('r #9 · Open (last reported, live status unavailable)'));
        expect(screen.getByTestId('projects-thread-pr-state').getAttribute('data-source')).toBe('stored');
    });
});

describe('ThreadPrChip hover card', () => {
    beforeEach(() => {
        clearLinkChipCache();
        getForOrigin.mockReset();
        getChecksForOrigin.mockReset();
    });

    it('shows title, repo, author, age, diff size, files, state and CI on hover', async () => {
        getForOrigin.mockResolvedValue({
            id: '9', number: 9, title: 'Fix the thing', status: 'open', url: 'https://github.com/o/r/pull/9', sourceBranch: 'a', targetBranch: 'main',
            createdAt: new Date(Date.now() - 16 * 60_000).toISOString(),
            author: { id: 1, displayName: 'octocat', avatarUrl: 'https://example.com/a.png' },
            diffStats: { additions: 971, deletions: 2611, changedFiles: 67 },
        });
        getChecksForOrigin.mockResolvedValue({ checks: [{ id: '1', name: 'ci', status: 'running', source: 'github-checks' }] });
        render(<ThreadPrChip pr={{ url: 'https://github.com/o/r/pull/9', name: 'r' }} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-pr').getAttribute('data-state')).toBe('open'));
        fireEvent.mouseEnter(screen.getByTestId('pr-hover-trigger'));
        const card = await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(screen.getByTestId('pr-card-title').textContent).toBe('Fix the thing');
        expect(card).toHaveTextContent('o/r #9');
        expect(screen.getByTestId('pr-card-author')).toHaveTextContent('octocat');
        expect(card).toHaveTextContent('16m ago');
        expect(screen.getByTestId('pr-card-diff').textContent).toBe('+971−2,611·67 files');
        expect(card).toHaveTextContent('67 files');
        expect(screen.getByTestId('pr-card-state').textContent).toBe('Open');
        expect(screen.getByTestId('pr-card-ci').textContent).toBe('Checks running');
    });

    it('shows the repo and last reported state when an unregistered repo cannot be read', async () => {
        getForOrigin.mockRejectedValue(new Error('Repo not found'));
        render(<ThreadPrChip pr={{ url: 'https://github.com/other/repo/pull/4', name: 'repo', state: 'merged' }} />);
        fireEvent.mouseEnter(screen.getByTestId('pr-hover-trigger'));
        const card = await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(card).toHaveTextContent('other/repo #4');
        await waitFor(() => expect(screen.getByTestId('link-chip-pr-card')).toHaveTextContent('unavailable right now'));
        expect(screen.getByTestId('pr-card-state').textContent).toBe('Merged');
        expect(screen.queryByTestId('pr-card-ci')).toBeNull();
    });

    it('closes the card when the pointer leaves', async () => {
        render(<ThreadPrChip pr={{ url: 'https://github.com/other/repo/pull/4', name: 'repo' }} />);
        const trigger = screen.getByTestId('pr-hover-trigger');
        fireEvent.mouseEnter(trigger);
        await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        fireEvent.mouseLeave(trigger);
        await waitFor(() => expect(screen.queryByTestId('link-chip-pr-card')).toBeNull());
    });
});

describe('splitMergedPrs', () => {
    const e = (key: string, state?: 'open' | 'merged' | 'closed', live?: 'merged'): ThreadPrEntry => ({
        key, ref: { url: `https://github.com/o/r/pull/${key}`, ...(state ? { state } : {}) },
        data: live ? { title: key, state: live, checks: null } : null,
    });

    it('folds two or more merged PRs into one group and keeps the rest as chips', () => {
        const { chips, merged } = splitMergedPrs([e('1', 'merged'), e('2', 'open'), e('3', 'open', 'merged'), e('4', 'closed')]);
        expect(chips.map(c => c.key)).toEqual(['2', '4']);
        expect(merged.map(m => m.key)).toEqual(['1', '3']);
    });

    it('leaves a single merged PR as its own chip', () => {
        const { chips, merged } = splitMergedPrs([e('1', 'merged'), e('2', 'open')]);
        expect(chips.map(c => c.key)).toEqual(['1', '2']);
        expect(merged).toEqual([]);
    });
});

describe('prRepoLabel', () => {
    it('names the owner/repo, or the ADO project/repo', () => {
        expect(prRepoLabel('https://github.com/plusplusoneplusplus/messaging-sdk/pull/7')).toBe('plusplusoneplusplus/messaging-sdk');
        expect(prRepoLabel('https://dev.azure.com/org/proj/_git/repo/pullrequest/5')).toBe('proj/repo');
        expect(prRepoLabel(undefined, 'shortcuts')).toBe('shortcuts');
    });
});

describe('ThreadPrList', () => {
    beforeEach(() => {
        clearLinkChipCache();
        getForOrigin.mockReset();
        getChecksForOrigin.mockReset();
    });

    it('shows "N merged" with a list of the merged PRs, open PRs keep their chips', async () => {
        getForOrigin.mockImplementation(async (_origin: string, n: string) => ({
            id: n, number: Number(n), title: `PR ${n}`, status: n === '9' ? 'open' : 'merged', url: `https://github.com/o/r/pull/${n}`,
            sourceBranch: 'a', targetBranch: 'main', diffStats: { additions: 100 + Number(n), deletions: Number(n), changedFiles: 1 },
        }));
        getChecksForOrigin.mockResolvedValue({ checks: [] });
        render(<ThreadPrList prs={['9', '7', '6'].map(n => ({ key: n, ref: { url: `https://github.com/o/r/pull/${n}`, name: 'r' } }))} />);
        await waitFor(() => expect(screen.getByTestId('projects-thread-merged-prs').textContent).toBe('2 merged'));
        expect(screen.getAllByTestId('projects-thread-pr').map(c => c.textContent)).toEqual(['#9Open']);

        // Hovering the chip opens the list.
        expect(screen.queryByTestId('projects-thread-merged-prs-list')).toBeNull();
        fireEvent.mouseEnter(screen.getByTestId('projects-thread-merged-prs-hover'));
        const rows = await screen.findAllByTestId('projects-thread-merged-pr');
        expect(rows).toHaveLength(2);
        expect(rows[0].getAttribute('href')).toBe('https://github.com/o/r/pull/7');
        expect(rows[0].textContent).toContain('PR 7');
        expect(rows[0].textContent).toContain('Merged');
        expect(rows[0].textContent).toContain('o/r');
        expect(rows[0].textContent).toContain('#7');
        expect(rows[0].textContent).toContain('+107');
        expect(rows[0].textContent).toContain('−7');

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByTestId('projects-thread-merged-prs-list')).toBeNull();
    });
});
