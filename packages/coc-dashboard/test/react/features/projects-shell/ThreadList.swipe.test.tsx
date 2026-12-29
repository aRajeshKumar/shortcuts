/**
 * Thread rows on a phone: swipe left for Pin and Resolve, as in the iOS app.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThreadList, type ThreadItem } from '../../../../src/react/features/projects-shell/ThreadList';

const view = vi.hoisted(() => ({ mobile: true }));
vi.mock('../../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: view.mobile }),
}));

const items: ThreadItem[] = [{ id: 'a', title: 'Fix export', subtitle: '', state: 'done' }];
const actions = { onOpen: vi.fn(), onPin: vi.fn(), onMark: vi.fn() };

function swipe(from: number, to: number) {
    const row = screen.getByTestId('projects-panel-thread-item');
    fireEvent.touchStart(row, { touches: [{ clientX: from, clientY: 300 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: to, clientY: 302 }] });
    fireEvent.touchEnd(row, { changedTouches: [{ clientX: to, clientY: 302 }] });
}

function tap(target: Element) {
    fireEvent.touchStart(target, { touches: [{ clientX: 200, clientY: 300 }] });
    fireEvent.touchEnd(target, { changedTouches: [{ clientX: 200, clientY: 300 }] });
    fireEvent.click(target);
}

describe('thread row swipes', () => {
    afterEach(() => { view.mobile = true; vi.clearAllMocks(); });

    it('shows Pin and Resolve on a swipe left, and runs the one tapped', () => {
        render(<ThreadList items={items} taskId={null} actions={actions} />);
        swipe(300, 150);
        expect(screen.getByTestId('swipe-row-actions').textContent).toBe('PinResolve');
        tap(screen.getByTestId('swipe-row-action-resolve'));
        expect(actions.onMark).toHaveBeenCalledWith('a', true);
        expect(screen.queryByTestId('swipe-row-actions')).toBeNull();
    });

    it('closes an open row on a tap, without opening the thread', () => {
        render(<ThreadList items={items} taskId={null} actions={actions} />);
        swipe(300, 150);
        tap(screen.getByTestId('projects-panel-thread-row'));
        expect(screen.queryByTestId('swipe-row-actions')).toBeNull();
        expect(actions.onOpen).not.toHaveBeenCalled();
    });

    it('does not open a thread from a swipe-generated click or leave a cancelled swipe open', () => {
        render(<ThreadList items={items} taskId={null} actions={actions} />);
        const row = screen.getByTestId('projects-panel-thread-item');
        fireEvent.touchStart(row, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(row, { touches: [{ clientX: 260, clientY: 300 }] });
        fireEvent.touchEnd(row, { changedTouches: [{ clientX: 260, clientY: 300 }] });
        fireEvent.click(screen.getByTestId('projects-panel-thread-row'));
        expect(actions.onOpen).not.toHaveBeenCalled();

        fireEvent.touchStart(row, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(row, { touches: [{ clientX: 150, clientY: 300 }] });
        fireEvent.touchCancel(row);
        expect(screen.queryByTestId('swipe-row-actions')).toBeNull();
    });

    it('keeps a swipe on the row from the page, but passes a swipe right on a closed row', () => {
        const pageEnd = vi.fn();
        render(<div onTouchEnd={pageEnd}><ThreadList items={items} taskId={null} actions={actions} /></div>);
        swipe(300, 150);
        swipe(150, 300);
        expect(pageEnd).not.toHaveBeenCalled();
        expect(screen.queryByTestId('swipe-row-actions')).toBeNull();
        swipe(100, 250);
        expect(pageEnd).toHaveBeenCalledTimes(1);
    });

    it('does not swipe on wide screens', () => {
        view.mobile = false;
        render(<ThreadList items={items} taskId={null} actions={actions} />);
        swipe(300, 150);
        expect(screen.queryByTestId('swipe-row-actions')).toBeNull();
    });
});
