import { useState, useCallback, useEffect, useRef } from 'react';
import { noteCommentsApi, type CommentThread, type Comment } from '../noteCommentsApi';
import type { TextAnchor } from '@plusplusoneplusplus/tiptap-kit/text-anchor';
import { tr, type MessageKey } from '../../../../i18n';

export type CommentFilter = 'all' | 'open' | 'resolved';

export interface UseCommentsOptions {
    workspaceId: string;
    notePath: string | null;
    /** Root identifier for multi-root notes. Scopes comment API calls. */
    root?: string;
    onThreadSelect?: (threadId: string | null) => void;
}

export interface UseCommentsReturn {
    threads: CommentThread[];
    allThreads: CommentThread[];
    selectedThreadId: string | null;
    filter: CommentFilter;
    loading: boolean;
    /** Why the list could not be read; the list cannot be shown. */
    error: string | null;
    /** Why the last resolve, reopen, delete or AI resolve failed. The list stays; the next action that works clears it. */
    actionError: string | null;
    dismissActionError: () => void;

    totalCount: number;
    openCount: number;
    resolvedCount: number;

    setFilter: (filter: CommentFilter) => void;
    selectThread: (threadId: string | null) => void;
    /**
     * Rejects with the reason when saving fails, so the caller keeps the typed text.
     * Resolves to null when another note was opened meanwhile: the comment is saved but not added here.
     */
    createThread: (anchor: TextAnchor, initialComment: string) => Promise<CommentThread | null>;
    /** These resolve to true when the change worked and the same note is still open; on failure they set `actionError`. */
    resolveThread: (threadId: string) => Promise<boolean>;
    reopenThread: (threadId: string) => Promise<boolean>;
    deleteThread: (threadId: string) => Promise<boolean>;
    deleteComment: (threadId: string, commentId: string) => Promise<boolean>;
    /** Reject with the reason when saving fails, so the caller keeps the typed text. */
    addComment: (threadId: string, content: string) => Promise<void>;
    editComment: (threadId: string, commentId: string, content: string) => Promise<void>;
    reload: () => Promise<void>;

    /** Enqueue an AI batch-resolve task for all open comment threads. */
    resolveWithAI: (documentContent: string, userContext?: string) => Promise<{ taskId?: string } | void>;
    /** True while the resolveWithAI request is in flight. */
    resolveWithAILoading: boolean;
}

function failure(e: any, fallbackKey: MessageKey): Error {
    return new Error(e?.message || tr(fallbackKey));
}

function sortThreads(threads: CommentThread[]): CommentThread[] {
    return [...threads].sort((a, b) => {
        // Open threads first
        if (a.status !== b.status) {
            return a.status === 'open' ? -1 : 1;
        }
        // Newest first within each group
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
}

function filterThreads(threads: CommentThread[], filter: CommentFilter): CommentThread[] {
    if (filter === 'all') return threads;
    return threads.filter(t => t.status === filter);
}

export function useComments(options: UseCommentsOptions): UseCommentsReturn {
    const { workspaceId, notePath, root, onThreadSelect } = options;

    const [allThreads, setAllThreads] = useState<CommentThread[]>([]);
    const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
    const [filter, setFilter] = useState<CommentFilter>('all');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [resolveWithAILoading, setResolveWithAILoading] = useState(false);

    // Refs for stale-closure prevention
    const workspaceIdRef = useRef(workspaceId);
    const notePathRef = useRef(notePath);
    const rootRef = useRef(root);
    const onThreadSelectRef = useRef(onThreadSelect);
    const threadsRef = useRef(allThreads);
    const lastFetchedPathRef = useRef<string | null>(null);

    workspaceIdRef.current = workspaceId;
    notePathRef.current = notePath;
    rootRef.current = root;
    onThreadSelectRef.current = onThreadSelect;
    threadsRef.current = allThreads;

    /** Returns a check that is true while the note open now is still open, so a late answer never lands in another note. */
    const sameNoteCheck = useCallback(() => {
        const ws = workspaceIdRef.current, path = notePathRef.current, r = rootRef.current;
        return () => workspaceIdRef.current === ws && notePathRef.current === path && rootRef.current === r;
    }, []);

    const fetchThreads = useCallback(async (targetPath: string) => {
        setLoading(true);
        setError(null);
        try {
            const threads = await noteCommentsApi.list(workspaceIdRef.current, targetPath, rootRef.current);
            setAllThreads(sortThreads(threads));
        } catch (err: any) {
            setError(err.message ?? tr('notes.failedToLoadComments'));
        } finally {
            setLoading(false);
        }
    }, []);

    // Load on mount / notePath change
    useEffect(() => {
        if (!notePath) {
            setAllThreads([]);
            setSelectedThreadId(null);
            setError(null);
            setActionError(null);
            setLoading(false);
            lastFetchedPathRef.current = null;
            return;
        }
        if (lastFetchedPathRef.current === notePath) return;
        lastFetchedPathRef.current = notePath;
        setActionError(null);
        fetchThreads(notePath);
    }, [notePath, fetchThreads]);

    // Derived counts (always from unfiltered list)
    const totalCount = allThreads.length;
    const openCount = allThreads.filter(t => t.status === 'open').length;
    const resolvedCount = allThreads.filter(t => t.status === 'resolved').length;

    const filteredAndSorted = filterThreads(allThreads, filter);

    const selectThread = useCallback((threadId: string | null) => {
        setSelectedThreadId(threadId);
        onThreadSelectRef.current?.(threadId);
    }, []);

    const createThread = useCallback(async (anchor: TextAnchor, initialComment: string): Promise<CommentThread | null> => {
        const wsId = workspaceIdRef.current;
        const path = notePathRef.current;
        if (!path) throw new Error(tr('notes.noNotePath'));
        const sameNote = sameNoteCheck();

        let created: CommentThread;
        try {
            created = await noteCommentsApi.create(wsId, path, anchor, initialComment, rootRef.current);
        } catch (e: any) {
            throw failure(e, 'notes.failedToCreateComment');
        }
        if (!sameNote()) return null;
        setAllThreads(prev => sortThreads([...prev, created]));
        setActionError(null);
        setSelectedThreadId(created.id);
        onThreadSelectRef.current?.(created.id);
        return created;
    }, [sameNoteCheck]);

    /**
     * Shows `next` at once and saves it with `save`. On failure puts the old list back and returns the reason.
     * An answer that comes after another note was opened changes nothing.
     */
    const saveOptimistic = useCallback(async <T,>(
        next: CommentThread[], save: () => Promise<T>, fallbackKey: MessageKey,
    ): Promise<{ ok: true; value: T } | { ok: false; error?: Error }> => {
        const prev = threadsRef.current;
        const sameNote = sameNoteCheck();
        setAllThreads(next);
        let value: T;
        try {
            value = await save();
        } catch (e: any) {
            if (sameNote()) setAllThreads(prev);
            return { ok: false, error: failure(e, fallbackKey) };
        }
        if (!sameNote()) return { ok: false };
        setActionError(null);
        return { ok: true, value };
    }, [sameNoteCheck]);

    /** For resolve, reopen and delete: a failure is shown above the list. */
    const runAction = useCallback(async (
        next: CommentThread[], save: () => Promise<unknown>, fallbackKey: MessageKey,
    ): Promise<boolean> => {
        const sameNote = sameNoteCheck();
        const result = await saveOptimistic(next, save, fallbackKey);
        if (!result.ok && result.error && sameNote()) setActionError(result.error.message);
        return result.ok;
    }, [saveOptimistic, sameNoteCheck]);

    const setStatus = useCallback((threadId: string, status: 'open' | 'resolved') => runAction(
        sortThreads(threadsRef.current.map(t => t.id === threadId ? { ...t, status } : t)),
        () => noteCommentsApi.setStatus(workspaceIdRef.current, notePathRef.current!, threadId, status, rootRef.current),
        status === 'resolved' ? 'notes.failedToResolveThread' : 'notes.failedToReopenThread',
    ), [runAction]);

    const resolveThread = useCallback((threadId: string) => setStatus(threadId, 'resolved'), [setStatus]);
    const reopenThread = useCallback((threadId: string) => setStatus(threadId, 'open'), [setStatus]);

    const deleteThread = useCallback((threadId: string) => {
        setSelectedThreadId(current => current === threadId ? null : current);
        return runAction(
            threadsRef.current.filter(t => t.id !== threadId),
            () => noteCommentsApi.delete(workspaceIdRef.current, notePathRef.current!, threadId, rootRef.current),
            'notes.failedToDeleteThread',
        );
    }, [runAction]);

    const addComment = useCallback(async (threadId: string, content: string) => {
        const tempComment: Comment = {
            id: `temp-c-${Date.now()}`,
            content,
            createdAt: new Date().toISOString(),
        };
        const result = await saveOptimistic(
            threadsRef.current.map(t => t.id === threadId ? { ...t, comments: [...t.comments, tempComment] } : t),
            () => noteCommentsApi.addReply(workspaceIdRef.current, notePathRef.current!, threadId, content, rootRef.current),
            'notes.failedToAddComment',
        );
        if (!result.ok) {
            if (result.error) throw result.error;
            return;
        }
        // Replace temp comment with server response
        const reply = result.value;
        setAllThreads(current =>
            current.map(t =>
                t.id === threadId
                    ? { ...t, comments: t.comments.map(c => c.id === tempComment.id ? reply : c) }
                    : t,
            ),
        );
    }, [saveOptimistic]);

    const editComment = useCallback(async (threadId: string, commentId: string, content: string) => {
        const result = await saveOptimistic(
            threadsRef.current.map(t =>
                t.id === threadId
                    ? { ...t, comments: t.comments.map(c => c.id === commentId ? { ...c, content, updatedAt: new Date().toISOString() } : c) }
                    : t,
            ),
            () => noteCommentsApi.editMessage(workspaceIdRef.current, notePathRef.current!, threadId, commentId, content, rootRef.current),
            'notes.failedToEditComment',
        );
        if (!result.ok && result.error) throw result.error;
    }, [saveOptimistic]);

    const deleteComment = useCallback(async (threadId: string, commentId: string) => {
        // The first message is the comment itself: deleting it deletes the thread.
        if (commentId === threadId) return deleteThread(threadId);
        return runAction(
            threadsRef.current.map(t =>
                t.id === threadId
                    ? { ...t, comments: t.comments.filter(c => c.id !== commentId) }
                    : t,
            ),
            () => noteCommentsApi.deleteReply(workspaceIdRef.current, notePathRef.current!, threadId, commentId, rootRef.current),
            'notes.failedToDeleteComment',
        );
    }, [deleteThread, runAction]);

    const dismissActionError = useCallback(() => setActionError(null), []);

    const reload = useCallback(async () => {
        const path = notePathRef.current;
        if (!path) return;
        lastFetchedPathRef.current = null;
        setError(null);
        await fetchThreads(path);
    }, [fetchThreads]);

    const resolveWithAI = useCallback(async (documentContent: string, userContext?: string): Promise<{ taskId?: string } | void> => {
        const wsId = workspaceIdRef.current;
        const path = notePathRef.current;
        if (!path) throw new Error(tr('notes.noNotePath'));

        setResolveWithAILoading(true);
        const sameNote = sameNoteCheck();
        try {
            // Always enqueue through the server. A chat follow-up cannot carry the resolve-comments context or the
            // `resolve_comment` tool (both are selected per queued task), and the prompt is built server-side from
            // the stored comments so it keeps comment IDs, anchor context, and replies instead of a thinner
            // client-assembled copy.
            const result = await noteCommentsApi.resolveWithAI(wsId, path, documentContent, userContext, rootRef.current);
            if (sameNote()) setActionError(null);
            return { taskId: result.taskId };
        } catch (e: any) {
            if (sameNote()) setActionError(e.message ?? tr('notes.failedToResolveWithAi'));
            throw e;
        } finally {
            setResolveWithAILoading(false);
        }
    }, [sameNoteCheck]);

    return {
        threads: filteredAndSorted,
        allThreads,
        selectedThreadId,
        filter,
        loading,
        error,
        actionError,
        dismissActionError,
        totalCount,
        openCount,
        resolvedCount,
        setFilter,
        selectThread,
        createThread,
        resolveThread,
        reopenThread,
        deleteThread,
        addComment,
        editComment,
        deleteComment,
        reload,
        resolveWithAI,
        resolveWithAILoading,
    };
}
