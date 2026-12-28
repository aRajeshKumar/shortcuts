/**
 * usePinnedThreads — chats pinned outside projects on this server, newest pin first.
 *
 * Chats come from ListChats (pinned only, with row detail) and re-read when the server signals a chat
 * change or a pin changes here.
 */

import { useCallback, useEffect, useState } from 'react';
import { ChatService, type Chat } from '@plusplusoneplusplus/coc-api';
import { createRpcClient, rpcTargetForBaseUrl } from '../../api/rpc';
import { getSpaCocClient } from '../../api/cocClient';
import { setChatPinned } from '../../api/chatUpdates';
import {
    GLOBAL_WORKSPACE_ID, THREAD_PINS_CHANGED_EVENT, chatHash, chatTitle, notifyThreadPinsChanged, threadState,
    type ProcessSummaryLike, type ThreadState,
} from './projectsModel';
import { summaryFromChat } from '../../api/chatRecords';
import { startLiveRead } from '../../api/liveRead';

/** Most pinned chats read at once. */
export const PINNED_CHATS_LIMIT = 200;
const REFRESH_MS = 15_000;
const SIGNALLED_REFRESH_MS = 60_000;
// A streaming chat signals every second; the Pinned list needs no faster reads than this.
const SIGNAL_GAP_MS = 5_000;

export interface PinnedThread {
    /** Unique in the list: the chat id. */
    key: string;
    /** The chat id. */
    threadId: string;
    title: string;
    state: ThreadState;
    /** ISO pin time. */
    pinnedAt: string;
    /** Opens the chat in its workspace. */
    href: string;
}

/** A pinned chat as ListChats answers it. */
export interface PinnedChatRow {
    projectId: string;
    summary: ProcessSummaryLike;
}

function pinTime(iso: string | undefined): number {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) ? t : 0;
}

/** Build the sidebar list from pinned chats outside projects. */
export function buildPinnedThreads(chats: readonly PinnedChatRow[]): PinnedThread[] {
    const out: PinnedThread[] = [];
    for (const { projectId, summary } of chats) {
        if (projectId || !summary.pinnedAt || summary.archived) continue;
        const workspaceId = summary.workspaceId || GLOBAL_WORKSPACE_ID;
        out.push({ key: summary.id, threadId: summary.id, title: chatTitle(summary), state: threadState(summary), pinnedAt: summary.pinnedAt, href: chatHash(workspaceId, summary.id) });
    }
    return out.sort((a, b) => pinTime(b.pinnedAt) - pinTime(a.pinnedAt));
}

/** A ListChats row as the sidebar keeps it. */
export function pinnedChatRow(chat: Chat): PinnedChatRow {
    return { projectId: chat.projectId, summary: summaryFromChat(chat) as unknown as ProcessSummaryLike };
}

export interface PinnedThreadsState {
    threads: PinnedThread[];
    /** Unpin one; it leaves the list at once and comes back if the server refuses. */
    unpin: (thread: PinnedThread) => Promise<void>;
}

export function usePinnedThreads(): PinnedThreadsState {
    const [chats, setChats] = useState<PinnedChatRow[]>([]);
    // Unpinned here, ahead of the next read.
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
    useEffect(() => {
        let mounted = true;
        const rpc = createRpcClient(ChatService, rpcTargetForBaseUrl());
        const live = startLiveRead({
            everyMs: REFRESH_MS,
            signals: { client: getSpaCocClient(), topics: ['chats'], gapMs: SIGNAL_GAP_MS, everyMs: SIGNALLED_REFRESH_MS },
            // A failed read keeps the last list.
            read: async () => {
                const res = await rpc.listChats({ pinnedOnly: true, includeDone: true, includeDetail: true, pageSize: PINNED_CHATS_LIMIT });
                if (!mounted) return;
                setChats(res.chats.map(pinnedChatRow));
                setHidden(new Set());
            },
        });
        window.addEventListener(THREAD_PINS_CHANGED_EVENT, live.refresh);
        return () => {
            mounted = false;
            live.stop();
            window.removeEventListener(THREAD_PINS_CHANGED_EVENT, live.refresh);
        };
    }, []);

    const unpin = useCallback(async (thread: PinnedThread) => {
        setHidden(prev => new Set([...prev, thread.key]));
        try {
            await setChatPinned(thread.threadId, false);
            notifyThreadPinsChanged();
        } catch (err) {
            setHidden(prev => { const next = new Set(prev); next.delete(thread.key); return next; });
            throw err;
        }
    }, []);

    const threads = buildPinnedThreads(chats).filter(t => !hidden.has(t.key));
    return { threads, unpin };
}
