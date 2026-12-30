// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { THREAD_RESULT_PREFIX } from '@plusplusoneplusplus/coc-shared/coc';
import { ConversationArea } from '../../src/react/features/chat/ConversationArea';
import { threadResultRuns } from '../../src/react/features/chat/conversation/threadResultRuns';
import type { ClientConversationTurn } from '../../src/react/types/dashboard';

vi.mock('../../src/react/features/chat/conversation/ConversationTurnBubble', () => ({
    ConversationTurnBubble: ({ turn }: { turn: ClientConversationTurn }) => <div data-testid="original-turn">{turn.content}</div>,
}));
vi.mock('../../src/react/features/chat/hooks/useMessageNavigation', () => ({
    useMessageNavigation: () => ({ currentTurnIndex: null, navHintVisible: false }),
}));

afterEach(cleanup);

function result(turnIndex: number, id = 'thread-a', extra: Record<string, unknown> = {}): ClientConversationTurn {
    return {
        role: 'user', turnIndex, timestamp: '2026-01-15T14:19:00Z', timeline: [],
        content: `${THREAD_RESULT_PREFIX}\n${JSON.stringify({
            title: 'Assess SDK', outcome: 'completed', summary: `PR still open ${turnIndex}`,
            thread: { threadId: id, serverIdentity: 'server' }, ...extra,
        })}`,
    };
}
const empty = (turnIndex: number): ClientConversationTurn => ({
    role: 'assistant', turnIndex, content: '(No text response)', timestamp: '2026-01-15T14:19:00Z', timeline: [],
});

describe('thread result runs', () => {
    it('groups the same thread across hidden empty replies but not visible turns or other threads', () => {
        const typed: ClientConversationTurn = { role: 'user', turnIndex: 6, content: 'hello', timeline: [] };
        expect(threadResultRuns([result(0), empty(1), result(2), result(3, 'thread-b'), result(4, 'thread-b'), typed, result(7)]))
            .toEqual([[0, 2], [3, 4]]);
    });

    it('keeps waiting, failed, unidentifiable, steered and unread results separate', () => {
        expect(threadResultRuns([result(0), result(1, 'thread-a', { outcome: 'waiting' }), result(2), result(3, 'thread-a', { outcome: 'failed' }), result(4)])).toEqual([]);
        const anonymous = result(5, 'thread-a', { thread: {} });
        expect(threadResultRuns([anonymous, anonymous])).toEqual([]);
        expect(threadResultRuns([result(0), { ...result(1), steered: true }, result(2)])).toEqual([]);
        expect(threadResultRuns([result(0), result(1), result(2), result(3)], 2)).toEqual([[0, 1], [2, 3]]);
    });

    it('keeps date dividers between long-separated results', () => {
        expect(threadResultRuns([result(0), { ...result(1), timestamp: '2026-01-15T16:19:00Z' }])).toEqual([]);
    });

    it('folds results, retains every original on expansion, and survives rerender', () => {
        const turns = [result(0), empty(1), result(2)];
        const area = (shown: ClientConversationTurn[], isSelecting = false) => (
            <ConversationArea loading={false} error={null} turns={shown} pendingQueue={[]} isScrolledUp={false}
                scrollRef={createRef<HTMLDivElement>()} onScrollToBottom={() => {}} isPending={false} task={null} fullTask={null}
                onCancel={() => {}} onMoveToTop={() => {}} variant="inline" taskId="t"
                isSelecting={isSelecting} selectedTurns={new Set()} />
        );
        const { rerender } = render(area(turns));
        expect(screen.getByTestId('thread-result-run')).toHaveTextContent('2 results');
        expect(screen.getByTestId('thread-result-run')).toHaveTextContent('PR still open 2');
        expect(screen.queryAllByTestId('original-turn')).toHaveLength(0);
        fireEvent.click(screen.getByTestId('thread-result-run'));
        expect(screen.getAllByTestId('original-turn')).toHaveLength(2);
        rerender(area([...turns, result(3)]));
        expect(screen.getAllByTestId('original-turn')).toHaveLength(3);
        rerender(area(turns, true));
        expect(screen.queryByTestId('thread-result-run')).toBeNull();
        expect(screen.getAllByTestId('original-turn')).toHaveLength(2);
    });
});
