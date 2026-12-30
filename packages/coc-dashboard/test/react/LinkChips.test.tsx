import React, { useRef } from 'react';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
    processGet: vi.fn(),
    progress: vi.fn(),
    listTurns: vi.fn(),
    prGet: vi.fn(),
    prChecks: vi.fn(),
    prReviewers: vi.fn(),
    bindings: vi.fn(),
    repos: [] as unknown[],
    servers: [] as (string | undefined)[],
}));

vi.mock('../../src/react/api/cocClient', async importOriginal => ({
    ...(await importOriginal<object>()),
    getSpaCocClient: () => ({ processes: { get: mock.processGet, checklistProgress: mock.progress, listTurns: mock.listTurns } }),
    getCocClientFor: (baseUrl?: string) => {
        mock.servers.push(baseUrl);
        return { processes: { get: mock.processGet, checklistProgress: mock.progress, listTurns: mock.listTurns } };
    },
}));

vi.mock('../../src/react/repos/cloneRegistry', async importOriginal => ({
    ...(await importOriginal<object>()),
    getCocClientForWorkspace: () => ({
        processes: { get: mock.processGet },
        pullRequests: {
            getForOrigin: mock.prGet, listChatBindingsForOrigin: mock.bindings,
            getChecksForOrigin: mock.prChecks, getReviewersForOrigin: mock.prReviewers,
        },
    }),
}));

vi.mock('../../src/react/contexts/ReposContext', () => ({
    useReposOptional: () => ({ repos: mock.repos }),
}));

import { useLinkChips } from '../../src/react/shared/link-chips/LinkChips';
import { RelayThreadProvider, type ListedThread, type RelayThreadHost } from '../../src/react/features/chat/conversation/relayThreadContext';
import { publishDashboardTopology } from '../../src/react/shared/dashboard-discovery/topology';
import { clearLinkChipCache, loadLinkChip, readLinkChip, LINK_CHIP_TTL_MS } from '../../src/react/shared/link-chips/linkChipData';

function Host({ html }: { html: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const chips = useLinkChips(ref, html);
    return <><div ref={ref} className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />{chips}</>;
}

const prDetail = (status: string) => ({
    title: 'Theme switch in the account menu',
    status,
    number: 1264,
    createdAt: new Date(Date.now() - 17 * 60_000).toISOString(),
    author: { displayName: 'octo' },
    diffStats: { additions: 24, deletions: 6, changedFiles: 2 },
});

beforeEach(() => {
    clearLinkChipCache();
    mock.processGet.mockReset();
    mock.prGet.mockReset();
    mock.prChecks.mockReset().mockResolvedValue({ checks: [] });
    mock.prReviewers.mockReset().mockResolvedValue({ reviewers: [] });
    mock.bindings.mockReset().mockResolvedValue({ bindings: {} });
    mock.progress.mockReset().mockResolvedValue(null);
    mock.listTurns.mockReset().mockResolvedValue({ turns: [] });
    mock.servers = [];
    publishDashboardTopology(null, []);
    mock.repos = [{ workspace: { id: 'ws-1' }, gitInfo: { remoteUrl: 'https://github.com/acme/app.git' } }];
});

afterEach(() => {
    vi.useRealTimers();
});

describe('useLinkChips', () => {
    it('shows a stopped chat as Stopped, not resolved', async () => {
        mock.processGet.mockResolvedValue({ process: { status: 'cancelled', lastEventAt: new Date().toISOString(), metadata: { workspaceId: 'ws-1' } } });
        mock.bindings.mockResolvedValue({ bindings: {} });
        render(<Host html={'<p><a href="#repos/ws-1/chats/t1">Fix toggle</a></p>'} />);
        const link = screen.getByText('Fix toggle').closest('a')!;
        await waitFor(() => expect(link.dataset.linkChipState).toBe('stopped'));
        expect(link.classList.contains('coc-link-chip-resolved')).toBe(false);
    });

    it('marks a resolved chat link and shows its stage card on hover', async () => {
        const at = new Date().toISOString();
        mock.processGet.mockResolvedValue({ process: { status: 'cancelled', lastEventAt: new Date(Date.now() - 60_000).toISOString(), metadata: { workspaceId: 'ws-1', threadResolution: { resolved: true, at } } } });
        mock.bindings.mockResolvedValue({ bindings: {} });
        render(<Host html={'<p><a href="#repos/ws-1/chats/t1">Fix toggle</a></p>'} />);
        const link = screen.getByText('Fix toggle').closest('a')!;
        expect(link.classList.contains('coc-link-chip-chat')).toBe(true);
        await waitFor(() => expect(link.dataset.linkChipState).toBe('resolved'));
        // Still a link worth following: not struck through like a closed PR.
        expect(link.classList.contains('coc-link-chip-resolved')).toBe(false);
        expect(mock.processGet).toHaveBeenCalledWith('t1', { exclude: ['conversation', 'toolCalls'] }, { priority: 'low' });

        fireEvent.mouseEnter(link);
        expect(await screen.findByTestId('link-chip-chat-card', {}, { timeout: 2000 })).toHaveTextContent('Resolved');
    });

    it('counts the chat\'s open PRs in its card', async () => {
        mock.processGet.mockResolvedValue({ process: { status: 'completed', lastEventAt: new Date().toISOString(), metadata: { workspaceId: 'ws-1' } } });
        mock.bindings.mockResolvedValue({ bindings: { '12': { taskId: 't1' } } });
        mock.prGet.mockResolvedValue(prDetail('open'));
        render(<Host html={'<p><a href="#repos/ws-1/chats/t1">Fix toggle</a></p>'} />);
        const link = screen.getByText('Fix toggle').closest('a')!;
        await waitFor(() => expect(mock.processGet).toHaveBeenCalled());
        fireEvent.mouseEnter(link);
        await waitFor(() => expect(screen.getByTestId('link-chip-chat-card')).toHaveTextContent(/Ready for review.*1 open/), { timeout: 2000 });
        expect(mock.bindings).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ taskId: 't1' }));
    });

    it('shortens a bare PR URL and shows the PR card', async () => {
        mock.prGet.mockResolvedValue({ ...prDetail('merged'), mergedAt: new Date(Date.now() - 2 * 60_000).toISOString() });
        const url = 'https://github.com/acme/app/pull/1264';
        render(<Host html={`<p><a href="${url}">${url}</a></p>`} />);
        const link = screen.getByText('app #1264').closest('a')!;
        expect(link.classList.contains('coc-link-chip-pr')).toBe(true);
        // The hover card replaces the URL tooltip and hint.
        expect(link.hasAttribute('data-hover-card')).toBe(true);
        expect(link.hasAttribute('title')).toBe(false);
        await waitFor(() => expect(link.dataset.linkChipState).toBe('merged'));
        expect(mock.prGet).toHaveBeenCalledWith(expect.any(String), '1264', { workspaceId: 'ws-1' });

        fireEvent.mouseEnter(link);
        const card = await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(card).toHaveTextContent('Theme switch in the account menu');
        expect(card).toHaveTextContent('acme/app #1264');
        expect(card).toHaveTextContent('+24');
        expect(card).toHaveTextContent('2 files');
        expect(card).toHaveTextContent('Merged');
        expect(screen.getByTestId('pr-card-merged-at')).toHaveTextContent('2m ago');
    });

    it('shows an open Azure DevOps PR\'s checks, reviews and merge state on hover', async () => {
        mock.repos = [{ workspace: { id: 'ws-ado' }, gitInfo: { remoteUrl: 'https://dev.azure.com/org/proj/_git/app' } }];
        mock.prGet.mockResolvedValue({
            ...prDetail('open'),
            mergeability: { state: 'blocked' },
            autoMerge: { enabled: true, state: 'armed' },
        });
        mock.prChecks.mockResolvedValue({ checks: [{ id: '1', name: 'build', status: 'failure', source: 'pr-status' }] });
        mock.prReviewers.mockResolvedValue({ reviewers: [
            { identity: { id: 'a', displayName: 'Ana' }, vote: 'approved', isRequired: false },
            { identity: { id: 'b', displayName: 'Bo' }, vote: 'no-vote', isRequired: true },
        ] });
        const url = 'https://dev.azure.com/org/proj/_git/app/pullrequest/77';
        render(<Host html={`<p><a href="${url}">${url}</a></p>`} />);
        const link = screen.getByText('app #77').closest('a')!;
        await waitFor(() => expect(link.dataset.linkChipState).toBe('open'));
        fireEvent.mouseEnter(link);
        const card = await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(card).toHaveTextContent('proj/app #77');
        await waitFor(() => expect(screen.getByTestId('pr-card-ci').textContent).toBe('1 check failing'));
        expect(screen.getByTestId('pr-card-review').textContent).toBe('Waiting on required reviewer Bo');
        expect(screen.getByTestId('pr-card-merge').textContent).toBe('Blocked by branch policies · Auto-complete on');
        expect(mock.prReviewers).toHaveBeenCalledWith(expect.any(String), '77', { workspaceId: 'ws-ado' });
    });

    it('shows no status lines for a merged PR', async () => {
        mock.prGet.mockResolvedValue({ ...prDetail('merged'), mergeability: { state: 'mergeable' } });
        render(<Host html={'<p><a href="https://github.com/acme/app/pull/9">PR 9</a></p>'} />);
        const link = screen.getByText('PR 9').closest('a')!;
        await waitFor(() => expect(link.dataset.linkChipState).toBe('merged'));
        fireEvent.mouseEnter(link);
        await screen.findByTestId('link-chip-pr-card', {}, { timeout: 2000 });
        expect(screen.queryByTestId('pr-card-status')).toBeNull();
        expect(mock.prChecks).not.toHaveBeenCalled();
    });

    it('strikes through a closed PR', async () => {
        mock.prGet.mockResolvedValue(prDetail('closed'));
        render(<Host html={'<p><a href="https://github.com/acme/app/pull/5">PR 5</a></p>'} />);
        const link = screen.getByText('PR 5').closest('a')!;
        await waitFor(() => expect(link.classList.contains('coc-link-chip-resolved')).toBe(true));
    });

    it('leaves a PR in an unregistered repo unfetched', async () => {
        render(<Host html={'<p><a href="https://github.com/other/repo/pull/5">PR 5</a></p>'} />);
        const link = screen.getByText('PR 5').closest('a')!;
        expect(link.classList.contains('coc-link-chip-pr')).toBe(true);
        await act(async () => { await Promise.resolve(); });
        expect(mock.prGet).not.toHaveBeenCalled();
    });

    it('leaves ordinary links alone', () => {
        render(<Host html={'<p><a href="https://example.com">site</a></p>'} />);
        const link = screen.getByText('site').closest('a')!;
        expect(link.classList.contains('coc-link-chip')).toBe(false);
        expect(link.hasAttribute('data-hover-card')).toBe(false);
    });
});

describe('thread links the project chat writes', () => {
    const href = '#chat-references/srv/sandbox-sb1/queue_t1';
    const html = `<p><a href="${href}">Queue new tasks</a></p>`;
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const inProject = (thread: ListedThread | undefined) => {
        const host: RelayThreadHost = { titleFor: () => undefined, open: () => false, listedThread: id => (id === 'queue_t1' ? thread : undefined) };
        return render(<RelayThreadProvider value={host}><Host html={html} /></RelayThreadProvider>);
    };
    const openCard = async () => {
        fireEvent.mouseEnter(screen.getByText('Queue new tasks').closest('a')!);
        return screen.findByTestId('link-chip-chat-card', {}, { timeout: 2000 });
    };

    it('shows a listed thread\'s stage, steps, open PRs, age and status line', async () => {
        publishDashboardTopology(null, [], 'srv');
        mock.progress.mockResolvedValue({ done: 2, total: 5 });
        inProject({ state: 'working', subtitle: 'Running the last tests', activityAt: minutesAgo(3), pullRequests: [{ url: 'https://github.com/acme/other/pull/3282', state: 'open' }] });
        expect(screen.getByText('Queue new tasks').closest('a')!.dataset.linkChipState).toBe('working');
        const card = await openCard();
        await waitFor(() => expect(card.textContent).toMatch(/Working·2 of 5·1 open·3m ago/));
        expect(screen.getByTestId('link-chip-chat-line').textContent).toBe('Running the last tests');
        expect(mock.progress).toHaveBeenCalledWith('queue_t1');
        // The project already lists the thread, so its record is not read.
        expect(mock.processGet).not.toHaveBeenCalled();
    });

    it('keeps a resolved thread to one line, without steps or a status', async () => {
        publishDashboardTopology(null, [], 'srv');
        mock.progress.mockResolvedValue({ done: 5, total: 5 });
        inProject({ state: 'done', resolved: true, subtitle: 'All done.', activityAt: minutesAgo(7), pullRequests: [{ url: 'https://github.com/acme/app/pull/3283', state: 'merged' }] });
        const card = await openCard();
        await waitFor(() => expect(mock.progress).toHaveBeenCalled());
        expect(card.textContent).toBe('Resolved·1 merged·7m ago');
        expect(mock.prGet).not.toHaveBeenCalled();
    });

    it('sees a PR merged since the listing', async () => {
        mock.prGet.mockResolvedValue(prDetail('merged'));
        inProject({ state: 'done', subtitle: 'Opened the PR.', activityAt: minutesAgo(7), pullRequests: [{ url: 'https://github.com/acme/app/pull/12', state: 'open' }] });
        const card = await openCard();
        await waitFor(() => expect(card.textContent).toMatch(/^Idle·1 merged/));
    });

    it('counts a listed chat\'s PRs under the project\'s repos', async () => {
        mock.bindings.mockResolvedValue({ bindings: { 12: { taskId: 'queue_t1' } } });
        mock.prGet.mockResolvedValue(prDetail('open'));
        inProject({ state: 'done', subtitle: '', activityAt: minutesAgo(7), prWorkspaceIds: ['ws-1', 'group-p'] });
        const card = await openCard();
        await waitFor(() => expect(card.textContent).toMatch(/^Ready for review·1 open/));
        expect(screen.queryByTestId('link-chip-chat-line')).toBeNull();
    });

    it('reads a thread no project lists from its own server, with its latest reply', async () => {
        mock.processGet.mockResolvedValue({ process: { status: 'completed', lastEventAt: minutesAgo(7), metadata: { workspaceId: 'sandbox-sb1' } } });
        mock.listTurns.mockResolvedValue({ turns: [{ role: 'assistant', content: '**Done.** Tests pass.' }, { role: 'user', content: 'thanks' }] });
        publishDashboardTopology(null, [], 'me', [{ serverId: 's1', serverIdentity: 'srv', serverLabel: 'VM', baseUrl: 'http://vm:4000', online: true } as never]);
        render(<Host html={html} />);
        const card = await openCard();
        await waitFor(() => expect(screen.getByTestId('link-chip-chat-line').textContent).toBe('Done. Tests pass.'));
        expect(card.textContent).toMatch(/^Idle·7m ago/);
        expect(mock.processGet).toHaveBeenCalledWith('queue_t1', { workspace: 'sandbox-sb1', exclude: ['conversation', 'toolCalls'] }, { priority: 'low' });
        expect(new Set(mock.servers)).toEqual(new Set(['http://vm:4000']));
    });

    it('says the chat is unavailable while its server is not connected, and loads once it is', async () => {
        mock.processGet.mockResolvedValue({ process: { status: 'running', lastEventAt: minutesAgo(0), metadata: { liveStatus: { text: 'Building' } } } });
        render(<Host html={html} />);
        fireEvent.mouseEnter(screen.getByText('Queue new tasks').closest('a')!);
        expect(await screen.findByText('Chat unavailable', {}, { timeout: 2000 })).toBeTruthy();
        expect(mock.processGet).not.toHaveBeenCalled();
        act(() => publishDashboardTopology(null, [], 'srv'));
        await waitFor(() => expect(screen.getByTestId('link-chip-chat-line').textContent).toBe('Building'));
        expect(mock.listTurns).not.toHaveBeenCalled();
    });
});

describe('link chip cache', () => {
    it('shares in-flight loads and reuses fresh results until the TTL passes', async () => {
        const loader = vi.fn().mockResolvedValue(1);
        loadLinkChip('k', loader, 0);
        loadLinkChip('k', loader, 0);
        expect(loader).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(readLinkChip('k')).toEqual({ status: 'ready', value: 1 }));
        loadLinkChip('k', loader);
        expect(loader).toHaveBeenCalledTimes(1);
        loadLinkChip('k', loader, Date.now() + LINK_CHIP_TTL_MS + 1);
        expect(loader).toHaveBeenCalledTimes(2);
        // A refresh keeps showing the last value.
        expect(readLinkChip('k')).toEqual({ status: 'ready', value: 1 });
    });

    it('remembers failures', async () => {
        const loader = vi.fn().mockRejectedValue(new Error('x'));
        loadLinkChip('e', loader);
        await waitFor(() => expect(readLinkChip('e')).toEqual({ status: 'error' }));
        loadLinkChip('e', loader);
        expect(loader).toHaveBeenCalledTimes(1);
    });
});
