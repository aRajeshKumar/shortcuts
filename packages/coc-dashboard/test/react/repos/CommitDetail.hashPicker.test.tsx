/**
 * CommitDetail — header hash switcher wiring: the copy action stays independent of
 * the switcher.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('../../../src/react/features/git/hooks/useCommitReviewFiles', () => ({
    useCommitReviewFiles: () => ({ files: [], loading: false, retry: vi.fn() }),
}));
vi.mock('../../../src/react/features/git/diff/GitFileReview', async () => {
    // Render the real single-row toolbar so header slots stay observable.
    const { GitReviewToolbar } = await vi.importActual<typeof import('../../../src/react/features/git/diff/GitReviewToolbar')>('../../../src/react/features/git/diff/GitReviewToolbar');
    return { GitFileReview: (props: any) => <div data-testid="git-file-review"><GitReviewToolbar header={props.header} /></div> };
});

// --- Module mocks (hoisted by Vitest) ---

vi.mock('../../../src/react/features/git/hooks/useDiffComments', () => ({
    useDiffComments: () => ({
        comments: [],
        loading: false,
        error: null,
        isEphemeral: false,
        addComment: vi.fn(),
        updateComment: vi.fn(),
        deleteComment: vi.fn(),
        resolveComment: vi.fn(),
        unresolveComment: vi.fn(),
        askAI: vi.fn(),
        aiLoadingIds: new Set(),
        aiErrors: new Map(),
        clearAiError: vi.fn(),

        refresh: vi.fn(),
        runRelocation: vi.fn(),
    }),
}));

vi.mock('../../../src/react/hooks/useApi', () => ({
    fetchApi: () => Promise.resolve({ diff: '+added line\n context' }),
}));

vi.mock('react-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-dom')>();
    return { ...actual, createPortal: (children: React.ReactNode) => children };
});

vi.mock('../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: false }),
}));

vi.mock('../../../src/react/contexts/QueueContext', () => ({
    useQueue: () => ({ state: { dialogLaunchMode: 'default', dialogMode: 'task' }, dispatch: vi.fn() }),
}));

vi.mock('../../../src/react/features/git/diff/UnifiedDiffViewer', () => ({
    UnifiedDiffViewer: ({ 'data-testid': testId }: any) => (
        <div data-testid={testId ?? 'mock-diff-viewer'}>diff content</div>
    ),
    HunkNavButtons: () => null,
    parseDiffFileList: () => [],
}));

vi.mock('../../../src/react/hooks/useAgentProviders', () => ({
    useAgentProviders: () => ({
        providers: [{ id: 'copilot', label: 'Copilot', enabled: true, available: true, locked: true }],
        loading: false,
        error: null,
        reload: vi.fn(),
        copilot: { id: 'copilot', label: 'Copilot', enabled: true, available: true, locked: true },
        codex: undefined,
    }),
}));

vi.mock('../../../src/react/hooks/useModels', () => ({
    useModels: () => ({ models: [], loading: false, error: null, reload: vi.fn() }),
}));

vi.mock('../../../src/react/features/git/commits/CommitChatPanel', () => ({
    CommitChatPanel: () => null,
}));

const mockCopyText = vi.fn().mockResolvedValue(true);
vi.mock('../../../src/react/utils/format', () => ({
    copyText: (...args: any[]) => mockCopyText(...args),
    copyToClipboard: (...args: any[]) => mockCopyToClipboard(...args),
    formatRelativeTime: (d: string) => d,
}));

import { CommitDetail } from '../../../src/react/features/git/commits/CommitDetail';
import type { GitCommitItem } from '../../../src/react/features/git/commits/CommitList';

const commit: GitCommitItem = {
    hash: '1da3ade1f00000000000000000000000000000aa', shortHash: '1da3ade', subject: 'test(coc): widen waits',
    author: 'A', date: '2026-11-01T00:00:00Z', parentHashes: [],
};

describe('CommitDetail — commit hash switcher', () => {
    afterEach(() => vi.restoreAllMocks());

    beforeEach(() => {
        vi.clearAllMocks();
    });

    function renderDetail(props: Record<string, unknown>) {
        render(<CommitDetail workspaceId="member" hash={commit.hash} commit={commit} {...(props as any)} />);
    }

    it('keeps the plain copy control when the host offers no switcher', () => {
        renderDetail({});
        expect(screen.queryByTestId('commit-hash-picker-trigger')).toBeNull();
        expect(screen.getByTestId('commit-summary-copy-hash').textContent).toContain('1da3ade1');
    });

    it('keeps copy independent of the hash switcher', async () => {
        renderDetail({ commitPicker: { commits: [commit], onSelect: vi.fn(), lookup: vi.fn() } });
        const copy = screen.getByTestId('commit-summary-copy-hash');
        expect(copy.textContent).not.toContain('1da3ade1');
        expect(copy.getAttribute('aria-label')).toBe('Copy commit hash 1da3ade1');
        expect(copy.contains(screen.getByTestId('commit-hash-picker-trigger'))).toBe(false);
        await act(async () => { fireEvent.click(copy); });
        expect(mockCopyText).toHaveBeenCalledWith(commit.hash);
        expect(screen.queryByTestId('commit-hash-picker')).toBeNull();
    });
});
