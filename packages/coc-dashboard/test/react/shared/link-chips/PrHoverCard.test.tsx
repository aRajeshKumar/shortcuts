import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HoverCard, PrCardContent } from '../../../../src/react/shared/link-chips/PrHoverCard';
import { formatRelativeTime } from '../../../../src/react/utils/format';
import { formatTimestamp } from '../../../../src/react/features/pull-requests/pr-utils';

describe('PrCardContent timestamps', () => {
    const createdAt = '2026-01-01T10:00:00Z';
    const mergedAt = '2026-01-03T12:30:00Z';

    it('keeps the opening time and places the merge time beside the merged badge', () => {
        render(<PrCardContent info={{ repoLabel: 'example/repo #1', state: 'merged', createdAt, mergedAt }} />);
        expect(screen.getByTestId('pr-card-meta')).toHaveTextContent(`opened ${formatRelativeTime(createdAt)}`);
        expect(screen.getByTitle(formatTimestamp(createdAt))).toBeInTheDocument();
        const mergeTime = screen.getByTestId('pr-card-merged-at');
        expect(mergeTime).toHaveTextContent(formatRelativeTime(mergedAt));
        expect(mergeTime).toHaveAttribute('title', formatTimestamp(mergedAt));
        expect(mergeTime.previousElementSibling).toBe(screen.getByTestId('pr-card-state'));
    });

    it.each(['open', 'draft', 'closed'] as const)('does not show a merge time for a %s PR', state => {
        render(<PrCardContent info={{ repoLabel: 'example/repo #1', state, createdAt, mergedAt }} />);
        expect(screen.queryByTestId('pr-card-merged-at')).toBeNull();
    });

    it('does not substitute the opening time when the merge time is missing', () => {
        render(<PrCardContent info={{ repoLabel: 'example/repo #1', state: 'merged', createdAt }} />);
        expect(screen.getByTestId('pr-card-meta')).toHaveTextContent('opened');
        expect(screen.queryByTestId('pr-card-merged-at')).toBeNull();
    });
});

describe('HoverCard', () => {
    it('closes when Escape is pressed as soon as the card appears', async () => {
        render(
            <HoverCard card={() => <span>Card</span>}>
                <button>Open</button>
            </HoverCard>,
        );

        const cardAppeared = new Promise<void>(resolve => {
            const observer = new MutationObserver(() => {
                if (!document.querySelector('[role="tooltip"]')) {return;}
                observer.disconnect();
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
                resolve();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });

        fireEvent.mouseEnter(screen.getByTestId('pr-hover-trigger'));
        await cardAppeared;

        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    });
});
