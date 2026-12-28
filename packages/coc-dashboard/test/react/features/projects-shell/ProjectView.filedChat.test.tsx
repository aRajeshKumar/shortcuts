/**
 * A chat started from a repo page is filed under the repo's project and can only be answered there, so its address
 * under the repo is replaced with the one under the project (on right after the first message and after a reload).
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { Code, ConnectError } from '@connectrpc/connect';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';

const getChat = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/react/api/chatRpc', () => ({ chatRpc: () => ({ getChat }) }));
vi.mock('../../../../src/react/features/chat/ChatDetail', () => ({
    ChatDetail: (props: { taskId: string; workspaceId: string }) =>
        <div data-testid="mock-chat-detail" data-workspace={props.workspaceId}>{props.taskId}</div>,
}));
vi.mock('../../../../src/react/features/chat/NewChatArea', () => ({ NewChatArea: () => null }));
vi.mock('../../../../src/react/repos/repoGroupService', async importOriginal => ({
    ...(await importOriginal<object>()),
    getRepoGroup: async () => (await import('../../../helpers/project-rpc')).groupProject({ id: 'group-coc', name: 'CoC', members: [] }),
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteProjectChats', async importOriginal => ({
    ...(await importOriginal<object>()),
    useRemoteProjectChats: () => ({ chats: [], error: null, reload: vi.fn() }),
}));
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', () => ({ useArtifacts: () => [], ArtifactStrip: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));

import { AppProvider } from '../../../../src/react/contexts/AppContext';
import { ProjectView } from '../../../../src/react/features/projects-shell/ProjectView';

const local: ShellProject = { selectionId: 'ws-a', workspaceId: 'ws-a', name: 'Repo', kind: 'repo' };
const remote: ShellProject = {
    selectionId: 'remote:srv1:ws-a', workspaceId: 'ws-a', name: 'Repo', kind: 'repo',
    baseUrl: 'http://remote.test', serverLabel: 'Box', serverId: 'srv1',
};

function renderAt(project: ShellProject, hash: string) {
    window.history.replaceState(null, '', hash);
    return render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId="queue_c1" choices={[]} /></AppProvider>);
}

beforeEach(() => {
    getChat.mockReset();
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});
afterEach(() => { cleanup(); window.location.hash = ''; });

describe('Projects look — a repo address for a chat its project holds', () => {
    it.each([
        [local, '#repos/ws-a/chats/queue_c1', '#repos/group-coc/chats/queue_c1'],
        [remote, '#repos/remote%3Asrv1%3Aws-a/chats/queue_c1?turnIndex=2', '#repos/remote%3Asrv1%3Agroup-coc/chats/queue_c1?turnIndex=2'],
    ])('replaces the history entry with the project\'s address ($0.selectionId)', async (project, from, to) => {
        getChat.mockResolvedValue({ chat: { id: 'queue_c1', projectId: 'group-coc' } });
        window.history.replaceState(null, '', from);
        const entries = window.history.length;
        renderAt(project, from);
        await waitFor(() => expect(window.location.hash).toBe(to));
        expect(window.history.length).toBe(entries);
        expect(getChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'queue_c1' }));
        // Never shown at the repo's address, where it couldn't be answered.
        expect(screen.queryByTestId('mock-chat-detail')).toBeNull();
    });

    it('opens a chat that is in no project at the repo\'s address', async () => {
        getChat.mockResolvedValue({ chat: { id: 'queue_c1', projectId: '' } });
        renderAt(local, '#repos/ws-a/chats/queue_c1');
        expect((await screen.findByTestId('mock-chat-detail')).getAttribute('data-workspace')).toBe('ws-a');
        expect(window.location.hash).toBe('#repos/ws-a/chats/queue_c1');
    });

    it('shows why the chat could not be read', async () => {
        getChat.mockRejectedValue(new ConnectError('database is locked', Code.Internal));
        renderAt(local, '#repos/ws-a/chats/queue_c1');
        expect((await screen.findByRole('alert')).textContent).toContain('database is locked');
        expect(screen.queryByTestId('mock-chat-detail')).toBeNull();
    });
});
