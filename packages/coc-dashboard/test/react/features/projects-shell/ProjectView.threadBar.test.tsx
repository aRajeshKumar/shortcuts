/**
 * A thread opened in a project's center column (where the project chat
 * normally is) gets a "← Project › thread title" bar; the arrow, the project
 * name and Esc go back to the project chat and open that thread in the side panel.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ShellChat } from '../../../../src/react/features/projects-shell/projectsModel';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';

const chatRender = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../../../src/react/features/chat/ChatDetail', () => ({
    ChatDetail: (props: { taskId: string }) => {
        chatRender.count++;
        return <div data-testid={`mock-chat-detail-${props.taskId}`}>
            {props.taskId === 'queue_o1' && <>
                <a data-testid="relay-view-link" href="#chat-references/srv/sandbox-sb1/queue_linked">View thread</a>
                <a data-testid="relay-view-link" href="#chat-references/srv/sandbox-sb1/queue_unknown">View unknown</a>
                <a data-testid="artifact-link" href="#chat-references/srv/sandbox-sb1/queue_linked/artifacts/a.md">Artifact</a>
            </>}
            {props.taskId !== 'queue_o1' && (
                <a data-testid="relay-view-link" href="#chat-references/srv/group-p/queue_o1">View orchestrator</a>
            )}
        </div>;
    },
}));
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
        createdAt: ts('2026-12-14T00:00:00Z'), updatedAt: ts('2026-12-14T00:00:00Z'),
    })];
    return {
    ...(await importOriginal<object>()),
    useRemoteProjectChats: () => ({
        chats,
        error: null,
        reload: vi.fn(),
    }),
    RemoteChatPane: (props: { linkId: string; processId?: string | null }) => (
        <div data-testid="mock-remote-chat-pane">{props.linkId}:{props.processId ?? ''}</div>
    ),
    };
});
vi.mock('../../../../src/react/features/projects-shell/ArtifactStrip', () => ({
    useArtifacts: () => [],
    ArtifactStrip: () => null,
}));
vi.mock('../../../../src/react/features/projects-shell/useSeenMap', () => ({ useSeenMap: () => null }));
vi.mock('../../../../src/react/features/projects-shell/useThreadPrBindings', () => ({ useThreadPrBindings: () => new Map() }));

import { AppProvider } from '../../../../src/react/contexts/AppContext';
import { ProjectView, ProjectThreadBar, centerSandboxPanelChat } from '../../../../src/react/features/projects-shell/ProjectView';
import { ProjectsNavMenuContext } from '../../../../src/react/features/projects-shell/ProjectsNavMenu';

const project: ShellProject = { selectionId: 'group-p', workspaceId: 'group-p', name: 'Platform', kind: 'group', icon: 'code', color: 'blue' };

function setWide(wide: boolean) {
    window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
}

beforeEach(() => {
    window.location.hash = '#repos/group-p/project';
    setWide(true);
});
afterEach(() => cleanup());

const chat = {
    title: 'Polish the header',
    state: 'idle',
    threads: [],
    summary: { id: 'queue_c2', startTime: '2026-12-14T00:00:00Z', status: 'completed' },
} as unknown as ShellChat;

function renderView(props: { taskId?: string | null; remoteChatId?: string | null; remoteChatProcessId?: string | null }) {
    return render(<AppProvider><ProjectView scope={{ kind: 'project', project }} chats={[chat]} taskId={props.taskId ?? null}
        remoteChatId={props.remoteChatId ?? null} remoteChatProcessId={props.remoteChatProcessId ?? null} choices={[]} /></AppProvider>);
}

describe('Projects look — thread in the center column', () => {
    it('shows a long thread title instead of the project name in the phone top bar', () => {
        const title = 'Research Copilot SDK computer use on Mac and Windows';
        const back = vi.fn();
        render(<ProjectsNavMenuContext.Provider value={{ open: false, inboxCount: 0, onOpen: vi.fn(), host: () => () => {} }}>
            <ProjectThreadBar project={project} title={title} onBack={back} />
        </ProjectsNavMenuContext.Provider>);
        const label = screen.getByTestId('projects-thread-bar-title');
        expect(label.textContent).toBe(title);
        expect(label.className).not.toContain('sr-only');
        expect(label.className).not.toContain('truncate');
        expect(screen.queryByTestId('projects-thread-bar-project')).toBeNull();
        fireEvent.click(screen.getByTestId('projects-thread-bar-back'));
        expect(back).toHaveBeenCalledOnce();
    });

    it('shows no bar on the project chat itself', async () => {
        renderView({});
        await screen.findByTestId('mock-chat-detail-queue_o1');
        expect(screen.queryByTestId('projects-thread-bar')).toBeNull();
    });

    it('names the project and the open chat, and the arrow moves the thread to the side panel', async () => {
        window.location.hash = '#repos/group-p/chats/queue_c2?thread=sandbox%3Alink1';
        renderView({ taskId: 'queue_c2' });
        expect(screen.getByTestId('projects-thread-bar-title').textContent).toBe('Polish the header');
        expect(screen.getByTestId('projects-thread-bar-project').textContent).toContain('Platform');
        fireEvent.click(screen.getByTestId('projects-thread-bar-back'));
        expect(window.location.hash).toBe('#repos/group-p/project?thread=queue_c2');
    });

    it('on a narrow screen a side-panel thread in the link opens on its own page, and back goes to the project chat', async () => {
        setWide(false);
        window.location.hash = '#repos/group-p/chats/queue_c2?thread=sandbox%3Alink1';
        renderView({ taskId: 'queue_c2' });
        fireEvent.click(screen.getByTestId('projects-thread-bar-back'));
        expect(window.location.hash).toBe('#repos/group-p/project');
    });

    it('moves another chat of a sandbox to the side panel by its link and process', async () => {
        window.location.hash = '#repos/group-p/remote-chats/link1/queue_child';
        renderView({ remoteChatId: 'link1', remoteChatProcessId: 'queue_child' });
        fireEvent.click(screen.getByTestId('projects-thread-bar-back'));
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1%3Aqueue_child');
    });

    it('titles a sandbox thread by its link, and the project name goes back too', async () => {
        window.location.hash = '#repos/group-p/remote-chats/link1';
        renderView({ remoteChatId: 'link1' });
        expect(screen.getByTestId('projects-thread-bar-title').textContent).toBe('Fix the export button');
        fireEvent.click(screen.getByTestId('projects-thread-bar-project'));
        expect(window.location.hash).toBe('#repos/group-p/project?thread=sandbox%3Alink1');
    });

    it('Esc goes back, but not while typing', async () => {
        window.location.hash = '#repos/group-p/chats/queue_c2';
        renderView({ taskId: 'queue_c2' });
        const pane = screen.getByTestId('mock-chat-detail-queue_c2');
        const input = document.createElement('textarea');
        pane.appendChild(input);
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(window.location.hash).toBe('#repos/group-p/chats/queue_c2');
        fireEvent.keyDown(pane, { key: 'Escape' });
        expect(window.location.hash).toBe('#repos/group-p/project?thread=queue_c2');
    });

    it('opens a thread dragged from the list onto the project chat header, and swaps it for one dropped on the bar', async () => {
        const data = new Map<string, string>();
        const dataTransfer = { get types() { return [...data.keys()]; }, setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '' };
        const view = renderView({});
        await screen.findByTestId('mock-chat-detail-queue_o1');
        const header = screen.getByTestId('projects-orchestrator-header');
        // Anything else dragged over the header is left alone (fireEvent returns true when not prevented).
        expect(fireEvent.dragOver(header, { dataTransfer: { types: ['Files'] } })).toBe(true);

        const row = (await screen.findAllByTestId('projects-panel-thread-item')).find(el => el.textContent?.includes('Fix the export button'))!;
        fireEvent.dragStart(row, { dataTransfer });
        expect(fireEvent.dragOver(header, { dataTransfer })).toBe(false);
        fireEvent.drop(header, { dataTransfer });
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1');

        view.unmount();
        renderView({ taskId: 'queue_c2' });
        fireEvent.drop(screen.getByTestId('projects-thread-bar'), { dataTransfer });
        expect(window.location.hash).toBe('#repos/group-p/remote-chats/link1');
    });

    it('on a phone, swipes left to Threads, right to close it, and right to leave a thread', async () => {
        window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
        const swipe = (target: Element, from: number, to: number) => {
            fireEvent.touchStart(target, { touches: [{ clientX: from, clientY: 300 }] });
            fireEvent.touchEnd(target, { changedTouches: [{ clientX: to, clientY: 300 }] });
        };
        const view = renderView({});
        swipe(await screen.findByTestId('mock-chat-detail-queue_o1'), 300, 100);
        const panel = screen.getByTestId('projects-side-panel');
        expect(panel.style.display).toBe('');
        swipe(panel, 100, 300);
        expect(panel.style.display).toBe('none');

        view.unmount();
        window.location.hash = '#repos/group-p/chats/queue_c2';
        renderView({ taskId: 'queue_c2' });
        swipe(screen.getByTestId('mock-chat-detail-queue_c2'), 100, 300);
        expect(window.location.hash).toBe('#repos/group-p/project');
    });

    it('slides the chat and Threads with slow drags, snaps by distance, and restores a cancelled drag', async () => {
        window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
        const width = window.innerWidth;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
        const now = vi.spyOn(Date, 'now');
        let time = 0;
        now.mockImplementation(() => time);
        try {
            renderView({});
            const chat = await screen.findByTestId('mock-chat-detail-queue_o1');
            const page = screen.getByTestId('projects-view').firstElementChild as HTMLElement;
            const panel = screen.getByTestId('projects-side-panel');
            const start = (target: Element, x: number) => fireEvent.touchStart(target, { touches: [{ clientX: x, clientY: 300 }] });
            const move = (target: Element, x: number) => fireEvent.touchMove(target, { touches: [{ clientX: x, clientY: 300 }] });
            const end = (target: Element, x: number) => fireEvent.touchEnd(target, { changedTouches: [{ clientX: x, clientY: 300 }] });

            start(chat, 320);
            move(chat, 280);
            const renders = chatRender.count;
            time += 800;
            move(chat, 250);
            move(chat, 220);
            expect(chatRender.count).toBe(renders);
            expect(panel.style.transform).toBe('translateX(275px)');
            expect(page.style.transform).toBe('translateX(-100px)');
            expect(panel.getAttribute('aria-hidden')).toBe('true');
            expect(panel.inert).toBe(true);
            end(chat, 220);
            expect(panel.style.transform).toBe('translateX(375px)');
            expect(panel.style.transition).toContain('180ms ease-out');
            await waitFor(() => expect(panel.style.display).toBe('none'));

            start(chat, 320);
            move(chat, 270);
            time += 800;
            move(chat, 100);
            end(chat, 100);
            expect(panel.style.transform).toBe('translateX(0px)');
            expect(panel.getAttribute('aria-hidden')).toBeNull();
            expect(panel.inert).toBe(false);
            await waitFor(() => expect(panel.style.transition).toBe(''));

            start(panel, 80);
            move(panel, 160);
            expect(panel.style.transform).toBe('translateX(80px)');
            fireEvent.touchCancel(panel);
            expect(panel.style.transform).toBe('translateX(0px)');
            await waitFor(() => expect(panel.style.transition).toBe(''));

            start(panel, 60);
            move(panel, 120);
            time += 800;
            move(panel, 280);
            end(panel, 280);
            expect(panel.style.transform).toBe('translateX(375px)');
            await waitFor(() => expect(panel.style.display).toBe('none'));
        } finally {
            now.mockRestore();
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
        }
    });

    it('leaves nested swipe controls alone and respects reduced motion', async () => {
        window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 767px)' || query === '(prefers-reduced-motion: reduce)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
        renderView({});
        const chat = await screen.findByTestId('mock-chat-detail-queue_o1');
        const panel = screen.getByTestId('projects-side-panel');
        const control = document.createElement('div');
        control.dataset.ownSwipe = '';
        chat.appendChild(control);
        fireEvent.touchStart(control, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(control, { touches: [{ clientX: 180, clientY: 300 }] });
        fireEvent.touchEnd(control, { changedTouches: [{ clientX: 180, clientY: 300 }] });
        expect(panel.style.display).toBe('none');

        fireEvent.touchStart(chat, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(chat, { touches: [{ clientX: 180, clientY: 300 }] });
        fireEvent.touchCancel(chat);
        expect(panel.style.transition).toBe('none');
        await waitFor(() => expect(panel.style.display).toBe('none'));
    });

    it('leaves the desktop panel unchanged on touch gestures', async () => {
        window.matchMedia = ((query: string) => ({ matches: query === '(min-width: 1024px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
        renderView({});
        const chat = await screen.findByTestId('mock-chat-detail-queue_o1');
        const panel = screen.getByTestId('projects-side-panel');
        fireEvent.touchStart(chat, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(chat, { touches: [{ clientX: 180, clientY: 300 }] });
        fireEvent.touchEnd(chat, { changedTouches: [{ clientX: 180, clientY: 300 }] });
        expect(panel.style.transform).toBe('');
        expect(panel.style.display).toBe('');
    });

    it('shows no bar when the open chat is the orchestrator', async () => {
        renderView({ taskId: 'queue_o1' });
        await waitFor(() => expect(screen.getAllByTestId('mock-chat-detail-queue_o1').length).toBeGreaterThan(0));
        await new Promise(r => setTimeout(r, 0));
        expect(screen.queryByTestId('projects-thread-bar')).toBeNull();
    });
});

describe('centerSandboxPanelChat', () => {
    const link = { serverId: 'local', chatId: 'queue_linked', state: 2 } as Parameters<typeof centerSandboxPanelChat>[0];
    it('follows the shown chat of a started sandbox on the project server', async () => {
        const { SandboxThreadState } = await import('@plusplusoneplusplus/coc-api');
        const started = { ...link!, state: SandboxThreadState.STARTED };
        expect(centerSandboxPanelChat(started, null)).toBe('queue_linked');
        expect(centerSandboxPanelChat(started, 'queue_child')).toBe('queue_child');
        expect(centerSandboxPanelChat({ ...started, serverId: 'srv-2' }, null)).toBeNull();
        expect(centerSandboxPanelChat({ ...started, state: SandboxThreadState.FAILED }, null)).toBeNull();
        expect(centerSandboxPanelChat(null, 'queue_child')).toBeNull();
    });
});
