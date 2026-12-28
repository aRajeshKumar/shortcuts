/**
 * usePinnedThreads reads pinned chats outside projects and unpins at once.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor, cleanup } from '@testing-library/react';
import { create } from '@bufbuild/protobuf';
import { ChatKind, ChatListDetailSchema, ChatSchema } from '@plusplusoneplusplus/coc-api';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';

const listChats = vi.fn();
const setChatPinned = vi.fn();

vi.mock('../../../../src/react/api/rpc', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../../src/react/api/rpc')>()),
    createRpcClient: () => ({ listChats }),
}));
vi.mock('../../../../src/react/api/chatUpdates', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../../src/react/api/chatUpdates')>()),
    setChatPinned: (...args: unknown[]) => setChatPinned(...args),
}));
vi.mock('../../../../src/react/api/serverChanges', () => ({
    subscribeServerChanges: () => () => {},
    serverChangesLive: () => true,
}));
vi.mock('../../../../src/react/api/cocClient', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../../src/react/api/cocClient')>()),
    getSpaCocClient: () => ({ options: { baseUrl: '', apiBasePath: '/api', fetch: vi.fn() } }),
}));

import { usePinnedThreads } from '../../../../src/react/features/projects-shell/usePinnedThreads';
import { notifyThreadPinsChanged } from '../../../../src/react/features/projects-shell/projectsModel';

const pinnedChat = (id: string, workspaceId: string, pinnedAt: string, projectId = '') => create(ChatSchema, {
    id, kind: ChatKind.THREAD, title: id, projectId,
    detail: create(ChatListDetailSchema, { workspaceId, status: 'completed', pinnedAt: timestampFromDate(new Date(pinnedAt)) }),
});

describe('usePinnedThreads', () => {
    beforeEach(() => {
        listChats.mockReset().mockResolvedValue({ chats: [pinnedChat('t1', 'global-workspace-00', '2026-12-12T08:00:00Z')] });
        setChatPinned.mockReset().mockResolvedValue({});
    });
    afterEach(cleanup);

    it('requests pinned chats outside projects and excludes project chats from results', async () => {
        listChats.mockResolvedValue({ chats: [
            pinnedChat('t1', 'global-workspace-00', '2026-12-12T08:00:00Z'),
            pinnedChat('t2', 'repo-a', '2026-12-12T09:00:00Z', 'group-p'),
        ] });
        const { result } = renderHook(() => usePinnedThreads());
        await waitFor(() => expect(result.current.threads).toHaveLength(1));
        expect(listChats).toHaveBeenCalledWith(expect.objectContaining({ pinnedOnly: true, includeDone: true, includeDetail: true }));
        expect(listChats.mock.calls[0][0].allProjects).not.toBe(true);
        expect(result.current.threads.map(t => t.threadId)).toEqual(['t1']);
    });

    it('reads again when a pin changes here', async () => {
        renderHook(() => usePinnedThreads());
        await waitFor(() => expect(listChats).toHaveBeenCalledTimes(1));
        act(() => notifyThreadPinsChanged());
        await waitFor(() => expect(listChats).toHaveBeenCalledTimes(2));
    });

    it('unpins a chat', async () => {
        const { result } = renderHook(() => usePinnedThreads());
        await waitFor(() => expect(result.current.threads).toHaveLength(1));
        const [chatRow] = result.current.threads;
        await act(() => result.current.unpin(chatRow));
        expect(setChatPinned).toHaveBeenCalledWith('t1', false);
    });

    it('puts a thread back when the server refuses the unpin', async () => {
        setChatPinned.mockRejectedValue(new Error('offline'));
        const { result } = renderHook(() => usePinnedThreads());
        await waitFor(() => expect(result.current.threads).toHaveLength(1));
        await act(async () => { await expect(result.current.unpin(result.current.threads[0])).rejects.toThrow('offline'); });
        expect(result.current.threads.map(t => t.threadId)).toEqual(['t1']);
    });
});
