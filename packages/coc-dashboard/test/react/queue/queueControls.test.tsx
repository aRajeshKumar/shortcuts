/** @vitest-environment jsdom */
/**
 * The queue panel's cancel takes one task, and its message, out of the queue. Nothing puts texts back in a composer
 * there, so the other messages the user typed into that chat stay waiting: StopChat with `keepQueued`.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelQueuedTask } from '../../../src/react/queue/queueControls';
import { useChatListQueueControls } from '../../../src/react/features/chat/hooks/useChatListQueueControls';

const { stopChat } = vi.hoisted(() => ({ stopChat: vi.fn(async () => ({ restoredMessages: [] })) }));
vi.mock('../../../src/react/api/chatRpc', () => ({ chatRpc: () => ({ stopChat }) }));

afterEach(() => { stopChat.mockClear(); });

describe('the queue panel cancel', () => {
    it("stops the task's chat and keeps the other waiting messages", async () => {
        await cancelQueuedTask({ stopChat } as never, 't1', 'not needed');
        expect(stopChat.mock.calls).toEqual([[{ id: 'queue_t1', reason: 'not needed', keepQueued: true }]]);
    });

    it("sends keepQueued from the chat list's queue section", async () => {
        const fetchQueue = vi.fn();
        const { result } = renderHook(() => useChatListQueueControls({
            workspaceId: 'ws', now: 0, onPauseResume: vi.fn(), onSetTaskDelay: vi.fn(), onSkipTaskDelay: vi.fn(),
            fetchQueue, cloneClient: {} as never,
        } as never));
        await act(() => result.current.handleCancel('t2'));
        expect(stopChat.mock.calls).toEqual([[{ id: 'queue_t2', reason: '', keepQueued: true }]]);
        expect(fetchQueue).toHaveBeenCalledTimes(1);
    });
});
