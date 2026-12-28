/**
 * Select turns: the action bar shows as soon as select mode is on.
 *
 * @vitest-environment jsdom
 */
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConversationArea } from '../../../src/react/features/chat/ConversationArea';
import type { ClientConversationTurn } from '../../../src/react/types/dashboard';

vi.mock('../../../src/react/features/chat/conversation/ConversationTurnBubble', () => ({
    ConversationTurnBubble: (props: any) => <div>{props.turn.content}</div>,
}));
vi.mock('../../../src/react/features/chat/hooks/useMessageNavigation', () => ({
    useMessageNavigation: () => ({ currentTurnIndex: null, navHintVisible: false }),
}));

afterEach(cleanup);

const turns: ClientConversationTurn[] = [
    { role: 'user', turnIndex: 0, content: 'question', timeline: [] },
    { role: 'assistant', turnIndex: 1, content: 'answer', timeline: [] },
];

function renderSelecting(selected: number[], onCancelSelection = () => {}) {
    render(
        <ConversationArea loading={false} error={null} turns={turns} pendingQueue={[]} isScrolledUp={false} scrollRef={createRef<HTMLDivElement>()}
            onScrollToBottom={() => {}} isPending={false} task={{ status: 'completed' }} fullTask={null} onCancel={() => {}} onMoveToTop={() => {}}
            variant="inline" taskId="t" isSelecting selectedTurns={new Set(selected)} onCancelSelection={onCancelSelection} />,
    );
}

describe('ConversationArea select mode', () => {
    it('explains itself with nothing selected and can be left', () => {
        const onCancel = vi.fn();
        renderSelecting([], onCancel);
        expect(screen.getByTestId('selection-action-bar').textContent).toContain('Click messages to select them');
        expect(screen.queryByTestId('copy-selected-html-btn')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }));
        expect(onCancel).toHaveBeenCalledOnce();
    });

    it('shows the count and Copy HTML once a turn is selected', () => {
        renderSelecting([0]);
        expect(screen.getByTestId('selection-action-bar').textContent).toContain('1 turn selected');
        expect(screen.getByTestId('copy-selected-html-btn')).toBeTruthy();
    });

    it('names the checkboxes counting from 1', () => {
        renderSelecting([]);
        expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-label')))
            .toEqual(['Select turn 1', 'Select turn 2']);
    });
});
