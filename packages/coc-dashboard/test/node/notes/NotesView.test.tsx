// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, fireEvent, screen, cleanup, act, waitFor } from '@testing-library/react';
import { NotesView } from '../../../src/react/features/notes/NotesView';
import type { UseCommentsReturn, CommentFilter } from '../../../src/react/features/notes/editor/useComments';

// ── Mocks ──────────────────────────────────────────────────────────────────

const mockDispatch = vi.fn();
vi.mock('../../../src/react/contexts/AppContext', () => ({
    useApp: () => ({ dispatch: mockDispatch }),
}));

const mockUseBreakpoint = vi.fn(() => ({ isMobile: false, isTablet: false, isDesktop: true, breakpoint: 'desktop' as const }));
vi.mock('../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => mockUseBreakpoint(),
}));

vi.mock('../../../src/react/layout/Router', () => ({
    buildNoteHash: (wsId: string, path: string) => `#repos/${wsId}/notes/${path}`,
}));

// Mock NoteEditor to avoid pulling in the entire Tiptap dependency tree
let capturedOnEditorReady: ((ed: any) => void) | undefined;
let capturedOnThreadSelect: ((id: string | null) => void) | undefined;
let capturedOnCommentCreate: (() => void) | undefined;
vi.mock('../../../src/react/features/notes/editor/NoteEditor', () => ({
    NoteEditor: (props: any) => {
        capturedOnEditorReady = props.onEditorReady;
        capturedOnCommentCreate = props.onCommentCreate;
        return (
            <>
                <div
                    data-testid="note-editor"
                    data-comments-enabled={String(props.commentsEnabled)}
                    data-note-path={props.notePath || ''}
                />
                {props.notePath && props.onToggleCommentsPanel && (
                    <button
                        data-testid="comments-panel-toggle"
                        aria-label={props.commentsPanelOpen ? 'Hide comments' : 'Show comments'}
                        onClick={props.onToggleCommentsPanel}
                    >
                        💬
                        {(props.commentCount ?? 0) > 0 && (
                            <span data-testid="comments-toggle-count">
                                {props.commentCount}
                            </span>
                        )}
                    </button>
                )}
            </>
        );
    },
}));

// Mock NotesSidebar
vi.mock('../../../src/react/features/notes/editor/NotesSidebar', () => ({
    NotesSidebar: () => <div data-testid="notes-sidebar" />,
}));

// Mock useResizablePanel
vi.mock('../../../src/react/hooks/ui/useResizablePanel', () => ({
    useResizablePanel: ({ initialWidth }: { initialWidth?: number } = {}) => ({
        width: initialWidth ?? 320,
        isDragging: false,
        handleMouseDown: vi.fn(),
        handleTouchStart: vi.fn(),
        resetWidth: vi.fn(),
    }),
}));

// Mock ResponsiveSidebar
vi.mock('../../../src/react/ui/ResponsiveSidebar', () => ({
    ResponsiveSidebar: ({ children }: any) => <div data-testid="responsive-sidebar">{children}</div>,
}));

// Mock CommentsSidebar — capture the comments prop for testing wrapped handlers
let capturedComments: UseCommentsReturn | undefined;
vi.mock('../../../src/react/features/notes/editor/CommentsSidebar', () => ({
    CommentsSidebar: (props: any) => {
        capturedComments = props.comments;
        capturedOnThreadSelect = props.onThreadSelect;
        return (
            <div
                data-testid="comments-sidebar"
                data-selected-thread={props.selectedThreadId || ''}
            />
        );
    },
}));

// Mock useComments hook
function makeMockComments(overrides: Partial<UseCommentsReturn> = {}): UseCommentsReturn {
    return {
        threads: [],
        selectedThreadId: null,
        filter: 'all' as CommentFilter,
        loading: false,
        error: null,
        actionError: null,
        dismissActionError: vi.fn(),
        totalCount: 0,
        openCount: 0,
        resolvedCount: 0,
        setFilter: vi.fn(),
        selectThread: vi.fn(),
        createThread: vi.fn().mockResolvedValue({ id: 'server-1', anchor: {}, status: 'open', comments: [], createdAt: '' }),
        resolveThread: vi.fn().mockResolvedValue(true),
        reopenThread: vi.fn().mockResolvedValue(true),
        deleteThread: vi.fn().mockResolvedValue(true),
        addComment: vi.fn(),
        editComment: vi.fn(),
        deleteComment: vi.fn(),
        reload: vi.fn(),
        ...overrides,
    };
}

let mockCommentsReturn: UseCommentsReturn;
vi.mock('../../../src/react/features/notes/editor/useComments', () => ({
    useComments: () => mockCommentsReturn,
}));

// Mock commentAnchoring
const mockFindAnchorInDoc = vi.fn(() => ({ from: 1, to: 5 }));
const mockApplyCommentMark = vi.fn();
const mockRevealCommentThread = vi.fn();
vi.mock('@plusplusoneplusplus/tiptap-kit/comment-anchoring', () => ({
    createTextAnchorFromSelection: vi.fn(() => ({ quotedText: 'test', prefix: '', suffix: '' })),
    findAnchorInDoc: (...args: any[]) => mockFindAnchorInDoc(...args),
    applyCommentMark: (...args: any[]) => mockApplyCommentMark(...args),
    revealCommentThread: (...args: any[]) => mockRevealCommentThread(...args),
}));

// ── Tests ──────────────────────────────────────────────────────────────────

describe('NotesView — comments integration', () => {
    beforeEach(() => {
        mockCommentsReturn = makeMockComments();
        capturedComments = undefined;
        capturedOnEditorReady = undefined;
        capturedOnThreadSelect = undefined;
        capturedOnCommentCreate = undefined;
        mockFindAnchorInDoc.mockReturnValue({ from: 1, to: 5 });
        mockApplyCommentMark.mockClear();
        mockRevealCommentThread.mockClear();
        mockUseBreakpoint.mockReturnValue({ isMobile: false, isTablet: false, isDesktop: true, breakpoint: 'desktop' as const });
        localStorage.clear();
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('renders comments panel when commentsPanelOpen is true and note is selected', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.getByTestId('comments-panel')).toBeInTheDocument();
        expect(screen.getByTestId('comments-sidebar')).toBeInTheDocument();
    });

    it('hides comments panel when commentsPanelOpen is false', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'false');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.queryByTestId('comments-panel')).not.toBeInTheDocument();
    });

    it('hides comments panel when no note is selected', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" />);

        expect(screen.queryByTestId('comments-panel')).not.toBeInTheDocument();
    });

    it('toggles comments panel via toggle button', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        // Panel should be closed initially (localStorage is clear)
        expect(screen.queryByTestId('comments-panel')).not.toBeInTheDocument();

        // Click toggle to open
        fireEvent.click(screen.getByTestId('comments-panel-toggle'));
        expect(screen.getByTestId('comments-panel')).toBeInTheDocument();

        // Click toggle to close
        fireEvent.click(screen.getByTestId('comments-panel-toggle'));
        expect(screen.queryByTestId('comments-panel')).not.toBeInTheDocument();
    });

    it('persists commentsPanelOpen to localStorage', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        // Open
        fireEvent.click(screen.getByTestId('comments-panel-toggle'));
        expect(localStorage.getItem('coc-notes-comments-panel-open')).toBe('true');

        // Close
        fireEvent.click(screen.getByTestId('comments-panel-toggle'));
        expect(localStorage.getItem('coc-notes-comments-panel-open')).toBe('false');
    });

    it('restores commentsPanelOpen from localStorage on mount', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.getByTestId('comments-panel')).toBeInTheDocument();
    });

    it('closes comments panel via close button', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.getByTestId('comments-panel')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('comments-panel-close'));
        expect(screen.queryByTestId('comments-panel')).not.toBeInTheDocument();
    });

    it('shows comment count badge on toggle button when threads exist', () => {
        mockCommentsReturn = makeMockComments({
            threads: [
                { id: 't1', anchor: { quotedText: 'x', prefix: '', suffix: '' }, status: 'open', comments: [], createdAt: '' },
            ],
            totalCount: 3,
        });

        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        const badge = screen.getByTestId('comments-toggle-count');
        expect(badge.textContent).toBe('3');
    });

    it('hides count badge when no threads exist', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.queryByTestId('comments-toggle-count')).not.toBeInTheDocument();
    });

    it('does not show toggle button when no note is selected', () => {
        render(<NotesView workspaceId="ws1" />);

        expect(screen.queryByTestId('comments-panel-toggle')).not.toBeInTheDocument();
    });

    it('toggle button aria-label reflects panel state', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        const toggle = screen.getByTestId('comments-panel-toggle');
        expect(toggle.getAttribute('aria-label')).toBe('Show comments');

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-label')).toBe('Hide comments');
    });

    // ── delete/resolve/reopen mark bridging ─────────────────────────────────

    function renderWithEditor() {
        const chain: any = {};
        for (const step of ['setTextSelection', 'setComment']) chain[step] = vi.fn(() => chain);
        chain.run = vi.fn();
        const mockEditor = {
            commands: {
                unsetComment: vi.fn(),
            },
            state: {
                doc: { textContent: 'Hello world' },
                selection: { empty: false, from: 1, to: 5 },
            },
            chain: () => chain,
        };

        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        // Simulate editor ready
        act(() => { capturedOnEditorReady?.(mockEditor as any); });

        return { mockEditor, chain, comments: capturedComments! };
    }

    // ── a failed action leaves the highlight as it is ───────────────────────

    it('a failed delete keeps the highlight', async () => {
        mockCommentsReturn = makeMockComments({ deleteThread: vi.fn().mockResolvedValue(false) });

        const { mockEditor, comments } = renderWithEditor();
        await act(async () => { await comments.deleteThread('thread-1'); });

        expect(mockCommentsReturn.deleteThread).toHaveBeenCalledWith('thread-1');
        expect(mockEditor.commands.unsetComment).not.toHaveBeenCalled();
    });

    it('a failed resolve keeps the highlight', async () => {
        mockCommentsReturn = makeMockComments({ resolveThread: vi.fn().mockResolvedValue(false) });

        const { mockEditor, comments } = renderWithEditor();
        await act(async () => { await comments.resolveThread('thread-2'); });

        expect(mockEditor.commands.unsetComment).not.toHaveBeenCalled();
    });

    it('a failed reopen adds no highlight', async () => {
        const anchor = { quotedText: 'world', prefix: 'Hello ', suffix: '' };
        mockCommentsReturn = makeMockComments({
            reopenThread: vi.fn().mockResolvedValue(false),
            threads: [{ id: 'thread-3', anchor, status: 'resolved', comments: [], createdAt: '' }],
        });

        const { comments } = renderWithEditor();
        await act(async () => { await comments.reopenThread('thread-3'); });

        expect(mockApplyCommentMark).not.toHaveBeenCalled();
    });

    // ── add comment dialog ──────────────────────────────────────────────────

    function openAddCommentDialog() {
        const editor = renderWithEditor();
        act(() => { capturedOnCommentCreate?.(); });
        fireEvent.change(screen.getByTestId('add-comment-dialog-textarea'), { target: { value: 'My comment' } });
        return editor;
    }

    it('closes the dialog and marks the text once the comment is saved', async () => {
        const { chain } = openAddCommentDialog();

        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));

        await waitFor(() => expect(screen.queryByTestId('add-comment-dialog-textarea')).not.toBeInTheDocument());
        expect(mockCommentsReturn.createThread).toHaveBeenCalledTimes(1);
        expect(mockCommentsReturn.createThread).toHaveBeenCalledWith(expect.anything(), 'My comment');
        expect(chain.setComment).toHaveBeenCalledWith('server-1');
    });

    it('keeps the dialog open with the text and the reason when saving fails; a retry sends once', async () => {
        const createThread = vi.fn()
            .mockRejectedValueOnce(new Error('Connection lost'))
            .mockResolvedValueOnce({ id: 'server-2', anchor: {}, status: 'open', comments: [], createdAt: '' });
        mockCommentsReturn = makeMockComments({ createThread });
        const { chain } = openAddCommentDialog();

        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));

        expect(await screen.findByTestId('add-comment-dialog-error')).toHaveTextContent('Connection lost');
        expect(screen.getByTestId('add-comment-dialog-textarea')).toHaveValue('My comment');
        expect(chain.setComment).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));

        await waitFor(() => expect(screen.queryByTestId('add-comment-dialog-textarea')).not.toBeInTheDocument());
        expect(createThread).toHaveBeenCalledTimes(2);
        expect(chain.setComment).toHaveBeenCalledTimes(1);
        expect(chain.setComment).toHaveBeenCalledWith('server-2');
    });

    it('does not send twice while a save is running', async () => {
        let release!: (t: unknown) => void;
        const createThread = vi.fn(() => new Promise(r => { release = r; }));
        mockCommentsReturn = makeMockComments({ createThread: createThread as any });
        openAddCommentDialog();

        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));
        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));
        fireEvent.keyDown(screen.getByTestId('add-comment-dialog-textarea'), { key: 'Enter' });

        expect(createThread).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('add-comment-dialog-textarea')).toBeInTheDocument();

        await act(async () => { release({ id: 'server-1', anchor: {}, status: 'open', comments: [], createdAt: '' }); });
        await waitFor(() => expect(screen.queryByTestId('add-comment-dialog-textarea')).not.toBeInTheDocument());
    });

    it('adds no highlight when another note was opened while the comment saved', async () => {
        mockCommentsReturn = makeMockComments({ createThread: vi.fn().mockResolvedValue(null) });
        const { chain } = openAddCommentDialog();

        fireEvent.click(screen.getByTestId('add-comment-dialog-confirm'));

        await waitFor(() => expect(mockCommentsReturn.createThread).toHaveBeenCalled());
        await act(async () => {});
        expect(chain.setComment).not.toHaveBeenCalled();
    });

    // ── sidebar card click → reveal in editor ───────────────────────────────

    it('selecting a thread reveals the commented text in the editor', () => {
        const thread = { id: 'thread-1', anchor: { quotedText: 'a', prefix: '', suffix: '' }, status: 'open', comments: [], createdAt: '' } as any;
        mockCommentsReturn = makeMockComments({ threads: [thread] });

        const { mockEditor } = renderWithEditor();
        act(() => { capturedOnThreadSelect?.('thread-1'); });

        expect(mockRevealCommentThread).toHaveBeenCalledWith(mockEditor, 'thread-1', thread);
    });

    it('does not reveal anything when the selection is cleared', () => {
        renderWithEditor();
        act(() => { capturedOnThreadSelect?.(null); });

        expect(mockRevealCommentThread).not.toHaveBeenCalled();
    });

    it('does not reveal anything when no editor is ready', () => {
        mockCommentsReturn = makeMockComments({ threads: [] });
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        act(() => { capturedOnThreadSelect?.('thread-1'); });

        expect(mockRevealCommentThread).not.toHaveBeenCalled();
    });

    it('deleteThread calls unsetComment to remove the mark from the editor', async () => {
        mockCommentsReturn = makeMockComments({
            deleteThread: vi.fn().mockResolvedValue(true),
        });

        const { mockEditor, comments } = renderWithEditor();
        await act(async () => { await comments.deleteThread('thread-1'); });

        expect(mockCommentsReturn.deleteThread).toHaveBeenCalledWith('thread-1');
        expect(mockEditor.commands.unsetComment).toHaveBeenCalledWith('thread-1');
    });

    it('resolveThread calls unsetComment to remove the highlight', async () => {
        mockCommentsReturn = makeMockComments({
            resolveThread: vi.fn().mockResolvedValue(true),
        });

        const { mockEditor, comments } = renderWithEditor();
        await act(async () => { await comments.resolveThread('thread-2'); });

        expect(mockCommentsReturn.resolveThread).toHaveBeenCalledWith('thread-2');
        expect(mockEditor.commands.unsetComment).toHaveBeenCalledWith('thread-2');
    });

    it('reopenThread re-applies the comment mark via applyCommentMark', async () => {
        const anchor = { quotedText: 'world', prefix: 'Hello ', suffix: '' };
        mockCommentsReturn = makeMockComments({
            reopenThread: vi.fn().mockResolvedValue(true),
            threads: [
                { id: 'thread-3', anchor, status: 'resolved', comments: [], createdAt: '' },
            ],
        });
        mockFindAnchorInDoc.mockReturnValue({ from: 7, to: 12 });

        const { comments } = renderWithEditor();
        await act(async () => { await comments.reopenThread('thread-3'); });

        expect(mockCommentsReturn.reopenThread).toHaveBeenCalledWith('thread-3');
        expect(mockApplyCommentMark).toHaveBeenCalledWith(
            expect.anything(), 'thread-3', 7, 12,
        );
    });

    it('reopenThread does nothing if anchor is not found in document', async () => {
        const anchor = { quotedText: 'missing', prefix: '', suffix: '' };
        mockCommentsReturn = makeMockComments({
            reopenThread: vi.fn().mockResolvedValue(true),
            threads: [
                { id: 'thread-4', anchor, status: 'resolved', comments: [], createdAt: '' },
            ],
        });
        mockFindAnchorInDoc.mockReturnValue(null);

        const { comments } = renderWithEditor();
        await act(async () => { await comments.reopenThread('thread-4'); });

        expect(mockCommentsReturn.reopenThread).toHaveBeenCalledWith('thread-4');
        expect(mockApplyCommentMark).not.toHaveBeenCalled();
    });

    it('deleteThread works gracefully when no editor is set', async () => {
        mockCommentsReturn = makeMockComments({
            deleteThread: vi.fn().mockResolvedValue(true),
        });

        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);
        // Do NOT call capturedOnEditorReady — no editor

        await act(async () => { await capturedComments!.deleteThread('thread-5'); });

        expect(mockCommentsReturn.deleteThread).toHaveBeenCalledWith('thread-5');
        // Should not throw
    });

    // ── Resize handles ──────────────────────────────────────────────────────

    it('renders sidebar resize handle on desktop', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        const handle = screen.getByTestId('notes-sidebar-resize-handle');
        expect(handle).toBeInTheDocument();
        expect(handle.getAttribute('aria-label')).toBe('Resize notes sidebar');
        expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    });

    it('does not render sidebar resize handle on mobile', () => {
        mockUseBreakpoint.mockReturnValue({ isMobile: true, isTablet: false, isDesktop: false, breakpoint: 'mobile' as const });
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.queryByTestId('notes-sidebar-resize-handle')).not.toBeInTheDocument();
    });

    it('renders comments panel resize handle when panel is open', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        const handle = screen.getByTestId('notes-comments-resize-handle');
        expect(handle).toBeInTheDocument();
        expect(handle.getAttribute('aria-label')).toBe('Resize comments panel');
        expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    });

    it('does not render comments panel resize handle when panel is closed', () => {
        render(<NotesView workspaceId="ws1" initialNotePath="Page1" />);

        expect(screen.queryByTestId('notes-comments-resize-handle')).not.toBeInTheDocument();
    });

    it('does not render comments panel resize handle when no note is selected', () => {
        localStorage.setItem('coc-notes-comments-panel-open', 'true');
        render(<NotesView workspaceId="ws1" />);

        expect(screen.queryByTestId('notes-comments-resize-handle')).not.toBeInTheDocument();
    });
});
