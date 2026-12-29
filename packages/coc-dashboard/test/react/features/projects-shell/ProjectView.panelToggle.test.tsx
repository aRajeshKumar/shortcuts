/**
 * A plain or repo chat's header has a button that shows and hides the right panel beside it. A project's chats have
 * their own Threads panel, and below 1024px the panel covers the chat and has its own button.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GLOBAL_WORKSPACE_ID, type ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';

vi.mock('../../../../src/react/features/chat/ChatDetail', async () => {
    const { useChatHeaderPanelToggle } = await import('../../../../src/react/features/chat/ChatHeaderExtraActions');
    return { ChatDetail: () => <div data-testid="mock-chat-detail">{useChatHeaderPanelToggle()}</div> };
});
vi.mock('../../../../src/react/features/chat/NewChatArea', () => ({ NewChatArea: () => null }));
vi.mock('../../../../src/react/repos/repoGroupService', async importOriginal => ({
    ...(await importOriginal<object>()),
    getRepoGroup: vi.fn().mockResolvedValue((await import('../../../helpers/project-rpc')).groupProject({ id: 'group-p', name: 'Platform', members: [], orchestratorProcessId: 'queue_o1', adoptedAt: '2026-12-01T00:00:00Z' })),
    updateProjectThreads: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteProjectChats', async importOriginal => ({
    ...(await importOriginal<object>()),
    useRemoteProjectChats: () => ({ chats: null, error: null, reload: vi.fn() }),
}));
vi.mock('../../../../src/react/features/projects-shell/useProjectFiledChat', () => ({ useProjectFiledChat: () => ({ checking: false, error: null, retry: vi.fn() }) }));
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', () => ({ useArtifacts: () => [], ArtifactStrip: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));

import { AppProvider } from '../../../../src/react/contexts/AppContext';
import { ProjectView, type ChatScope } from '../../../../src/react/features/projects-shell/ProjectView';

const repo: ShellProject = { selectionId: 'ws-a', workspaceId: 'ws-a', name: 'Repo', kind: 'repo' };
const group: ShellProject = { selectionId: 'group-p', workspaceId: 'group-p', name: 'Platform', kind: 'group' };
const originalMatchMedia = window.matchMedia;

function show(scope: ChatScope, wide = true) {
    window.matchMedia = ((query: string) => ({ matches: wide && query.includes('min-width'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })) as never;
    render(<AppProvider><ProjectView scope={scope} chats={[]} taskId="queue_c1" choices={[]} /></AppProvider>);
}

describe('Projects look: the right panel button in a chat header', () => {
    beforeEach(() => {
        localStorage.clear();
        window.location.hash = '';
    });
    afterEach(() => {
        cleanup();
        window.matchMedia = originalMatchMedia;
    });

    it.each<[string, ChatScope, string]>([
        ['a chat with no project', { kind: 'global' }, GLOBAL_WORKSPACE_ID],
        ['a repo chat', { kind: 'project', project: repo }, 'ws-a'],
    ])('shows and hides the panel beside %s', (_name, scope, workspaceId) => {
        show(scope);
        const button = screen.getByTestId('projects-panel-toggle');
        const panel = screen.getByTestId('unified-right-panel');
        expect(button).toHaveAttribute('aria-expanded', 'false');
        expect(button).toHaveAccessibleName('Show right panel');
        expect(panel).toHaveAttribute('data-open', 'false');

        fireEvent.click(button);
        expect(panel).toHaveAttribute('data-open', 'true');
        expect(button).toHaveAccessibleName('Hide right panel');
        expect(localStorage.getItem(`split-workspace:${workspaceId}:dock-open`)).toBe('1');

        fireEvent.click(button);
        expect(panel).toHaveAttribute('data-open', 'false');
        expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    it('leaves a project thread to the Threads panel', () => {
        show({ kind: 'project', project: group });
        expect(screen.getByTestId('mock-chat-detail')).toBeInTheDocument();
        expect(screen.queryByTestId('projects-panel-toggle')).toBeNull();
    });

    it('leaves a narrow window to its own panel button', () => {
        show({ kind: 'global' }, false);
        expect(screen.getByTestId('mock-chat-detail')).toBeInTheDocument();
        expect(screen.queryByTestId('projects-panel-toggle')).toBeNull();
    });
});
