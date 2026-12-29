/**
 * usePhoneSwipe: which touches count as a page swipe, and which belong to what
 * is under the finger.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { usePhoneSwipe } from '../../../src/react/hooks/ui/usePhoneSwipe';

const view = vi.hoisted(() => ({ mobile: true }));
vi.mock('../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: view.mobile }),
}));

const left = vi.fn();
const right = vi.fn();
const outerLeft = vi.fn();
const outerRight = vi.fn();
const preview = vi.fn();

function Page() {
    const outer = usePhoneSwipe({ onSwipeLeft: outerLeft, onSwipeRight: outerRight, onSwipeMove: preview });
    const inner = usePhoneSwipe({ onSwipeLeft: left });
    return (
        <div {...outer}>
            <div {...inner}>
                <p data-testid="text">text</p>
                <input data-testid="input" />
                <div data-own-swipe><span data-testid="row">row</span></div>
                <pre data-testid="code" style={{ overflowX: 'auto' }}>code</pre>
            </div>
        </div>
    );
}

function swipe(id: string, from: [number, number], to: [number, number]) {
    const target = screen.getByTestId(id);
    fireEvent.touchStart(target, { touches: [{ clientX: from[0], clientY: from[1] }] });
    fireEvent.touchEnd(target, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
}

describe('usePhoneSwipe', () => {
    afterEach(() => { view.mobile = true; vi.clearAllMocks(); });

    it('lets the inner page win, and passes on the direction it does not take', () => {
        render(<Page />);
        swipe('text', [300, 300], [150, 310]);
        expect(left).toHaveBeenCalledTimes(1);
        expect(outerLeft).not.toHaveBeenCalled();
        swipe('text', [100, 300], [250, 310]);
        expect(outerRight).toHaveBeenCalledTimes(1);
    });

    it('previews only a swipe not claimed by the inner page and clears on cancel', () => {
        render(<Page />);
        const target = screen.getByTestId('text');
        fireEvent.touchStart(target, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(target, { touches: [{ clientX: 220, clientY: 300 }] });
        expect(preview).not.toHaveBeenCalledWith(-80);
        fireEvent.touchCancel(target);
        fireEvent.touchStart(target, { touches: [{ clientX: 100, clientY: 300 }] });
        fireEvent.touchMove(target, { touches: [{ clientX: 180, clientY: 300 }] });
        expect(preview).toHaveBeenLastCalledWith(80);
        fireEvent.touchCancel(target);
        expect(preview).toHaveBeenLastCalledWith(null);
    });

    it('ignores short, slanted and screen-edge touches', () => {
        render(<Page />);
        swipe('text', [300, 300], [270, 300]);
        swipe('text', [300, 300], [200, 400]);
        swipe('text', [5, 300], [200, 300]);
        expect(left).not.toHaveBeenCalled();
        expect(outerRight).not.toHaveBeenCalled();
    });

    it('keeps the time limit for pages without a drag preview', () => {
        vi.useFakeTimers();
        try {
            render(<Page />);
            const target = screen.getByTestId('text');
            fireEvent.touchStart(target, { touches: [{ clientX: 300, clientY: 300 }] });
            vi.advanceTimersByTime(800);
            fireEvent.touchEnd(target, { changedTouches: [{ clientX: 150, clientY: 300 }] });
            expect(left).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('leaves text fields, swipeable rows and sideways scrollers alone', () => {
        render(<Page />);
        swipe('input', [300, 300], [150, 300]);
        swipe('row', [300, 300], [150, 300]);
        const code = screen.getByTestId('code');
        Object.defineProperties(code, { scrollWidth: { value: 600 }, clientWidth: { value: 200 } });
        swipe('code', [300, 300], [150, 300]);
        expect(left).not.toHaveBeenCalled();
        expect(outerLeft).not.toHaveBeenCalled();
        // Already at its start, so a swipe right is free for the page.
        swipe('code', [100, 300], [250, 300]);
        expect(outerRight).toHaveBeenCalledTimes(1);
    });

    it('does nothing on wide screens', () => {
        view.mobile = false;
        render(<Page />);
        swipe('text', [300, 300], [150, 300]);
        expect(left).not.toHaveBeenCalled();
    });
});
