import { act, fireEvent, render, screen } from '@testing-library/react';
import { UpNextHold } from '@plusplusoneplusplus/coc-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { read, change } = vi.hoisted(() => ({ read: vi.fn(), change: vi.fn() }));
vi.mock('../../../../src/react/api/upNext', async original => ({ ...await original<object>(), readUpNext: read, changeUpNext: change }));

import { ResolveTasksDialog } from '../../../../src/react/features/projects-shell/ResolveTasksDialog';

const steps: string[] = [];
const startThread = vi.fn(async (text: string) => { steps.push(`start ${text}`); });
const resolve = () => { steps.push('resolve'); };
const onClose = vi.fn();
const show = async (files: string[] = [], start: typeof startThread | undefined = startThread) => {
    read.mockResolvedValue({ hold: UpNextHold.STOPPED, tasks: [{ id: '1', text: 'one', files }, { id: '2', text: 'two', files: [] }] });
    await act(async () => { render(<ResolveTasksDialog ask={{ chatId: 'c1', resolve, startThread: start }} onClose={onClose} />); });
};
const click = (testId: string) => act(async () => { fireEvent.click(screen.getByTestId(testId)); });

describe('ResolveTasksDialog', () => {
    beforeEach(() => {
        steps.length = 0;
        onClose.mockReset();
        change.mockReset().mockImplementation(async (_client, _chat, { value }) => { steps.push(`remove ${value}`); });
    });

    it('drops every task, then resolves', async () => {
        await show();
        await click('resolve-tasks-drop');
        expect(steps).toEqual(['remove 1', 'remove 2', 'resolve']);
        expect(onClose).toHaveBeenCalled();
    });

    it('gives each task a thread of its own, then resolves', async () => {
        await show();
        expect(screen.getByTestId('resolve-tasks-move').textContent).toBe('Move to 2 new threads and resolve');
        await click('resolve-tasks-move');
        expect(steps).toEqual(['start one', 'remove 1', 'start two', 'remove 2', 'resolve']);
    });

    it('stays open and does not resolve when a thread does not start', async () => {
        startThread.mockImplementationOnce(async () => { throw new Error('no sandbox'); });
        await show();
        await click('resolve-tasks-move');
        expect(steps).toEqual([]);
        expect(screen.getByRole('alert').textContent).toContain('no sandbox');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('can only drop them outside a project, or when one has files', async () => {
        await show(['shot.png']);
        expect(screen.queryByTestId('resolve-tasks-move')).toBeNull();
        expect(screen.getByText("A task with files can't move to a new thread.")).toBeTruthy();
    });
});
