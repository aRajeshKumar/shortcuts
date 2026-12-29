/**
 * A remote project's thread actions write only to that project's server.
 *
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { SandboxThread } from '@plusplusoneplusplus/coc-api';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';
import { sandboxThread, ts } from '../../../helpers/sandbox-rpc';

const REMOTE = 'https://owner.test';
const writes = vi.hoisted(() => ({
    archive: vi.fn(),
    pin: vi.fn(),
    rename: vi.fn(),
    resolve: vi.fn(),
    startThread: vi.fn(),
    updateProjectThreads: vi.fn(),
}));
const sandboxChats = vi.hoisted(() => ({ current: [] as SandboxThread[] }));
const upNext = vi.hoisted(() => ({ change: vi.fn(), read: vi.fn() }));
const openChatPopOut = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/react/api/chatUpdates', async importOriginal => ({
    ...(await importOriginal<object>()),
    setChatArchived: writes.archive,
    setChatPinned: writes.pin,
    setChatResolved: writes.resolve,
    updateChat: writes.rename,
}));
vi.mock('../../../../src/react/api/rpc', async importOriginal => ({
    ...(await importOriginal<object>()),
    rpcTargetForBaseUrl: (baseUrl?: string) => ({ apiBase: baseUrl ? `${baseUrl}/api` : '/api' }),
}));
vi.mock('../../../../src/react/api/upNext', async importOriginal => ({
    ...(await importOriginal<object>()),
    changeUpNext: upNext.change,
    readUpNext: upNext.read,
}));
vi.mock('../../../../src/react/repos/repoGroupService', async importOriginal => ({
    ...(await importOriginal<object>()),
    getRepoGroup: vi.fn().mockResolvedValue((await import('../../../helpers/project-rpc')).groupProject({
        id: 'group-p', name: 'Platform', members: [], adoptedAt: '2026-12-01T00:00:00Z',
    })),
    updateProjectThreads: writes.updateProjectThreads,
}));
vi.mock('../../../../src/react/features/projects-shell/projectActions', async importOriginal => ({
    ...(await importOriginal<object>()),
    startProjectThread: writes.startThread,
}));
vi.mock('../../../../src/react/features/chat/hooks/useChatWindowActions', async importOriginal => ({
    ...(await importOriginal<object>()),
    openChatPopOut,
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteProjectChats', async importOriginal => ({
    ...(await importOriginal<object>()),
    useRemoteProjectChats: () => ({ chats: sandboxChats.current, error: null, reload: vi.fn() }),
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteSectionStatus', async importOriginal => ({
    ...(await importOriginal<object>()),
    useServerOffline: () => false,
}));
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', () => ({ useArtifacts: () => [], ArtifactStrip: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));
vi.mock('../../../../src/react/features/chat/ChatDetail', () => ({ ChatDetail: ({ taskId }: { taskId: string }) => <div data-testid="chat-detail">{taskId}</div> }));

import { ThreadsPane, type ChatsLoad } from '../../../../src/react/features/projects-shell/ProjectView';
import { buildChats } from '../../../../src/react/features/projects-shell/projectsModel';
import { ToastContext } from '../../../../src/react/contexts/ToastContext';

const project: ShellProject = {
    selectionId: 'remote:server-a:group-p',
    workspaceId: 'group-p',
    name: 'Platform',
    kind: 'group',
    baseUrl: REMOTE,
    serverId: 'server-a',
    serverLabel: 'Build box',
};
const load: ChatsLoad = { loaded: true, error: null, retry: vi.fn() };
const target = { apiBase: `${REMOTE}/api` };
const chats = (overrides: Record<string, unknown> = {}) => buildChats([{
    id: 'queue_remote',
    workspaceId: 'group-p',
    title: 'Remote thread',
    status: 'completed',
    startTime: '2026-12-14T00:00:00Z',
    ...overrides,
}]);
const toast = { addToast: vi.fn(), removeToast: vi.fn(), toasts: [] };

function show(list = chats()) {
    return render(
        <ToastContext.Provider value={toast}>
            <ThreadsPane scope={{ kind: 'project', project }} chats={list} chatsLoad={load} taskId={null} />
        </ToastContext.Provider>,
    );
}

function openRowMenu() {
    fireEvent.click(screen.getByTestId('projects-thread-menu-btn'));
}

beforeEach(() => {
    window.location.hash = '';
    sandboxChats.current = [];
    toast.addToast.mockClear();
    openChatPopOut.mockReset();
    for (const fn of Object.values(writes)) fn.mockReset().mockResolvedValue({});
    upNext.read.mockReset().mockResolvedValue({ tasks: [] });
    upNext.change.mockReset().mockResolvedValue(undefined);
});

describe('remote project thread actions', () => {
    it('offers Open, Resolve, Rename and Archive, and routes every write remotely', async () => {
        const view = show();
        await screen.findByText('Remote thread');

        openRowMenu();
        expect(screen.getByTestId('projects-thread-menu-rename')).toBeInTheDocument();
        expect(screen.getByTestId('projects-thread-menu-resolve')).toBeInTheDocument();
        expect(screen.getByTestId('projects-thread-menu-archive')).toBeInTheDocument();
        expect(screen.getByTestId('projects-thread-menu-popout')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('projects-thread-menu-popout'));
        expect(openChatPopOut).toHaveBeenCalledWith(expect.objectContaining({
            taskId: 'queue_remote',
            workspaceId: 'group-p',
            sourceSelectionId: 'remote:server-a:group-p',
            sourceBaseUrl: REMOTE,
            stateKey: 'remote:server-a:group-p|queue_remote',
        }));

        openRowMenu();
        fireEvent.click(screen.getByTestId('projects-thread-menu-rename'));
        const input = screen.getByTestId('projects-thread-rename-input');
        fireEvent.change(input, { target: { value: 'Renamed remotely' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(writes.rename).toHaveBeenCalledWith('queue_remote', { title: 'Renamed remotely' }, ['title'], target));
        await waitFor(() => expect(screen.queryByTestId('projects-thread-rename-input')).toBeNull());

        openRowMenu();
        fireEvent.click(screen.getByTestId('projects-thread-menu-resolve'));
        expect(writes.resolve).toHaveBeenCalledWith('queue_remote', true, target);

        view.unmount();
        show();
        await screen.findByText('Remote thread');
        openRowMenu();
        fireEvent.click(screen.getByTestId('projects-thread-menu-archive'));
        expect(writes.archive).toHaveBeenCalledWith('queue_remote', true, target);
    });

    it('shows Resolve in the opened thread header and sends it remotely', async () => {
        window.location.hash = '#repos/remote%3Aserver-a%3Agroup-p/chats?thread=queue_remote';
        show();
        await screen.findByTestId('chat-detail');
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-btn'));
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-resolve'));
        expect(writes.resolve).toHaveBeenCalledWith('queue_remote', true, target);
    });

    it('restores an archived row and shows the remote error when the write fails', async () => {
        let reject!: (error: Error) => void;
        writes.archive.mockReturnValue(new Promise((_, no) => { reject = no; }));
        show();
        await screen.findByText('Remote thread');
        openRowMenu();
        fireEvent.click(screen.getByTestId('projects-thread-menu-archive'));
        expect(screen.queryByText('Remote thread')).toBeNull();

        await act(async () => reject(new Error('Owner did not answer')));
        expect(await screen.findByText('Remote thread')).toBeInTheDocument();
        expect(toast.addToast).toHaveBeenCalledWith('Owner did not answer', 'error');
        expect(writes.archive).toHaveBeenCalledWith('queue_remote', true, target);
    });

    it('routes sandbox Resolve through the owning project server', async () => {
        sandboxChats.current = [sandboxThread({
            id: 'sandbox-a',
            projectId: 'group-p',
            serverId: 'local',
            workspaceId: 'sandbox-ws',
            chatId: 'queue_sandbox',
            title: 'Remote sandbox',
            chatStatus: 'completed',
            activityAt: ts('2026-12-14T00:00:00Z'),
        })];
        show([]);
        const row = (await screen.findByText('Remote sandbox')).closest('[data-testid="projects-panel-thread-item"]')!;
        fireEvent.click(await within(row).findByTestId('projects-thread-menu-btn'));
        fireEvent.click(screen.getByTestId('projects-thread-menu-resolve'));
        expect(writes.updateProjectThreads).toHaveBeenCalledWith('group-p', { threadId: 'sandbox:sandbox-a', resolved: true }, REMOTE);
        expect(writes.resolve).not.toHaveBeenCalled();
    });

    it('starts moved waiting tasks on the remote project server', async () => {
        upNext.read.mockResolvedValue({ tasks: [{ id: 't1', text: 'Follow up remotely', files: [] }] });
        show(chats({ upNextCount: 1 }));
        await screen.findByText('Remote thread');
        openRowMenu();
        fireEvent.click(screen.getByTestId('projects-thread-menu-resolve'));
        expect(await screen.findByText('Follow up remotely')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('resolve-tasks-move'));
        await waitFor(() => expect(writes.startThread).toHaveBeenCalledWith('group-p', 'Follow up remotely', REMOTE));
        expect(upNext.change).toHaveBeenCalledWith(expect.anything(), 'queue_remote', { case: 'remove', value: 't1' });
        await waitFor(() => expect(writes.resolve).toHaveBeenCalledWith('queue_remote', true, target));
    });
});
