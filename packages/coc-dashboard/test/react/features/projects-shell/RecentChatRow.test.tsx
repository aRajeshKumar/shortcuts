import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RecentChatRow } from '../../../../src/react/features/projects-shell/RecentChatRow';
import { buildChats, GLOBAL_WORKSPACE_ID } from '../../../../src/react/features/projects-shell/projectsModel';

const mocks = vi.hoisted(() => ({
    resolve: vi.fn(), archive: vi.fn(), rename: vi.fn(), popout: vi.fn(),
    target: { apiBase: '/local/api' }, targetForWorkspace: vi.fn(),
}));
vi.mock('../../../../src/react/api/chatUpdates', () => ({
    setChatResolved: mocks.resolve, setChatArchived: mocks.archive, updateChat: mocks.rename,
    chatTargetForWorkspace: mocks.targetForWorkspace,
}));
vi.mock('../../../../src/react/features/chat/hooks/useChatWindowActions', () => ({ openChatPopOut: mocks.popout }));

function row(status = 'completed') {
    const chat = buildChats([{ id: 'recent-one', title: 'A recent chat', status }])[0];
    const onPin = vi.fn();
    const view = render(<RecentChatRow chat={chat} className="flex" onPin={onPin} />);
    return { ...view, onPin };
}
function openMenu() { fireEvent.click(screen.getByTestId('projects-recent-menu-btn')); }

describe('RecentChatRow', () => {
    beforeEach(() => {
        cleanup();
        vi.resetAllMocks();
        mocks.targetForWorkspace.mockReturnValue(mocks.target);
        mocks.resolve.mockResolvedValue({});
        mocks.archive.mockResolvedValue({});
        mocks.rename.mockResolvedValue({});
    });

    it('opens the shared menu on the chat link by right-click, with no Delete', () => {
        const { onPin } = row();
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 80 });
        fireEvent(screen.getByTestId('projects-recent-row'), event);
        expect(event.defaultPrevented).toBe(true);
        expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
            'Open in new windowO', 'RenameR', 'PinP', 'ResolveE', 'ArchiveA',
        ]);
        fireEvent.click(screen.getByTestId('projects-recent-menu-pin'));
        expect(onPin).toHaveBeenCalledWith('recent-one');
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('opens from a keyboard-focused button and supports menu navigation and Escape', async () => {
        const user = userEvent.setup();
        row();
        screen.getByTestId('projects-recent-menu-btn').focus();
        await user.keyboard('{Enter}');
        expect(screen.getByTestId('projects-recent-menu-popout')).toHaveFocus();
        await user.keyboard('{ArrowDown}');
        expect(screen.getByTestId('projects-recent-menu-rename')).toHaveFocus();
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(screen.getByTestId('projects-recent-menu-btn')).toHaveFocus();
    });

    it('keeps the menu trigger visible and large enough on touch', async () => {
        const user = userEvent.setup();
        row();
        const button = screen.getByTestId('projects-recent-menu-btn');
        expect(button).toHaveClass('[@media(pointer:coarse)]:h-9', '[@media(pointer:coarse)]:w-9');
        expect(button).not.toHaveClass('[@media(pointer:coarse)]:hidden');
        await user.pointer([{ target: button, keys: '[TouchA>]' }, { keys: '[/TouchA]' }]);
        expect(screen.getByRole('menu')).toBeTruthy();
    });

    it('renames inline, trims the title, and saves to the global owner', async () => {
        row(); openMenu();
        fireEvent.click(screen.getByTestId('projects-recent-menu-rename'));
        const input = screen.getByTestId('projects-thread-rename-input');
        expect(input).toHaveFocus();
        fireEvent.change(input, { target: { value: ' New title ' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(screen.getByTestId('projects-recent-row')).toHaveTextContent('New title'));
        expect(mocks.rename).toHaveBeenCalledWith('recent-one', { title: 'New title' }, ['title'], mocks.target);
        expect(mocks.targetForWorkspace).toHaveBeenCalledWith(GLOBAL_WORKSPACE_ID);
    });

    it('keeps a failed rename editable and lets Escape cancel without saving', async () => {
        mocks.rename.mockRejectedValue(new Error('Rename refused'));
        row(); openMenu();
        fireEvent.click(screen.getByTestId('projects-recent-menu-rename'));
        const input = screen.getByTestId('projects-thread-rename-input');
        fireEvent.change(input, { target: { value: 'New title' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Rename refused'));
        expect(input).toHaveValue('New title');
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(screen.getByTestId('projects-recent-row')).toHaveTextContent('A recent chat');
        expect(mocks.rename).toHaveBeenCalledTimes(1);
    });

    it.each(['resolve', 'archive'] as const)('hides immediately on %s and restores with the save error', async action => {
        let reject!: (error: Error) => void;
        mocks[action].mockReturnValue(new Promise((_, fail) => { reject = fail; }));
        row(); openMenu();
        fireEvent.click(screen.getByTestId(`projects-recent-menu-${action}`));
        expect(screen.queryByTestId('projects-recent-row')).toBeNull();
        expect(mocks[action]).toHaveBeenCalledWith('recent-one', true, mocks.target);
        reject(new Error('Save refused'));
        await waitFor(() => expect(screen.getByTestId('projects-recent-row')).toBeTruthy());
        expect(screen.getByRole('alert')).toHaveTextContent('Save refused');
    });

    it.each(['resolve', 'archive'] as const)('keeps a successfully saved %s out of Recents', async action => {
        row(); openMenu();
        fireEvent.click(screen.getByTestId(`projects-recent-menu-${action}`));
        await waitFor(() => expect(mocks[action]).toHaveBeenCalledOnce());
        expect(screen.queryByTestId('projects-recent-row')).toBeNull();
    });

    it('uses the thread-list resolve rules for a running chat', () => {
        row('running'); openMenu();
        expect(screen.queryByTestId('projects-recent-menu-resolve')).toBeNull();
        expect(screen.getByTestId('projects-recent-menu-archive')).toBeTruthy();
    });

    it('opens the chat using the existing pop-out path and explicit global owner', () => {
        row(); openMenu();
        fireEvent.click(screen.getByTestId('projects-recent-menu-popout'));
        expect(mocks.popout).toHaveBeenCalledWith(expect.objectContaining({
            taskId: 'recent-one', workspaceId: GLOBAL_WORKSPACE_ID, sourceSelectionId: GLOBAL_WORKSPACE_ID,
        }));
    });
});
