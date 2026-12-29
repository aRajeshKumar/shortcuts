/**
 * useStickToBottom tells the user scrolling up from the browser moving a
 * scroller that got taller: only the first one releases the pin.
 */
import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useStickToBottom } from '../../../src/react/features/chat/hooks/useStickToBottom';

/** A scroller whose sizes the test sets; the browser clamps scrollTop like a real one. */
function scroller(sizes: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
    const el = document.createElement('div');
    Object.defineProperty(el, 'scrollHeight', { get: () => sizes.scrollHeight });
    Object.defineProperty(el, 'clientHeight', { get: () => sizes.clientHeight });
    Object.defineProperty(el, 'scrollTop', {
        get: () => sizes.scrollTop,
        set: (value: number) => { sizes.scrollTop = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight)); },
    });
    document.body.appendChild(el);
    return el;
}

function pinned(sizes: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
    const el = scroller(sizes);
    const { result } = renderHook(() => useStickToBottom({ current: el }, 'chat', true));
    expect(result.current.isPinned()).toBe(true);
    return { el, result };
}

describe('useStickToBottom', () => {
    it('stays on the newest message when a taller scroller moves up and content grows before the scroll event', () => {
        const sizes = { scrollHeight: 2641, clientHeight: 495, scrollTop: 2146 };
        const { el, result } = pinned(sizes);
        // The layout gets taller: the browser clamps the bottom position up 11 px.
        sizes.clientHeight = 550;
        sizes.scrollTop = 2135;
        // Space under the newest message arrives before the scroll event fires.
        sizes.scrollHeight = 2953;
        el.dispatchEvent(new Event('scroll'));

        expect(result.current.isPinned()).toBe(true);
        expect(sizes.scrollTop).toBe(2953 - 550);
    });

    it('lets go when the user scrolls up', () => {
        const sizes = { scrollHeight: 2953, clientHeight: 550, scrollTop: 2403 };
        const { el, result } = pinned(sizes);
        sizes.scrollTop = 2003;
        el.dispatchEvent(new Event('scroll'));

        expect(result.current.isPinned()).toBe(false);
        expect(sizes.scrollTop).toBe(2003);
    });

    it('lets go when the user scrolls up further than the scroller grew', () => {
        const sizes = { scrollHeight: 2641, clientHeight: 495, scrollTop: 2146 };
        const { el, result } = pinned(sizes);
        sizes.clientHeight = 550;
        sizes.scrollTop = 1800;
        sizes.scrollHeight = 2953;
        el.dispatchEvent(new Event('scroll'));

        expect(result.current.isPinned()).toBe(false);
        expect(sizes.scrollTop).toBe(1800);
    });
});
