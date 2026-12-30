/**
 * On desktop widths an artifact opened in the Projects view shows over the window with the chat that made it beside it.
 * The chat itself moves there, so what was typed in it stays; phones keep the artifact alone.
 *
 * @vitest-environment jsdom
 */

import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';

const mocks = vi.hoisted(() => ({ Chat: (_props: { taskId: string; workspaceId: string }): JSX.Element | null => null, listed: vi.fn() }));
vi.mock('../../../../src/react/features/chat/ChatDetail', () => ({
    ChatDetail: (props: { taskId: string; workspaceId: string }) => <mocks.Chat {...props} />,
}));
vi.mock('../../../../src/react/repos/repoGroupService', async importOriginal => ({
    ...(await importOriginal<object>()),
    getRepoGroup: vi.fn().mockResolvedValue((await import('../../../helpers/project-rpc')).groupProject({ id: 'group-p', name: 'Platform', members: [], orchestratorProcessId: 'queue_o1', adoptedAt: '2026-12-01T00:00:00Z' })),
    updateProjectThreads: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteProjectChats', async importOriginal => {
    const { sandboxThread, ts } = await import('../../../helpers/sandbox-rpc');
    const chats = [sandboxThread({
        id: 'link2', projectId: 'group-p', serverId: 'srv2', baseUrl: 'http://srv2:4000', online: true, sandboxId: 'sb2', workspaceId: 'sandbox-sb2', title: 'Remote thread', chatId: 'queue_b',
        artifacts: [{ id: 'doc-1', title: 'The doc', kind: 'markdown' }, { id: 'image-2', title: 'The image', kind: 'image' }] as never,
        createdAt: ts('2026-12-14T00:00:00Z'), updatedAt: ts('2026-12-14T00:00:00Z'),
    })];
    return {
        ...(await importOriginal<object>()),
        useRemoteProjectChats: () => ({ chats, error: null, reload: vi.fn() }),
        RemoteChatPane: () => <mocks.Chat taskId="queue_b" workspaceId="sandbox-sb2" />,
    };
});
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', async importOriginal => ({
    ...(await importOriginal<object>()),
    useArtifacts: (workspaceId: string | null, chatId?: string, key?: string, baseUrl?: string) => {
        if (workspaceId && chatId) mocks.listed(workspaceId, chatId, baseUrl);
        return workspaceId && chatId ? [{ path: 'doc-1', name: 'The doc', document: { format: 'markdown' } }, { path: 'doc-3', name: 'Notes', document: { format: 'markdown' } }] : [];
    },
}));
vi.mock('../../../../src/react/features/projects-shell/ArtifactThumbnail', () => ({ ArtifactThumbnail: () => null }));
vi.mock('../../../../src/react/features/canvas/CanvasPanel', async () => {
    const { useContext } = await import('react');
    const { WorkspaceOwnerContext } = await import('../../../../src/react/repos/workspaceOwnerContext');
    return {
        CanvasPanel: (props: { workspaceId: string; canvasId: string; headerLeading?: ReactNode; liveEvent: { revision: number } | null }) => (
            <div data-testid="mock-canvas-panel" data-ws={props.workspaceId} data-canvas={props.canvasId} data-live={props.liveEvent?.revision ?? ''}
                data-base-url={useContext(WorkspaceOwnerContext)?.baseUrl ?? ''}>{props.headerLeading}</div>
        ),
    };
});
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));

import { TurnArtifactCards } from '../../../../src/react/shared/ArtifactCard';
import { AppProvider } from '../../../../src/react/contexts/AppContext';
import { ProjectView } from '../../../../src/react/features/projects-shell/ProjectView';
import { publishUnifiedCanvasEvent } from '../../../../src/react/features/repo-detail/unified-right-panel/unifiedCanvasEvents';

mocks.Chat = ({ taskId, workspaceId }) => (
    <div data-testid={`chat-${taskId}`}>
        <TurnArtifactCards artifacts={[{ artifactId: 'doc-1', title: 'The doc', kind: 'markdown', revision: 1 }]} content="" workspaceId={workspaceId} chatId={taskId} />
        <textarea aria-label="Reply" />
        <div role="menu" className="hidden" />
    </div>
);

const project: ShellProject = { selectionId: 'group-p', workspaceId: 'group-p', name: 'Platform', kind: 'group', icon: 'code', color: 'blue' };

function setPhone(phone: boolean) {
    window.matchMedia = ((query: string) => ({ matches: query.includes('min-width') ? !phone : phone, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: phone ? 390 : 1440 });
}

beforeEach(() => { setPhone(false); mocks.listed.mockClear(); });
afterEach(() => cleanup());

function renderProject(thread = '') {
    window.location.hash = `#repos/group-p/project${thread && `?thread=${encodeURIComponent(thread)}`}`;
    render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]} /></AppProvider>);
}

async function openFrom(chatId: string) {
    const chat = await screen.findByTestId(`chat-${chatId}`);
    const reply = within(chat).getByLabelText<HTMLTextAreaElement>('Reply');
    reply.value = 'half typed';
    reply.focus();
    fireEvent.click(within(chat).getByTestId('artifact-card'));
    return { reply, popup: await screen.findByTestId('projects-artifact-popup') };
}

describe('artifact pop-up on desktop', () => {
    it('opens a thread\'s artifact on its server beside the same chat, and gives the chat back on close', async () => {
        renderProject('sandbox:link2');
        const { reply, popup } = await openFrom('queue_b');
        expect(within(popup).getByTestId('mock-canvas-panel').dataset).toMatchObject({ ws: 'sandbox-sb2', canvas: 'doc-1', baseUrl: 'http://srv2:4000' });
        expect(within(popup).getByTestId('projects-artifact-popup-chat')).toHaveTextContent('Remote thread');
        expect(popup).toContainElement(reply);
        expect(document.activeElement).toBe(reply);

        fireEvent.click(within(popup).getAllByTestId('projects-artifact-popup-item')[1]);
        expect(within(popup).getByTestId('mock-canvas-panel').dataset).toMatchObject({ canvas: 'image-2', baseUrl: 'http://srv2:4000' });

        fireEvent.click(within(popup).getByTestId('projects-artifact-popup-close'));
        expect(screen.queryByTestId('projects-artifact-popup')).toBeNull();
        expect(screen.getByTestId('projects-panel-thread')).toContainElement(reply);
        expect(reply.value).toBe('half typed');
    });

    it('opens the project chat\'s artifact beside the project chat, with that chat\'s other artifacts', async () => {
        renderProject();
        const { reply, popup } = await openFrom('queue_o1');
        expect(popup).toContainElement(reply);
        expect(within(popup).getByTestId('projects-artifact-popup-chat')).toHaveTextContent('Platform');
        expect(mocks.listed).toHaveBeenLastCalledWith('group-p', 'queue_o1', undefined);
        expect(within(popup).getAllByTestId('projects-artifact-popup-item').map(item => item.textContent)).toEqual(['The doc', 'Notes']);
        act(() => { publishUnifiedCanvasEvent('group-p', { canvasId: 'doc-1', revision: 2 } as never); });
        expect(within(popup).getByTestId('mock-canvas-panel').dataset.live).toBe('2');
        fireEvent.click(within(popup).getByTestId('projects-artifact-popup-close'));
        expect(screen.getByTestId('projects-orchestrator')).toContainElement(reply);
        expect(reply.value).toBe('half typed');
    });

    it('closes on Escape from the message box and leaves the thread open behind it', async () => {
        renderProject('sandbox:link2');
        const { reply } = await openFrom('queue_b');
        fireEvent.keyDown(reply, { key: 'Escape' });
        expect(screen.queryByTestId('projects-artifact-popup')).toBeNull();
        expect(screen.getByTestId('projects-panel-thread')).toContainElement(reply);
    });
});

describe('artifact on a phone', () => {
    it('opens as a tab of the panel, as before', async () => {
        setPhone(true);
        renderProject();
        fireEvent.click(await screen.findByTestId('artifact-card'));
        expect((await screen.findByTestId('mock-canvas-panel')).dataset).toMatchObject({ ws: 'group-p', canvas: 'doc-1' });
        expect(screen.queryByTestId('projects-artifact-popup')).toBeNull();
    });
});
