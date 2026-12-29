import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HoverCard } from '../../../../src/react/shared/link-chips/PrHoverCard';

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
