/**
 * Tests for ConversationTurnBubble — visual redesign:
 * - User turns render as a right-aligned soft-gray bubble with a trailing "Y" avatar.
 * - Assistant / script turns show an avatar tile to the left of a borderless body.
 * - Role label is screen-reader-only (visual identity comes from layout + avatar).
 * - Message action bars float above the upper-right edge on hover.
 * - Pinned user turns get an amber bubble background plus a leading pin icon.
 * - Error assistant turns get a red avatar.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { ConversationTurnBubble } from '../../src/react/features/chat/conversation/ConversationTurnBubble';
import type { ClientConversationTurn } from '../../src/react/types/dashboard';

vi.mock('../../src/react/hooks/preferences/useDisplaySettings', () => ({
    useDisplaySettings: () => ({}),
}));

vi.mock('../../src/react/shared/MarkdownView', () => ({
    MarkdownView: ({ html }: { html: string }) => (
        <div data-testid="markdown-view" className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />
    ),
}));

function makeTurn(overrides: Partial<ClientConversationTurn> = {}): ClientConversationTurn {
    return {
        role: 'user',
        content: 'Hello world',
        timestamp: '2026-01-15T10:30:00Z',
        streaming: false,
        timeline: [],
        ...overrides,
    };
}

describe('ConversationTurnBubble redesign — user bubble surface', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('pinned user bubble renders a leading 📌 marker outside the bubble surface', () => {
        const { container } = render(
            <ConversationTurnBubble turn={makeTurn({ role: 'user', pinnedAt: '2026-01-15T10:31:00Z' })} />
        );
        const bubble = container.querySelector('.turn-bubble') as HTMLElement;
        const pin = bubble.querySelector('span[title="Pinned"]') as HTMLElement;
        expect(pin).toBeTruthy();
        expect(pin.textContent).toBe('📌');
    });
});

describe('ConversationTurnBubble redesign — meta row hover behavior', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('user meta row is absolutely positioned and hidden until hover', () => {
        const { container } = render(<ConversationTurnBubble turn={makeTurn({ role: 'user' })} />);
        const bubble = container.querySelector('.turn-bubble') as HTMLElement;
        const headerRow = bubble.querySelector('.flex.items-center') as HTMLElement;
        expect(headerRow).toBeTruthy();
        expect(headerRow.className).toContain('absolute');
        expect(headerRow.className).toContain('opacity-0');
        expect(headerRow.className).toContain('group-hover:opacity-100');
    });

    it('assistant action bar floats over the reply and is hidden until hover', () => {
        const { container } = render(<ConversationTurnBubble turn={makeTurn({ role: 'assistant' })} />);
        const body = container.querySelector('.turn-body') as HTMLElement;
        const bar = body.querySelector('[data-testid="turn-action-bar"]') as HTMLElement;
        expect(bar.className).toContain('absolute');
        expect(bar.className).toContain('opacity-0');
        expect(bar.className).toContain('group-hover:opacity-100');
    });

    it.each(['user', 'assistant'] as const)('places the %s action bar on the upper-right edge', role => {
        const { container } = render(<ConversationTurnBubble turn={makeTurn({ role })} />);
        const bar = container.querySelector('[data-testid="turn-action-bar"]') as HTMLElement;
        expect(bar.className).toContain('-top-4');
        expect(bar.className).toContain('right-2');
        expect(bar.className).toContain('border');
        expect((bar.querySelector('[data-testid="turn-more-menu"]') as HTMLElement).className).toContain('right-0');
        expect(bar.querySelector('.bubble-copy-btn')).toBeTruthy();
    });

    it.each(['user', 'assistant'] as const)('shows a relative time in the %s action bar', role => {
        vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-01-15T10:35:00Z').getTime());
        const { getByTestId } = render(<ConversationTurnBubble turn={makeTurn({ role })} />);
        expect(getByTestId('turn-relative-time').textContent).toBe('5m ago');
        expect(getByTestId('turn-relative-time').closest('[data-testid="turn-action-bar"]')).toBeTruthy();
    });

    it('omits relative time when the message has no timestamp', () => {
        const { queryByTestId } = render(<ConversationTurnBubble turn={makeTurn({ timestamp: undefined })} />);
        expect(queryByTestId('turn-relative-time')).toBeNull();
    });

    it('refreshes the relative time when the action bar is revealed', () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-01-15T10:35:00Z').getTime());
        const { getByTestId } = render(<ConversationTurnBubble turn={makeTurn()} />);
        now.mockReturnValue(new Date('2026-01-15T10:40:00Z').getTime());
        fireEvent.mouseEnter(getByTestId('turn-action-bar').parentElement!);
        expect(getByTestId('turn-relative-time').textContent).toBe('10m ago');
    });
});
