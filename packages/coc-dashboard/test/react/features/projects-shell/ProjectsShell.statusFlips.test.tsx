/**
 * A remote server whose status flips: the shell's status poller asks the repo
 * lists to read that server again, once per change, and never the others or
 * this server. The calls per flip stay the same however often it flips.
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { resetRemoteConnectionStoreForTests } from '../../../../src/react/features/remote-shell/remoteConnectionStatus';
import { emitServerChange, serverChangesFake } from '../../../helpers/server-changes';

const repos = vi.hoisted(() => ({
    fetchRepos: vi.fn(async () => {}),
    reloadServers: vi.fn(async (_serverIds: readonly string[]) => {}),
}));
const registry = vi.hoisted(() => ({ fetchRemoteServers: vi.fn() }));
vi.mock('../../../../src/react/contexts/AppContext', () => ({
    useApp: () => ({ state: { workspaces: [] }, dispatch: vi.fn() }),
}));
vi.mock('../../../../src/react/contexts/ReposContext', () => ({
    useRepos: () => ({ repos: [], remoteGroupWorkspaces: [], loading: false, remoteFailures: [], fetchRepos: repos.fetchRepos, reloadServers: repos.reloadServers }),
}));
vi.mock('../../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: false, isTablet: false, isDesktop: true, breakpoint: 'desktop' }),
}));
vi.mock('../../../../src/react/features/projects-shell/useProjectChats', () => ({
    useProjectChats: () => ({ chats: [], truncated: false, loaded: true, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../../../../src/react/features/projects-shell/InboxView', async importOriginal => ({
    ...(await importOriginal<object>()),
    InboxView: () => null,
    useInbox: () => [],
}));
vi.mock('../../../../src/react/features/projects-shell/ProjectDialogs', () => ({
    NewProjectDialog: () => null,
}));
vi.mock('../../../../src/react/features/projects-shell/AccountMenu', () => ({
    AccountMenu: () => <div data-testid="stub-account-menu" />,
}));
vi.mock('../../../../src/react/features/remote-shell/RemoteStatusDot', () => ({
    RemoteStatusDot: () => null,
}));
vi.mock('../../../../src/react/utils/serverRegistry', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../../src/react/utils/serverRegistry')>()),
    fetchRemoteServers: registry.fetchRemoteServers,
}));

import { ProjectsShell } from '../../../../src/react/features/projects-shell/ProjectsShell';

const server = (id: string, status: string) => ({ id, label: id, kind: 'url', url: `http://${id}`, effectiveUrl: `http://${id}`, status });

describe('ProjectsShell — a remote server whose status flips', () => {
    afterEach(() => {
        window.location.hash = '';
        repos.fetchRepos.mockClear();
        repos.reloadServers.mockClear();
        registry.fetchRemoteServers.mockReset();
        serverChangesFake.reset();
        resetRemoteConnectionStoreForTests();
    });

    it('reads only that server again, once per flip', async () => {
        registry.fetchRemoteServers.mockResolvedValue([server('arm', 'online'), server('mac', 'online')]);
        window.location.hash = '#projects';
        render(<ProjectsShell onAdminOpen={vi.fn()} />);
        await waitFor(() => expect(registry.fetchRemoteServers).toHaveBeenCalled());

        for (let flip = 1; flip <= 4; flip++) {
            const status = flip % 2 ? 'offline' : 'online';
            registry.fetchRemoteServers.mockResolvedValue([server('arm', status), server('mac', 'online')]);
            await act(async () => { emitServerChange('servers', [], [], ''); });
            await waitFor(() => expect(repos.reloadServers).toHaveBeenCalledTimes(flip));
            expect(repos.reloadServers).toHaveBeenLastCalledWith(['arm']);
            // The same read again (a safety re-read, a signal without a change) reloads nothing.
            await act(async () => { emitServerChange('servers', [], [], ''); });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
            expect(repos.reloadServers).toHaveBeenCalledTimes(flip);
        }
        expect(repos.fetchRepos).not.toHaveBeenCalled();
    });
});
