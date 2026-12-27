/** @vitest-environment jsdom */
import { emitServerChange } from '../../helpers/server-changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { RepoGroupChatFeedQuery, RepoGroupChatStatus } from '@plusplusoneplusplus/coc-shared/coc';
import { getCocClientFor } from '../../../src/react/api/cocClient';
import { patchSeenState } from '../../../src/react/hooks/preferences/seenStateApi';
import { allRepoGroupChatRows } from '../../../src/react/repos/repoGroupChatFeed';
import { resetRepoGroupChatFeedCacheForTests, useRepoGroupChatFeed } from '../../../src/react/repos/useRepoGroupChatFeed';
import { serverFeed, type FeedChat } from './server-feed';

const api = vi.hoisted(() => ({ getRepoGroupChats: vi.fn() }));
vi.mock('../../../src/react/repos/repoGroupService', () => api);

describe('feed -> hook search refresh', () => {
    let chats: FeedChat[];
    const start = Date.parse('2026-01-01T00:00:00Z');

    beforeEach(() => {
        vi.clearAllMocks();
        resetRepoGroupChatFeedCacheForTests();
        chats = [];
        api.getRepoGroupChats.mockImplementation(async (groupId: string, query: RepoGroupChatFeedQuery) => {
            // The server takes no more than 200 at once.
            expect(query.limit ?? 0).toBeLessThanOrEqual(200);
            return serverFeed(groupId, ['a', 'b'], chats, query);
        });
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    function seed(statuses: RepoGroupChatStatus[], count = 7) {
        for (let i = 0; i < count; i++) {
            chats.push({ id: `chat-${i}`, owner: i % 2 ? 'b' : 'a', status: statuses[i % statuses.length], at: start + (count - i) * 60_000 });
        }
    }

    it.each([
        { statuses: ['queued'] as RepoGroupChatStatus[], baseUrl: undefined },
        { statuses: ['running'] as RepoGroupChatStatus[], baseUrl: undefined },
        { statuses: ['running', 'queued', 'completed', 'failed', 'cancelled'] as RepoGroupChatStatus[], baseUrl: undefined },
        { statuses: ['queued'] as RepoGroupChatStatus[], baseUrl: 'https://owner.example' },
        { statuses: ['running', 'queued', 'completed', 'failed', 'cancelled'] as RepoGroupChatStatus[], baseUrl: 'https://owner.example' },
    ])('retains three loaded $statuses pages on live and committed read-state refresh at $baseUrl', async ({ statuses, baseUrl }) => {
        seed(statuses);
        // Seen state goes over ProjectService; the chat-list shim routes to a seenState fake on the client.
        const owner = getCocClientFor(baseUrl) as unknown as { seenState: { updateMany: (...args: any[]) => Promise<Record<string, string>> } };
        owner.seenState = { updateMany: async () => ({}) };
        const seen = vi.spyOn(owner.seenState, 'updateMany').mockImplementation(async (_owner, entries) => {
            for (const entry of entries) chats.find(chat => chat.id === entry.processId)!.seenAt = Date.parse(entry.seenAt);
            return {};
        });
        const { result } = renderHook(() => useRepoGroupChatFeed({
            groupId: 'group-ai', serverKey: baseUrl ? 'server-one' : 'local', baseUrl,
            enabled: true, pageSize: 2, filters: { q: 'cobalt', statuses },
        }));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        const rows = () => allRepoGroupChatRows(result.current.model!).sort((a, b) =>
            b.item.lastActivityAt - a.item.lastActivityAt || a.key.localeCompare(b.key));
        for (const size of [4, 6]) {
            await act(async () => { await result.current.loadMore(); });
            expect(rows().map(row => row.canonicalId)).toEqual(Array.from({ length: size }, (_, i) => `chat-${i}`));
        }
        expect(api.getRepoGroupChats.mock.calls.map(call => call[1].limit)).toEqual([2, 2, 2]);
        expect(result.current.model?.hasMore).toBe(true);
        const loadedKeys = rows().map(row => row.key);
        const cursor = result.current.model?.nextCursor;
        const unread = result.current.model?.counts.unread;
        await act(async () => {
            await patchSeenState('a', [{ processId: 'chat-2', seenAt: new Date(start + 5 * 60_000).toISOString() }], { baseUrl });
        });
        await waitFor(() => expect(api.getRepoGroupChats).toHaveBeenCalledTimes(4));
        await act(async () => { await api.getRepoGroupChats.mock.results[3].value; });
        await waitFor(() => expect(rows()).toHaveLength(6));
        expect(rows().map(row => row.key)).toEqual(loadedKeys);
        expect(api.getRepoGroupChats.mock.calls[3][1]).toEqual({ q: 'cobalt', statuses, limit: 6 });
        expect(seen).toHaveBeenCalledWith('a', expect.any(Array), { signal: undefined });
        expect(result.current.model?.counts.unread).toBe(unread! - (statuses.includes('completed') ? 1 : 0));
        expect(result.current.model?.nextCursor).toBe(cursor);

        chats.find(chat => chat.id === 'chat-5')!.at = start + 20 * 60_000;
        act(() => {
            emitServerChange('chats', ['b'], ['chat-5'], baseUrl ?? '');
        });
        await waitFor(() => expect(api.getRepoGroupChats).toHaveBeenCalledTimes(5));
        await waitFor(() => expect(rows()[0].canonicalId).toBe('chat-5'));
        expect(rows().map(row => row.canonicalId)).toEqual(['chat-5', 'chat-0', 'chat-1', 'chat-2', 'chat-3', 'chat-4']);
        expect(api.getRepoGroupChats.mock.calls[4][1]).toEqual({ q: 'cobalt', statuses, limit: 6 });
        expect(new Set(rows().map(row => row.key)).size).toBe(6);
        expect(result.current.model?.nextCursor).not.toBe(cursor);
        expect(rows().filter(row => row.section !== 'history').every(row => row.queueTaskId === `${row.canonicalId}-task`)).toBe(true);
        await act(async () => { await result.current.loadMore(); });
        expect(rows()).toHaveLength(7);
        expect(result.current.model?.hasMore).toBe(false);
        expect(api.getRepoGroupChats.mock.calls.every(call => call[2] === baseUrl)).toBe(true);
    });

    it('caps retained active search depth at the server maximum and continues from the refreshed cursor', async () => {
        seed(['queued'], 205);
        const { result } = renderHook(() => useRepoGroupChatFeed({
            groupId: 'group-ai', serverKey: 'local', enabled: true, pageSize: 100, filters: { q: 'cobalt' },
        }));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        await act(async () => { await result.current.loadMore(); });
        await act(async () => { await result.current.loadMore(); });
        expect(result.current.model?.queued).toHaveLength(205);
        await act(async () => { await result.current.refresh(); });
        expect(api.getRepoGroupChats.mock.calls[3][1]).toEqual({ q: 'cobalt', limit: 200 });
        expect(result.current.model?.queued).toHaveLength(200);
        expect(result.current.model?.hasMore).toBe(true);
        await act(async () => { await result.current.loadMore(); });
        expect(result.current.model?.queued).toHaveLength(205);
    });

    it.each([undefined, '  '])('retains non-search history depth without including the unpaginated active section for query %s', async q => {
        seed(['queued'], 12);
        for (let i = 0; i < 5; i++) {
            chats.push({ id: `history-${i}`, owner: 'a', status: 'completed', at: start });
        }
        const { result } = renderHook(() => useRepoGroupChatFeed({
            groupId: 'group-ai', serverKey: 'local', enabled: true, pageSize: 2, filters: { q },
        }));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        await act(async () => { await result.current.loadMore(); });
        expect(result.current.model?.history).toHaveLength(4);
        expect(result.current.model?.queued).toHaveLength(12);
        await act(async () => { await result.current.refresh(); });
        expect(api.getRepoGroupChats.mock.calls[2][1]).toEqual({ q, limit: 4 });
        expect(result.current.model?.history).toHaveLength(4);
        expect(result.current.model?.queued).toHaveLength(12);
    });
});
