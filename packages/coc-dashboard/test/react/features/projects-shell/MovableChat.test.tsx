/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MovableChat } from '../../../../src/react/features/projects-shell/MovableChat';

afterEach(cleanup);

function sized(element: Element, height: () => number) {
    Object.defineProperty(element, 'scrollHeight', { configurable: true, get: height });
    Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 100 });
}

describe('MovableChat', () => {
    it.each([
        ['the end stays at the end', 500, 900],
        ['the part being read stays in view', 250, 450],
    ])('moves the same elements into the slot and back: %s', (_name, from, inSlot) => {
        const slot = document.body.appendChild(document.createElement('div'));
        const view = (at: HTMLElement | null) => <main><MovableChat slot={at}><div data-testid="log" /></MovableChat></main>;
        const { rerender, unmount } = render(view(null));
        const log = screen.getByTestId('log');
        sized(log, () => (slot.contains(log) ? 1000 : 600));
        log.scrollTop = from;

        rerender(view(slot));
        expect(slot).toContainElement(log);
        expect(log.scrollTop).toBe(inSlot);
        rerender(view(null));
        expect(screen.getByRole('main')).toContainElement(log);
        expect(log.scrollTop).toBe(from);

        rerender(view(slot));
        unmount();
        expect(slot.childElementCount).toBe(0);
        slot.remove();
    });
});
