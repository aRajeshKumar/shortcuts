/**
 * "View thread" in a project's orchestrator chat opens the thread in the
 * Threads tab instead of leaving the project for a blank page. The link names
 * the thread's chat (`#chat-references/<server>/<workspace>/<process>`); a
 * sandbox thread's row is keyed by its link, so the lookup maps one to the other.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { openWorkspaceDock } from '../../../../src/react/features/repo-detail/WorkspaceDockToggle';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';
import type { SandboxThread } from '@plusplusoneplusplus/coc-api';
import { SandboxPullRequestState, SandboxState, SandboxThreadState } from '@plusplusoneplusplus/coc-api';
import { sandboxThread, ts } from '../../../helpers/sandbox-rpc';
import { groupProject } from '../../../helpers/project-rpc';
import { updateProjectThreads } from '../../../../src/react/repos/repoGroupService';
import { Code, ConnectError } from '@connectrpc/connect';
import { getRepoGroup } from '../../../../src/react/repos/repoGroupService';

const newlyCreated = vi.hoisted(() => ({ active: false, links: [] as SandboxThread[] }));
const readUpNext = vi.hoisted(() => vi.fn());
const getRememberedChat = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/react/api/chatRpc', () => ({
    chatRpc: () => ({ getChat: getRememberedChat }),
}));

vi.mock('../../../../src/react/api/upNext', async importOriginal => ({
    ...(await importOriginal<object>()),
    readUpNext,
}));

vi.mock('../../../../src/react/features/chat/ChatDetail', async () => {
    const { RelayRow } = await vi.importActual<typeof import('../../../../src/react/features/chat/conversation/RelayRow')>('../../../../src/react/features/chat/conversation/RelayRow');
    const { relayItemFromToolCall } = await vi.importActual<typeof import('../../../../src/react/features/chat/conversation/relayMessages')>('../../../../src/react/features/chat/conversation/relayMessages');
    const { MarkdownView } = await vi.importActual<typeof import('../../../../src/react/shared/MarkdownView')>('../../../../src/react/shared/MarkdownView');
    return {
    ChatDetail: (props: { taskId: string }) => (
        <div data-testid={`mock-chat-detail-${props.taskId}`}>
            {props.taskId === 'queue_o1' && <>
                {/* A send to a sandbox thread whose result carried no title (it failed). */}
                <RelayRow items={[newlyCreated.active ? relayItemFromToolCall({
                    id: 's', toolName: 'send_message', args: { title: 'New sandbox task', content: 'Go.' },
                    result: JSON.stringify({ threadId: 'rc1', state: 'preparing' }),
                })! : { key: 's', kind: 'sent', target: { orchestrator: false, chatId: 'queue_linked' }, content: 'Go.', error: 'HTTP 404' }]} />
                <a data-testid="relay-view-link" href="#chat-references/srv/sandbox-sb1/queue_linked">View thread</a>
                <a data-testid="relay-view-link" href="#chat-references/srv/sandbox-sb1/queue_unknown">View unknown</a>
                <MarkdownView html={'<a href="#chat-references/srv/sandbox-sb1/queue_linked">Export thread</a>'} />
                <a data-testid="artifact-link" href="#chat-references/srv/sandbox-sb1/queue_linked/artifacts/a.md">Artifact</a>
            </>}
            {props.taskId !== 'queue_o1' && (
                <a data-testid="relay-view-link" href="#chat-references/srv/group-p/queue_o1">View orchestrator</a>
            )}
        </div>
    ),
    };
});
vi.mock('../../../../src/react/repos/repoGroupService', async importOriginal => ({
    ...(await importOriginal<object>()),
    getRepoGroup: vi.fn().mockResolvedValue((await import('../../../helpers/project-rpc')).groupProject({ id: 'group-p', name: 'Platform', members: [], orchestratorProcessId: 'queue_o1', adoptedAt: '2026-12-01T00:00:00Z' })),
    updateProjectThreads: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../../../src/react/features/projects-shell/RemoteProjectChats', async importOriginal => {
    const { sandboxThread, ts } = await import('../../../helpers/sandbox-rpc');
    const chats = [sandboxThread({
        id: 'link1', projectId: 'group-p', serverId: 'local', sandboxId: 'sb1', workspaceId: 'sandbox-sb1',
        title: 'Fix the export button', chatId: 'queue_linked',
        chatStatus: 'completed', activityAt: ts('2026-12-14T00:00:00Z'), lastReplyPreview: 'The button works in Safari.',
        pullRequests: [{ repo: 'app', url: 'https://github.com/acme/app/pull/5', state: SandboxPullRequestState.MERGED, number: 5n }] as never,
        createdAt: ts('2026-12-14T00:00:00Z'), updatedAt: ts('2026-12-14T00:00:00Z'),
    })];
    return {
    ...(await importOriginal<object>()),
    useRemoteProjectChats: () => ({
        chats: newlyCreated.active ? newlyCreated.links : chats,
        error: null,
        reload: vi.fn(),
    }),
    RemoteChatPane: (props: { linkId: string; processId?: string | null }) => (
        <div data-testid="mock-remote-chat-pane">{props.linkId}:{props.processId ?? ''}</div>
    ),
    };
});
// Artifacts are proto Files; the real artifactIdOf / artifactKindOf read them.
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', async importOriginal => ({
    ...(await importOriginal<object>()),
    useArtifacts: () => [{ path: 'art1', name: 'Plan doc', document: { format: 'markdown' } }],
    ArtifactStrip: (props: { artifacts: { path: string; name: string }[]; onOpen: (a: unknown) => void }) => (
        <div>{props.artifacts.map(a => <button key={a.path} type="button" data-testid="mock-artifact-card" onClick={() => props.onOpen(a)}>{a.name}</button>)}</div>
    ),
}));
vi.mock('../../../../src/react/features/canvas/CanvasPanel', () => ({
    CanvasPanel: (props: { canvasId: string; headerLeading?: React.ReactNode }) => <div data-testid="mock-canvas-panel">{props.headerLeading}{props.canvasId}</div>,
}));
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));

import { AppProvider } from '../../../../src/react/contexts/AppContext';
import { ProjectView } from '../../../../src/react/features/projects-shell/ProjectView';
import { buildChats } from '../../../../src/react/features/projects-shell/projectsModel';
import { setChatResolved } from '../../../../src/react/api/chatUpdates';

vi.mock('../../../../src/react/api/chatUpdates', async importOriginal => ({
    ...(await importOriginal<object>()),
    setChatResolved: vi.fn().mockResolvedValue({}),
}));

const project: ShellProject = { selectionId: 'group-p', workspaceId: 'group-p', name: 'Platform', kind: 'group', icon: 'code', color: 'blue' };

function setWide(wide: boolean) {
    window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
}

beforeEach(() => {
    newlyCreated.active = false;
    newlyCreated.links = [];
    vi.mocked(updateProjectThreads).mockReset().mockResolvedValue({});
    getRememberedChat.mockReset();
    window.location.hash = '#repos/group-p/project';
    setWide(true);
});
afterEach(() => cleanup());

/** Clicks `el` and says whether the project took the click over; the link itself never navigates here. */
function clickTakenOver(el: Element): boolean {
    let prevented = false;
    const onClick = (event: Event) => { prevented = event.defaultPrevented; event.preventDefault(); };
    window.addEventListener('click', onClick, { once: true });
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return prevented;
}

function renderProject(status?: { working: number; needsYou: number; queued: number }) {
    return render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]} status={status} /></AppProvider>);
}

describe('Projects look — "View thread" in the orchestrator', () => {
    it('closes a restored thread without going back to the previous project', async () => {
        renderProject();
        await screen.findByTestId('projects-panel-thread-row');
        fireEvent.click(screen.getByTestId('projects-panel-thread-row'));
        await screen.findByTestId('mock-remote-chat-pane');
        for (const hash of ['#repos/group-other/project', '#repos/group-p/project?thread=sandbox%3Alink1']) {
            act(() => {
                window.history.replaceState(null, '', hash);
                window.dispatchEvent(new HashChangeEvent('hashchange'));
            });
        }
        await screen.findByTestId('mock-remote-chat-pane');
        const go = vi.spyOn(window.history, 'go');
        fireEvent.click(screen.getByTestId('projects-panel-back'));
        expect(go).not.toHaveBeenCalled();
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/project'));
        go.mockRestore();
    });

    it('clears a deleted remembered sandbox thread after the project has loaded', async () => {
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Adeleted';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'sandbox:deleted' }} /></AppProvider>);
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/project'));
        await screen.findByTestId('projects-panel-thread-row');
    });

    it('checks a remembered chat omitted from the list and clears only a missing chat', async () => {
        getRememberedChat.mockRejectedValue(new ConnectError('Missing chat', Code.NotFound));
        window.location.hash = '#repos/group-p/project?thread=queue_deleted';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} chatsTruncated taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'queue_deleted' }} /></AppProvider>);
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/project'));
        expect(getRememberedChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'queue_deleted' }));
    });

    it('keeps an older remembered chat when the server confirms its project', async () => {
        getRememberedChat.mockResolvedValue({ chat: { id: 'queue_older', projectId: 'group-p' } });
        window.location.hash = '#repos/group-p/project?thread=queue_older';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} chatsTruncated taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'queue_older' }} /></AppProvider>);
        await waitFor(() => expect(getRememberedChat).toHaveBeenCalled());
        expect(window.location.hash).toBe('#repos/group-p/project?thread=queue_older');
    });

    it('restores a listed sandbox thread without an extra chat read', async () => {
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'sandbox:link1' }} /></AppProvider>);
        await screen.findByTestId('mock-remote-chat-pane');
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
        expect(getRememberedChat).not.toHaveBeenCalled();
    });

    it('clears a remembered chat that was moved to a different project', async () => {
        getRememberedChat.mockResolvedValue({ chat: { id: 'queue_moved', projectId: 'group-other' } });
        window.location.hash = '#repos/group-p/project?thread=queue_moved';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'queue_moved' }} /></AppProvider>);
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/project'));
    });

    it('does not clear a saved thread using an unfinished project read', async () => {
        let finish!: (value: Awaited<ReturnType<typeof getRepoGroup>>) => void;
        vi.mocked(getRepoGroup).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Adeleted';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]}
            restoredPanelThread={{ selectionId: 'group-p', threadId: 'sandbox:deleted' }} /></AppProvider>);
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Adeleted');
        await act(async () => finish(groupProject({ id: 'group-p', name: 'Platform', members: [], orchestratorProcessId: 'queue_o1', adoptedAt: '2026-12-01T00:00:00Z' })));
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/project'));
    });

    it('opens a linked thread even when the wide panel was closed', async () => {
        window.localStorage.setItem('coc-projects-shell-panel-open', '0');
        window.location.hash = '#repos/group-p/chats?thread=queue_missing';
        renderProject();
        await screen.findByTestId('mock-chat-detail-queue_missing');
        expect(screen.getByTestId('projects-side-panel').style.display).toBe('');
        window.localStorage.removeItem('coc-projects-shell-panel-open');
    });

    it('keeps an unlisted thread link in the panel on a narrow screen', async () => {
        setWide(false);
        window.location.hash = '#repos/group-p/chats?thread=queue_missing';
        renderProject();
        await screen.findByTestId('mock-chat-detail-queue_missing');
        expect(window.location.hash).toBe('#repos/group-p/chats?thread=queue_missing');
        expect(screen.getByTestId('projects-side-panel').style.display).toBe('');
    });

    it('opens a sandbox thread in the Threads tab and stays in the project', async () => {
        renderProject();
        const link = await screen.findByText('View thread');
        await waitFor(() => expect(screen.getAllByText('Fix the export button').length).toBeGreaterThan(1));
        fireEvent.click(link);
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:'));
        expect(screen.getByTestId('mock-chat-detail-queue_o1')).toBeTruthy();
    });

    it('reopens the thread from a reload of a chat-id thread param', async () => {
        window.location.hash = '#repos/group-p/project?thread=queue_linked';
        renderProject();
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:'));
    });

    it('lets links the project has no thread for, and artifact links, navigate as before', async () => {
        renderProject();
        await waitFor(() => expect(screen.getAllByText('Fix the export button').length).toBeGreaterThan(1));
        expect(clickTakenOver(screen.getByTestId('artifact-link'))).toBe(false);
        expect(clickTakenOver(screen.getByText('View thread'))).toBe(true);
    });

    it('opens an unlisted chat in a project sandbox on its full page, not the raw link', async () => {
        renderProject();
        await waitFor(() => expect(screen.getAllByText('Fix the export button').length).toBeGreaterThan(1));
        fireEvent.click(screen.getByText('View unknown'));
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1/queue_unknown');
    });

    it('"View orchestrator" in an open thread returns to the project, keeping the thread open', async () => {
        window.location.hash = '#repos/group-p/chats/queue_c2?thread=sandbox%3Alink1';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId="queue_c2" choices={[]} /></AppProvider>);
        // The open thread shows once the project (and its orchestrator id) has loaded.
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane')).toBeTruthy());
        fireEvent.click(screen.getAllByText('View orchestrator')[0]);
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
    });

    it('names a "Sent to" chip from the project\'s threads and opens the thread on the right', async () => {
        renderProject();
        await waitFor(() => expect(screen.getByTestId('relay-thread-name').textContent).toBe('Fix the export button'));
        fireEvent.click(screen.getByTestId('relay-thread-chip'));
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:'));
        expect(screen.getByTestId('relay-row-summary').getAttribute('aria-expanded')).toBe('false');
    });
});

describe('Projects look — hovering a thread link in the project chat', () => {
    it('shows the thread as the Threads tab lists it', async () => {
        renderProject();
        const link = await screen.findByText('Export thread');
        await waitFor(() => expect(link.closest('a')!.dataset.linkChipState).toBe('idle'));
        fireEvent.mouseEnter(link.closest('a')!);
        const card = await screen.findByTestId('link-chip-chat-card', {}, { timeout: 2000 });
        expect(card.textContent).toMatch(/^Idle·1 merged·.*The button works in Safari\.$/);
    });

    async function openThreadLink() {
        renderProject();
        const link = (await screen.findByText('Export thread')).closest('a')!;
        await waitFor(() => expect(link.dataset.linkChipState).toBe('idle'));
        fireEvent.mouseEnter(link);
        const card = await screen.findByTestId('link-chip-chat-card', {}, { timeout: 2000 });
        await screen.findByTestId('projects-panel-thread-row');
        return { link, card };
    }

    function markFromRow() {
        fireEvent.click(screen.getByTestId('projects-thread-menu-btn'));
        fireEvent.click(screen.getByTestId('projects-thread-menu-resolve'));
    }

    it('updates the link, icon and open card on Resolve and Reopen', async () => {
        const saved = groupProject({ threadMarks: { 'sandbox:link1': { resolved: true, at: new Date().toISOString() } } });
        vi.mocked(updateProjectThreads).mockResolvedValueOnce({ threadMarks: saved.threadMarks }).mockResolvedValueOnce({ threadMarks: {} });
        const { link, card } = await openThreadLink();
        markFromRow();
        await waitFor(() => {
            expect(link.dataset.linkChipState).toBe('resolved');
            expect(link.querySelector('path[d="M5.3 8.2l1.8 1.8 3.6-3.8"]')).toBeTruthy();
            expect(card.textContent).toMatch(/^Resolved·/);
            expect(screen.getByRole('button', { name: /Resolved · 1/ })).toBeTruthy();
        });
        fireEvent.click(screen.getByRole('button', { name: /Resolved · 1/ }));
        markFromRow();
        await waitFor(() => {
            expect(link.dataset.linkChipState).toBe('idle');
            expect(link.querySelector('path[d="M5.3 8.2l1.8 1.8 3.6-3.8"]')).toBeNull();
            expect(card.textContent).toMatch(/^Idle·/);
            expect(screen.getByRole('button', { name: /Idle · 1/ })).toBeTruthy();
        });
        expect(updateProjectThreads).toHaveBeenNthCalledWith(1, 'group-p', { threadId: 'sandbox:link1', resolved: true }, undefined);
        expect(updateProjectThreads).toHaveBeenNthCalledWith(2, 'group-p', { threadId: 'sandbox:link1', resolved: false }, undefined);
    });

    it('restores both the list and the link when Resolve fails', async () => {
        let rejectSave!: (error: Error) => void;
        vi.mocked(updateProjectThreads).mockReturnValueOnce(new Promise((_, reject) => { rejectSave = reject; }));
        const { link, card } = await openThreadLink();
        markFromRow();
        await waitFor(() => {
            expect(link.dataset.linkChipState).toBe('resolved');
            expect(link.querySelector('path[d="M5.3 8.2l1.8 1.8 3.6-3.8"]')).toBeTruthy();
            expect(card.textContent).toMatch(/^Resolved·/);
            expect(screen.getByRole('button', { name: /Resolved · 1/ })).toBeTruthy();
        });
        await act(async () => rejectSave(new Error('Save failed')));
        await waitFor(() => {
            expect(link.dataset.linkChipState).toBe('idle');
            expect(link.querySelector('path[d="M5.3 8.2l1.8 1.8 3.6-3.8"]')).toBeNull();
            expect(card.textContent).toMatch(/^Idle·/);
            expect(screen.getByRole('button', { name: /Idle · 1/ })).toBeTruthy();
        });
    });
});

describe('open thread header actions', () => {
    function chooseMark() {
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-btn'));
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-resolve'));
    }

    it('resolves and reopens a closed sandbox thread without leaving its chat', async () => {
        newlyCreated.active = true;
        newlyCreated.links = [sandboxThread({ id: 'closed', projectId: 'group-p', serverId: 'local',
            workspaceId: 'sandbox-closed', chatId: 'queue_closed', title: 'Closed thread', sandboxState: SandboxState.PARKED,
            activityAt: ts('2026-12-14T00:00:00Z') })];
        const saved = groupProject({ threadMarks: { 'sandbox:closed': { resolved: true, at: new Date().toISOString() } } });
        vi.mocked(updateProjectThreads).mockResolvedValueOnce({ threadMarks: saved.threadMarks }).mockResolvedValueOnce({ threadMarks: {} });
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Aclosed';
        renderProject();
        await screen.findByTestId('mock-remote-chat-pane');
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-btn'));
        expect(screen.getByRole('menuitem', { name: 'Resolve' })).toBeTruthy();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Resolve' }));
        await waitFor(() => expect(within(screen.getByTestId('projects-panel-thread-header')).getByRole('img', { name: 'Resolved' })).toBeTruthy());
        expect(window.location.hash).toContain('thread=sandbox%3Aclosed');
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-btn'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Reopen' }));
        await waitFor(() => expect(within(screen.getByTestId('projects-panel-thread-header')).getByRole('img', { name: 'Idle' })).toBeTruthy());
        expect(updateProjectThreads).toHaveBeenNthCalledWith(1, 'group-p', { threadId: 'sandbox:closed', resolved: true }, undefined);
        expect(updateProjectThreads).toHaveBeenNthCalledWith(2, 'group-p', { threadId: 'sandbox:closed', resolved: false }, undefined);
    });

    it('restores the open header when saving the resolution fails', async () => {
        let rejectSave!: (error: Error) => void;
        vi.mocked(updateProjectThreads).mockReturnValueOnce(new Promise((_, reject) => { rejectSave = reject; }));
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1';
        renderProject();
        await screen.findByTestId('mock-remote-chat-pane');
        chooseMark();
        expect(within(screen.getByTestId('projects-panel-thread-header')).getByRole('img', { name: 'Resolved' })).toBeTruthy();
        await act(async () => rejectSave(new Error('Save failed')));
        expect(within(screen.getByTestId('projects-panel-thread-header')).getByRole('img', { name: 'Idle' })).toBeTruthy();
        fireEvent.click(screen.getByTestId('projects-panel-thread-menu-btn'));
        expect(screen.getByRole('menuitem', { name: 'Resolve' })).toBeTruthy();
    });

    it('resolves a local project chat through its chat update', async () => {
        vi.mocked(setChatResolved).mockClear();
        const chats = buildChats([{ id: 'queue_local', workspaceId: 'group-p', title: 'Local thread', status: 'completed', startTime: '2026-12-14T00:00:00Z' }]);
        window.location.hash = '#repos/group-p/project?thread=queue_local';
        render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={chats} taskId={null} choices={[]} /></AppProvider>);
        await screen.findByTestId('mock-chat-detail-queue_local');
        chooseMark();
        expect(setChatResolved).toHaveBeenCalledWith('queue_local', true, expect.anything());
        expect(within(screen.getByTestId('projects-panel-thread-header')).getByRole('img', { name: 'Resolved' })).toBeTruthy();
    });

    it('does not offer Resolve for a working thread', async () => {
        newlyCreated.active = true;
        newlyCreated.links = [sandboxThread({ id: 'working', projectId: 'group-p', serverId: 'local',
            workspaceId: 'sandbox-working', chatId: 'queue_working', title: 'Working thread', chatStatus: 'running' })];
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Aworking';
        renderProject();
        await screen.findByTestId('mock-remote-chat-pane');
        expect(screen.queryByTestId('projects-panel-thread-menu-btn')).toBeNull();
    });

    it('asks about waiting tasks before resolving from the header', async () => {
        newlyCreated.active = true;
        newlyCreated.links = [sandboxThread({ id: 'tasks', projectId: 'group-p', serverId: 'local',
            workspaceId: 'sandbox-tasks', chatId: 'queue_tasks', title: 'Thread with tasks', chatStatus: 'completed',
            activityAt: ts('2026-12-14T00:00:00Z'), upNext: ['Finish the task'] })];
        readUpNext.mockResolvedValue({ tasks: [{ id: 't1', text: 'Finish the task', files: [] }] });
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Atasks';
        renderProject();
        await screen.findByTestId('mock-remote-chat-pane');
        chooseMark();
        expect(await screen.findByText('Finish the task')).toBeTruthy();
        expect(updateProjectThreads).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(updateProjectThreads).not.toHaveBeenCalled();
        expect(screen.getByTestId('projects-panel-thread-menu-btn')).toBeTruthy();
    });
});

describe('newly created sandbox links', () => {
    it.each(['local', 'remote'])('opens a %s thread before its chat exists, then stays open as it becomes ready and after reload', async serverId => {
        newlyCreated.active = true;
        newlyCreated.links = [sandboxThread({ id: 'rc1', projectId: 'group-p', serverId,
            title: 'New sandbox task', state: SandboxThreadState.PREPARING })];
        const view = renderProject();
        const chip = await screen.findByRole('link', { name: 'New sandbox task' });
        fireEvent.click(chip);
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Arc1');
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('rc1:'));
        newlyCreated.links = [sandboxThread({ ...newlyCreated.links[0], state: SandboxThreadState.STARTED, chatId: 'queue_new' })];
        view.rerender(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[]} taskId={null} choices={[]} /></AppProvider>);
        expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('rc1:');
        view.unmount();
        renderProject();
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('rc1:'));
        fireEvent.keyDown(screen.getByRole('link', { name: 'New sandbox task' }), { key: 'Enter' });
        expect(screen.getByTestId('relay-row-summary').getAttribute('aria-expanded')).toBe('false');
    });

    it('opens the project-owned thread route on narrow screens even before the listing arrives', async () => {
        setWide(false);
        newlyCreated.active = true;
        renderProject();
        fireEvent.click(await screen.findByRole('link', { name: 'New sandbox task' }));
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/rc1');
    });
});

describe('Projects look — an open artifact in the Threads tab', () => {
    it('gives way when "View thread" or a thread chip opens a thread', async () => {
        renderProject();
        await waitFor(() => expect(screen.getAllByText('Fix the export button').length).toBeGreaterThan(1));
        fireEvent.click(screen.getByTestId('mock-artifact-card'));
        expect(screen.getByTestId('projects-panel-artifact')).toBeTruthy();
        fireEvent.click(screen.getByText('View thread'));
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
        await waitFor(() => expect(screen.queryByTestId('projects-panel-artifact')).toBeNull());
        expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:');
    });

    it('an artifact opened inside a thread returns to that thread with Back', async () => {
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1';
        renderProject();
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane')).toBeTruthy());
        fireEvent.click(screen.getByTestId('mock-artifact-card'));
        await waitFor(() => expect(screen.getByTestId('mock-canvas-panel')).toBeTruthy());
        const back = screen.getByTestId('projects-panel-back');
        expect(back.querySelector('svg')?.getAttribute('width')).toBe('15');
        expect(back.querySelector('path')?.getAttribute('d')).toBe('M13 8H3.5M7.5 3.5 3 8l4.5 4.5');
        expect(back.getAttribute('aria-label')).toBe('Back to threads');
        fireEvent.click(screen.getByTestId('projects-panel-back'));
        expect(screen.queryByTestId('projects-panel-artifact')).toBeNull();
        expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:');
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
    });

    it('gives way when the chip asks for the thread already open under it', async () => {
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1';
        renderProject();
        await waitFor(() => expect(screen.getByTestId('mock-remote-chat-pane')).toBeTruthy());
        // Back to the list, open the artifact, then the chip names the same thread.
        window.location.hash = '#repos/group-p/project';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        await waitFor(() => expect(screen.getByTestId('mock-artifact-card')).toBeTruthy());
        fireEvent.click(screen.getByTestId('mock-artifact-card'));
        await waitFor(() => expect(screen.getByTestId('mock-canvas-panel')).toBeTruthy());
        fireEvent.click(screen.getByTestId('relay-thread-chip'));
        await waitFor(() => expect(screen.queryByTestId('projects-panel-artifact')).toBeNull());
        expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:');
    });

    it('gives way when the address names a thread', async () => {
        renderProject();
        await waitFor(() => expect(screen.getByTestId('mock-artifact-card')).toBeTruthy());
        fireEvent.click(screen.getByTestId('mock-artifact-card'));
        expect(screen.getByTestId('projects-panel-artifact')).toBeTruthy();
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        await waitFor(() => expect(screen.queryByTestId('projects-panel-artifact')).toBeNull());
        expect(screen.getByTestId('mock-remote-chat-pane').textContent).toBe('link1:');
    });
});

describe('Projects look below 1024px, where the Threads panel is hidden', () => {
    beforeEach(() => setWide(false));

    it('"View thread" opens the sandbox thread\'s full page, as the Inbox does', async () => {
        renderProject();
        await screen.findByText('View thread');
        await waitFor(() => expect(screen.getByTestId('relay-thread-name').textContent).toBe('Fix the export button'));
        fireEvent.click(screen.getByText('View thread'));
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1');
    });

    it('opens another chat in the same sandbox as a child of that thread', async () => {
        renderProject();
        await waitFor(() => expect(screen.getByTestId('relay-thread-name').textContent).toBe('Fix the export button'));
        fireEvent.click(screen.getByText('View unknown'));
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1/queue_unknown');
    });

    it('a relay row chip opens the thread\'s full page', async () => {
        renderProject();
        await waitFor(() => expect(screen.getByTestId('relay-thread-name').textContent).toBe('Fix the export button'));
        fireEvent.click(screen.getByTestId('relay-thread-chip'));
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1');
    });

    it('a ?thread= link shows that thread instead of only the project chat', async () => {
        window.location.hash = '#repos/group-p/project?thread=sandbox%3Alink1%3Aqueue_child';
        renderProject();
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1/queue_child'));
    });

    it('a ?thread= link naming the chat id waits for the sandbox links, then opens the sandbox thread', async () => {
        window.location.hash = '#repos/group-p/project?thread=queue_linked';
        renderProject();
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1'));
    });

    it('the header\'s Threads button shows the counts and opens the list full width', async () => {
        renderProject({ working: 2, needsYou: 1, queued: 0 });
        const button = await screen.findByTestId('projects-narrow-threads-open');
        expect(button.getAttribute('aria-label')).toBe('Threads, 2 working, 1 needs you');
        expect(screen.getByTestId('projects-narrow-threads-working').textContent).toBe('2');
        expect(screen.getByTestId('projects-narrow-threads-needs-you').textContent).toBe('1');
        fireEvent.click(button);
        const list = screen.getByTestId('projects-side-panel');
        expect(list.dataset.covers).toBe('true');
        expect(list.style.display).toBe('');
        await waitFor(() => expect(list.textContent).toContain('Fix the export button'));
        // A row opens the thread's full page; the list closes.
        fireEvent.click(within(list).getByText('Fix the export button'));
        await waitFor(() => expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1'));
        await waitFor(() => expect(screen.getByTestId('projects-side-panel').style.display).toBe('none'));
    });

    it('closing the full-width panel returns to the project chat', async () => {
        renderProject();
        fireEvent.click(await screen.findByTestId('projects-narrow-threads-open'));
        fireEvent.click(screen.getByTestId('unified-panel-hide'));
        expect(screen.getByTestId('projects-side-panel').style.display).toBe('none');
        expect(window.location.hash).toBe('#repos/group-p/project');
    });

    it('starts on the project chat, and a link that opens the panel covers it', async () => {
        renderProject();
        await screen.findByText('View thread');
        expect(screen.getByTestId('projects-side-panel').style.display).toBe('none');
        act(() => openWorkspaceDock('group-p'));
        expect(screen.getByTestId('projects-side-panel').style.display).toBe('');
    });
});
