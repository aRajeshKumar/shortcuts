/** The tasks that wait for a thread's current one, above its composer. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UpNextHold } from '@plusplusoneplusplus/coc-api';
import { describe, expect, it, vi } from 'vitest';
import { UpNext } from '../../../src/react/features/chat/UpNext';
import { NewThreadContext } from '../../../src/react/features/chat/NewThreadContext';

const task = (id: string, files: string[] = []) => ({ id, text: `Task ${id}`, files });
const tasks = [task('a'), task('b'), task('c')];

function show(over: Partial<Parameters<typeof UpNext>[0]> = {}, startThread: ((text: string) => Promise<void>) | null = null) {
    const props = { list: { tasks, hold: UpNextHold.UNSPECIFIED }, running: true, change: vi.fn(async () => {}), onError: vi.fn(), onReturned: vi.fn(), ...over };
    render(<NewThreadContext.Provider value={startThread}><UpNext {...props} /></NewThreadContext.Provider>);
    return props;
}

const click = async (testId: string, index = 0) => { await act(async () => { fireEvent.click(screen.getAllByTestId(testId)[index]); }); };

describe('UpNext', () => {
    it('shows nothing without tasks', () => {
        show({ list: { tasks: [], hold: UpNextHold.UNSPECIFIED } });
        expect(screen.queryByTestId('up-next')).toBeNull();
    });

    it('lists the tasks in their order, and says nothing while they just wait', () => {
        show();
        expect(screen.getByTestId('up-next').textContent).toContain('Up next · 3');
        expect(screen.getAllByTestId('up-next-text').map(row => row.textContent)).toEqual(['Task a', 'Task b', 'Task c']);
        expect(screen.queryByTestId('up-next-hold')).toBeNull();
        expect(screen.queryByTestId('up-next-thread')).toBeNull();
    });

    it('says why a list waits, and starts it', async () => {
        const { change } = show({ list: { tasks, hold: UpNextHold.STOPPED }, running: false });
        expect(screen.getByTestId('up-next-hold').textContent).toBe('Paused because you stopped the thread');
        expect(screen.queryByTestId('up-next-steer')).toBeNull();
        await click('up-next-resume');
        expect(change).toHaveBeenCalledWith({ case: 'resume', value: true });
    });

    it('steers and removes one task', async () => {
        const { change } = show();
        await click('up-next-steer', 1);
        await click('up-next-remove', 2);
        expect(change.mock.calls).toEqual([[{ case: 'steer', value: 'b' }], [{ case: 'remove', value: 'c' }]]);
    });

    it('edits a task: Enter keeps it, Escape does not', async () => {
        const { change } = show();
        await click('up-next-text', 1);
        fireEvent.change(screen.getByTestId('up-next-edit'), { target: { value: 'Other' } });
        await act(async () => { fireEvent.keyDown(screen.getByTestId('up-next-edit'), { key: 'Escape' }); });
        expect(change).not.toHaveBeenCalled();
        await click('up-next-text', 1);
        fireEvent.change(screen.getByTestId('up-next-edit'), { target: { value: 'Better ' } });
        await act(async () => { fireEvent.keyDown(screen.getByTestId('up-next-edit'), { key: 'Enter' }); });
        expect(change.mock.calls).toEqual([[{ case: 'edit', value: { id: 'b', text: 'Better' } }]]);
    });

    it('moves a task with the arrow keys, not past the ends', async () => {
        const { change } = show();
        const press = (index: number, key: string) => act(async () => { fireEvent.keyDown(screen.getAllByTestId('up-next-drag')[index], { key }); });
        await press(0, 'ArrowUp');
        await press(2, 'ArrowDown');
        expect(change).not.toHaveBeenCalled();
        await press(1, 'ArrowUp');
        await press(1, 'ArrowDown');
        expect(change.mock.calls).toEqual([[{ case: 'move', value: { id: 'b', before: 'a' } }], [{ case: 'move', value: { id: 'b', before: '' } }]]);
    });

    it('moves a task by dragging it', async () => {
        const { change } = show();
        for (const row of screen.getAllByTestId('up-next-task')) {
            row.getBoundingClientRect = () => ({ top: 30 * tasks.findIndex(t => t.id === row.dataset.task), height: 30 }) as DOMRect;
        }
        const handle = screen.getAllByTestId('up-next-drag')[0];
        handle.setPointerCapture = vi.fn();
        fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientY: 10 }));
        fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientY: 60 }));
        expect(screen.getAllByTestId('up-next-text').map(row => row.textContent)).toEqual(['Task b', 'Task a', 'Task c']);
        await act(async () => { fireEvent(handle, new MouseEvent('pointerup', { bubbles: true })); });
        expect(change.mock.calls).toEqual([[{ case: 'move', value: { id: 'a', before: 'c' } }]]);
    });

    it('takes a task off the list before it starts as a thread of its own', async () => {
        const order: string[] = [];
        show({ change: vi.fn(async () => { order.push('removed'); }) }, async text => { order.push(text); });
        await click('up-next-thread', 1);
        expect(order).toEqual(['removed', 'Task b']);
    });

    it('starts no thread for a task that is gone, and gives the text back when the thread fails', async () => {
        const start = vi.fn(async () => { throw new Error('no sandbox'); });
        const gone = show({ change: vi.fn(async () => { throw new Error('gone'); }) }, start);
        await click('up-next-thread');
        expect(start).not.toHaveBeenCalled();
        expect(gone.onError).toHaveBeenCalled();
        expect(gone.onReturned).not.toHaveBeenCalled();
        gone.change.mockResolvedValue(undefined);
        await click('up-next-thread');
        await waitFor(() => expect(gone.onReturned).toHaveBeenCalledWith('Task a'));
        expect(gone.onError).toHaveBeenCalledTimes(2);
    });

    it('offers no thread for a task with files', () => {
        show({ list: { tasks: [task('a', ['shot.png'])], hold: UpNextHold.UNSPECIFIED } }, async () => {});
        expect(screen.queryByTestId('up-next-thread')).toBeNull();
        expect(screen.getByTitle('shot.png').textContent).toContain('1');
    });
});
