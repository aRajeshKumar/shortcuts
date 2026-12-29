// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_STREAM_OFF, type BrowserStreamApp, type BrowserStreamClientMessage, type BrowserStreamServerMessage, type PageComment } from '@plusplusoneplusplus/coc-shared/coc';
import { BrowserTab } from '../../../src/react/features/repo-detail/unified-right-panel/ServerBrowserTab';
import { UnifiedPanelHostProvider } from '../../../src/react/features/repo-detail/unified-right-panel/unifiedPanelHost';
import { PagePreview } from '../../../src/react/features/repo-detail/unified-right-panel/PagePreview';
import { SimulatorButton } from '../../../src/react/features/repo-detail/unified-right-panel/SimulatorButton';
import { SimulatorPhone } from '../../../src/react/features/repo-detail/unified-right-panel/SimulatorPhone';
import { useServerBrowserChat } from '../../../src/react/features/repo-detail/unified-right-panel/useServerBrowserChat';
import { bindServerBrowserPage, closeServerBrowserPage, shownServerBrowserChat } from '../../../src/react/features/repo-detail/unified-right-panel/serverBrowser';
import { readUnifiedPanelState } from '../../../src/react/features/repo-detail/unified-right-panel/unifiedPanelStore';
import { formatBrowserAnnotationChips, getBrowserAnnotationChips, resetBrowserAnnotationChipsForTest } from '../../../src/react/shared/file-path/browser-annotation-chips';
import { subscribeWorkspaceDockReveal } from '../../../src/react/features/repo-detail/WorkspaceDockToggle';

const mocks = vi.hoisted(() => ({ enabled: undefined as boolean | undefined, signIns: false, apps: false, outside: false, desktop: true, remote: true, serverKind: 'ssh', shareSignIn: vi.fn(), openExternal: vi.fn(), configListeners: new Set<() => void>() }));
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), resolve: vi.fn(), sendMessage: vi.fn() }));
vi.mock('../../../src/react/api/chatMessages', () => ({ chatMessages: () => api }));
vi.mock('../../../src/react/api/comments', () => ({ commentsApi: () => api }));
vi.mock('../../../src/react/api/runtimeConfig', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/api/runtimeConfig')>(),
    fetchRuntimeConfig: () => mocks.enabled === undefined ? new Promise(() => {}) : Promise.resolve({ features: { browserControlEnabled: true, serverBrowserEnabled: mocks.enabled, browserShareSignInEnabled: mocks.signIns, browserAppPreviewEnabled: mocks.apps, browserOutsideSitesEnabled: mocks.outside } }),
}));
vi.mock('../../../src/react/api/serverChanges', () => ({
    subscribeServerChanges: (_client: unknown, _topic: string, listener: () => void) => {
        mocks.configListeners.add(listener);
        return () => { mocks.configListeners.delete(listener); };
    },
    subscribeServerConnected: () => () => {},
}));
vi.mock('../../../src/react/repos/cloneRouting', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/repos/cloneRouting')>(),
    useCloneBaseUrl: () => mocks.remote ? 'http://127.0.0.1:4100' : undefined,
}));
vi.mock('../../../src/react/repos/cloneRegistry', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/repos/cloneRegistry')>(),
    resolveCloneRoute: () => mocks.remote ? { kind: 'remote', baseUrl: 'http://127.0.0.1:4100' } : { kind: 'local' },
}));
vi.mock('../../../src/react/utils/serverRegistry', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/utils/serverRegistry')>(),
    getRemoteServers: async () => [{ kind: mocks.serverKind, label: 'devbox', effectiveUrl: 'http://127.0.0.1:4100/' }],
}));
vi.mock('../../../src/react/shared/file-path/browser-bridge', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/shared/file-path/browser-bridge')>(),
    desktopBrowserBridge: () => (mocks.desktop ? { shareSignIn: mocks.shareSignIn } : undefined),
    openUrlInSystemBrowser: mocks.openExternal,
}));
vi.mock('../../../src/react/features/repo-detail/unified-right-panel/UnifiedBrowserTab', () => ({
    UnifiedBrowserTab: ({ url, openElsewhere, notHere, shareSignIn }: { url?: string; openElsewhere?: (url: string) => boolean; notHere?: React.ReactNode; shareSignIn?: () => Promise<void> }) => {
        const [error, setError] = useState('');
        return (
            <>
                <button data-testid="local-tab" onClick={() => { if (!openElsewhere?.('http://localhost:3000/')) setError('stays here'); }}>{url}</button>
                {notHere}
                <button onClick={() => { if (!openElsewhere?.('https://news.example/')) setError('stays here'); }}>Go outside</button>
                {shareSignIn && <button onClick={() => { shareSignIn().catch((failure: Error) => setError(failure.message)); }}>Share</button>}
                <p data-testid="share-error">{error}</p>
            </>
        );
    },
}));

class FakeSocket {
    static readonly OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 1;
    sent: BrowserStreamClientMessage[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: unknown }) => void;
    onclose?: (event: { code: number }) => void;
    constructor(readonly url: string) { FakeSocket.all.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
    receive(message: BrowserStreamServerMessage) { act(() => this.onmessage?.({ data: JSON.stringify(message) })); }
    drop(code: number) { this.readyState = 3; act(() => this.onclose?.({ code })); }
}
const IPHONE = { udid: 'U1', name: 'iPhone 17', os: 'iOS 26.0', family: 'phone' as const, running: true };
const page = (id: string, extra = {}) => ({ id, title: 'Dev app', url: 'http://localhost:3000/', loading: false, canGoBack: false, canGoForward: false, ...extra });

function Chat({ processId = 'p' }: { processId?: string }) {
    useServerBrowserChat('ws', 'remote:srv:ws', processId);
    return null;
}
const onNavigate = vi.fn();
const onPageState = vi.fn();
const Tab = ({ viewId, url }: { viewId: string; url?: string }) => (
    <BrowserTab panelScope="scope" tabId="tab" viewId={viewId} sessionKey="ws" url={url} active visible
        onNavigate={onNavigate} onPageState={onPageState} resolveCocPage={() => 'none'} />
);
/** A tab whose page the user moved from the server's browser. */
const ServerTab = (props: { viewId: string; url?: string }) => {
    useState(() => bindServerBrowserPage(props.viewId, SERVER_CHAT));
    return <Tab {...props} />;
};
const SERVER_CHAT = { workspaceId: 'ws', routingRef: 'remote:srv:ws', processId: 'p' };
const ui = (tab: React.ReactNode, chat = <Chat />) => (
    <UnifiedPanelHostProvider host={{ workspaceId: 'scope', chatId: null }}>{chat}{tab}</UnifiedPanelHostProvider>
);
let view = 0;
let viewId: string;
const socket = async () => { await waitFor(() => expect(FakeSocket.all.length).toBeGreaterThan(0)); return FakeSocket.all.at(-1)!; };
/** The connection once the tab has taken it over. */
const tabSocket = async () => { await screen.findByTestId('server-browser-tab'); return socket(); };

beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue([]);
    localStorage.clear();
    mocks.enabled = true;
    mocks.signIns = false;
    mocks.apps = false;
    mocks.outside = false;
    mocks.desktop = true;
    mocks.remote = true;
    mocks.serverKind = 'ssh';
    FakeSocket.all = [];
    viewId = `view-${++view}`;
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); closeServerBrowserPage(viewId); vi.unstubAllGlobals(); });

describe('BrowserTab with a server browser', () => {
    it('shows a page of the chat\'s server and follows it', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        expect(ws.url).toBe('ws://127.0.0.1:4100/ws/browser?workspaceId=ws&processId=p');
        expect(screen.queryByTestId('local-tab')).toBeNull();
        ws.receive({ type: 'tabs', tabs: [] });
        expect(ws.sent).toEqual([{ type: 'open', tab: viewId, url: 'http://localhost:3000/' }]);
        ws.receive({ type: 'tabs', tabs: [page(viewId, { canGoBack: true })] });
        expect(onPageState).toHaveBeenLastCalledWith('tab', { url: 'http://localhost:3000/', title: 'Dev app' });
        expect(screen.getByTestId('server-browser-view')).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Back'));
        expect(ws.sent.at(-1)).toEqual({ type: 'nav', tab: viewId, action: 'back' });
        // Its page is not opened again when it goes away; the user decides.
        ws.receive({ type: 'tabs', tabs: [] });
        expect(ws.sent.filter(message => message.type === 'open')).toHaveLength(1);
        fireEvent.click(screen.getByText('Open again'));
        expect(ws.sent.filter(message => message.type === 'open')).toHaveLength(2);
    });

    it('names the owning server beside the address and in the menu', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        expect(await screen.findByTestId('remote-page-badge')).toHaveTextContent('Remote · devbox');
        fireEvent.click(screen.getByLabelText('Browser options'));
        expect(screen.getByTestId('browser-remote-server')).toHaveTextContent('Server: devbox');
        expect(screen.getByTestId('browser-remote-server')).toHaveTextContent('localhost here means devbox.');
        expect(screen.getByTestId('browser-remote-server')).not.toHaveTextContent('127.0.0.1');
        expect(screen.getByTestId('browser-remote-connection')).toHaveTextContent('Connected');
        expect(screen.getByRole('menuitem', { name: 'Open on this computer' })).toBeEnabled();
        expect(screen.queryByTestId('browser-engine')).toBeNull();
        ws.drop(1006);
        expect(screen.getByTestId('browser-remote-connection')).toHaveTextContent('Not connected');
    });

    it('shows neither badge nor menu for a page of this computer\'s own server', async () => {
        mocks.remote = false;
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        await screen.findByTestId('server-browser-view');
        expect(screen.queryByTestId('remote-page-badge')).toBeNull();
        expect(screen.queryByLabelText('Browser options')).toBeNull();
    });

    it('loads every address on this computer, and offers the thread\'s own when it is localhost', async () => {
        const view = render(ui(<Tab viewId={viewId} url="https://example.com/" />));
        await waitFor(() => expect(shownServerBrowserChat('scope')?.state).toBe('on'));
        expect(screen.queryByTestId('server-preview-offer')).toBeNull();
        view.rerender(ui(<Tab viewId={viewId} url="http://localhost:3000/" />));
        expect(screen.getByTestId('local-tab')).toHaveTextContent('http://localhost:3000/');
        expect(screen.queryByTestId('server-browser-tab')).toBeNull();
        expect(await screen.findByText('This thread runs on devbox.')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Open a preview from devbox'));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [] });
        expect(ws.sent).toEqual([{ type: 'open', tab: viewId, url: 'http://localhost:3000/' }]);
    });

    it('still offers it after the thread it was opened from leaves the screen', async () => {
        const view = render(ui(null));
        await waitFor(() => expect(shownServerBrowserChat('scope')?.state).toBe('on'));
        view.rerender(ui(<Tab viewId={viewId} url="http://localhost:3000/" />, <></>));
        expect(await screen.findByText('Open a preview from devbox')).toBeInTheDocument();
    });

    it('says how to turn a preview on, and offers none for a chat on this computer', async () => {
        mocks.enabled = false;
        render(ui(<Tab viewId={viewId} url="http://localhost:3000/" />));
        expect(await screen.findByText(/^This thread runs on devbox\. To see its pages here, turn on/)).toBeInTheDocument();
        expect(screen.getByText('Open devbox\'s browser settings')).toHaveAttribute('href', 'http://127.0.0.1:4100/#admin/browser');
        expect(FakeSocket.all).toHaveLength(0);
        cleanup();
        mocks.remote = false;
        render(ui(<Tab viewId={viewId} url="http://localhost:3000/" />));
        expect(screen.getByTestId('local-tab')).toHaveTextContent('http://localhost:3000/');
        expect(screen.queryByTestId('server-preview-offer')).toBeNull();
    });

    it('opens outside websites on the server only when it allows them', async () => {
        const type = (address: string) => {
            const field = screen.getByLabelText('Address');
            fireEvent.change(field, { target: { value: address } });
            fireEvent.submit(field.closest('form')!);
        };
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)], outside: true });
        type('news.example');
        expect(ws.sent.at(-1)).toEqual({ type: 'navigate', tab: viewId, url: 'https://news.example/' });
        expect(onNavigate).not.toHaveBeenCalled();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        type('news.example');
        expect(onNavigate).toHaveBeenCalledWith('tab', 'https://news.example/');
    });

    it('sends outside websites to the server from a dashboard without a browser of its own', async () => {
        mocks.outside = true;
        const view = render(ui(<Tab viewId={viewId} url="https://example.com/" />));
        await socket();
        fireEvent.click(screen.getByText('Go outside'));
        expect(screen.getByTestId('share-error')).toHaveTextContent('stays here');
        view.unmount();
        mocks.desktop = false;
        FakeSocket.all = [];
        render(ui(<Tab viewId={viewId} url="https://example.com/" />));
        await socket();
        fireEvent.click(screen.getByTestId('local-tab'));
        expect(screen.getByTestId('share-error')).toHaveTextContent('stays here');
        fireEvent.click(screen.getByText('Go outside'));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [], outside: true });
        expect(ws.sent).toEqual([{ type: 'open', tab: viewId, url: 'https://news.example/' }]);
    });

    it('shows an address notice after an initial failure, then clears it after a later success', async () => {
        vi.stubGlobal('location', { origin: 'https://ubuntu-arm.example.ts.net' });
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();

        expect(screen.queryByTestId('server-browser-unavailable-at-address')).toBeNull();
        act(() => ws.onopen?.());
        expect(screen.queryByTestId('server-browser-unavailable-at-address')).toBeNull();
        vi.useFakeTimers();
        act(() => ws.drop(1006));
        expect(screen.getByTestId('server-browser-unavailable-at-address')).toHaveTextContent(
            "The browser isn't available at this address. Open CoC on the computer it runs on, at localhost.",
        );
        act(() => { vi.advanceTimersByTime(1100); });
        const retry = FakeSocket.all.at(-1)!;
        act(() => retry.onopen?.());
        retry.receive({ type: 'tabs', tabs: [] });
        vi.useRealTimers();
        expect(screen.queryByTestId('server-browser-unavailable-at-address')).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('leaves the server for an address that it does not open', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        const address = screen.getByLabelText('Address');
        fireEvent.change(address, { target: { value: 'https://example.com/' } });
        fireEvent.keyDown(address, { key: 'Enter' });
        expect(onNavigate).toHaveBeenLastCalledWith('tab', 'https://example.com/');
        expect(ws.sent.at(-1)).toEqual({ type: 'close', tab: viewId });
        expect(screen.getByTestId('local-tab')).toBeInTheDocument();
    });

    it('stays with its own chat when another chat comes on screen', async () => {
        const { rerender } = render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const first = await tabSocket();
        first.receive({ type: 'tabs', tabs: [page(viewId)] });
        rerender(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />, <Chat processId="other" />));
        await waitFor(() => expect(FakeSocket.all).toHaveLength(2));
        expect(first.readyState).toBe(1);
        fireEvent.click(screen.getByLabelText('Reload'));
        expect(first.sent.at(-1)).toMatchObject({ type: 'nav', tab: viewId });
    });

    it('says when the server turned its browser off, and does not reconnect', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        vi.useFakeTimers();
        ws.drop(BROWSER_STREAM_OFF);
        act(() => { vi.advanceTimersByTime(60_000); });
        vi.useRealTimers();
        expect(screen.getByRole('status')).toHaveTextContent('turned off');
        expect(FakeSocket.all).toHaveLength(1);
    });

    it('reconnects after a drop without opening the page twice', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        vi.useFakeTimers();
        ws.drop(1006);
        expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
        act(() => { vi.advanceTimersByTime(1100); });
        vi.useRealTimers();
        expect(FakeSocket.all).toHaveLength(2);
        FakeSocket.all[1].receive({ type: 'tabs', tabs: [page(viewId)] });
        expect(FakeSocket.all[1].sent.filter(message => message.type === 'open')).toEqual([]);
        expect(screen.queryByRole('status')).toBeNull();
    });

    const selection = {
        type: 'selection' as const, kind: 'element' as const, immediate: false, captureId: '1', rect: { x: 1, y: 2, width: 3, height: 4 },
        page: { url: 'http://localhost:3000/', title: 'Dev app', viewport: { width: 800, height: 600, devicePixelRatio: 1 } },
        element: { selector: '#save', shadowHosts: [], tag: 'button', id: 'save', classes: [], text: 'Save', outerHTML: '<button id="save">Save</button>' },
    };
    const image = { dataUrl: 'data:image/png;base64,cG5n', width: 3, height: 4 };
    const button = () => screen.getByRole('button', { name: 'Comment on page' });

    it('saves a comment written on the streamed page and draws its pin there', async () => {
        const saved = { id: 'c1', number: 1, comment: 'Wider', status: 'open', hasImage: true, selection, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' } as PageComment;
        api.create.mockImplementation(async () => { api.list.mockResolvedValue([saved]); return saved; });
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)], comments: true });
        await waitFor(() => expect(button()).toBeEnabled());
        fireEvent.click(button());
        const starts = () => ws.sent.filter(message => message.type === 'annotate');
        await waitFor(() => expect(starts()).toMatchObject([{ tab: viewId, action: 'start' }]));
        const { requestId } = starts()[0];
        const tell = (event: Extract<BrowserStreamServerMessage, { type: 'annotation' }>['event']) => ws.receive({ type: 'annotation', tab: viewId, requestId, event });
        tell({ type: 'started', active: true });
        await waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'true'));
        tell({ type: 'events', events: [{ ...selection, image }] });
        tell({ type: 'events', events: [{ type: 'comment', id: '1', number: 1, comment: 'Wider', selection, scroll: { x: 0, y: 5 } }] });
        await waitFor(() => expect(api.create).toHaveBeenCalledWith('ws', 'page', 'p', { comment: 'Wider', selection, scroll: { x: 0, y: 5 }, image: image.dataUrl }));
        // The overlay's own pin makes way for the saved one.
        await waitFor(() => expect(starts().at(-1)).toMatchObject({ action: 'remove', id: '1' }));
        const drawn = () => ws.sent.filter(message => message.type === 'pins').at(-1);
        await waitFor(() => expect(drawn()).toMatchObject({ tab: viewId, command: { pins: [{ id: 'c1', number: 1, target: { selector: '#save' } }] } }));
        expect(await screen.findByText('Wider')).toBeInTheDocument();
        ws.receive({ type: 'pins', tab: viewId, report: { gone: ['c1'], clicked: [] } });
        expect(await screen.findByText('Element is gone')).toBeInTheDocument();
        // The server ends the mode with the connection.
        ws.drop(1006);
        await waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'false'));
    });

    it('offers no comments on a server without them', async () => {
        render(ui(<ServerTab viewId={viewId} url="http://localhost:3000/" />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [page(viewId)] });
        expect(screen.queryByRole('button', { name: 'Comment on page' })).toBeNull();
        expect(ws.sent.some(message => message.type === 'pins')).toBe(false);
    });
});

describe('sharing a sign-in', () => {
    const cookies = [{ name: 'sid', value: 'v', domain: 'example.com', path: '/', secure: true, httpOnly: true }];
    const local = <Tab viewId="local-view" url="https://example.com/" />;

    it('is offered only while the chat\'s server accepts sign-ins', async () => {
        render(ui(local));
        await socket();
        expect(screen.queryByText('Share')).toBeNull();
    });

    it('sends the site to the server, keeps its page there and stops on request', async () => {
        mocks.signIns = true;
        mocks.shareSignIn.mockResolvedValue({ ok: true, site: 'example.com', url: 'https://example.com/', cookies });
        const { rerender } = render(ui(local));
        fireEvent.click(await screen.findByText('Share'));
        const ws = await socket();
        ws.receive({ type: 'tabs', tabs: [] });
        await waitFor(() => expect(ws.sent.at(-1)).toMatchObject({ type: 'share', tab: 'local-view', url: 'https://example.com/', cookies }));
        expect(mocks.shareSignIn).toHaveBeenCalledWith('local-view', 'ws', 'devbox');
        const { key } = ws.sent.at(-1) as { key: string };
        const shared = page(viewId, { url: 'https://example.com/', signedIn: ['example.com'] });
        ws.receive({ type: 'tabs', tabs: [shared] });
        ws.receive({ type: 'shared', tab: 'local-view' });

        rerender(ui(<ServerTab key="shared" viewId={viewId} url="https://example.com/" />));
        expect(await screen.findByTestId('server-browser-signed-in')).toHaveTextContent('example.com');
        const address = screen.getByLabelText('Address');
        fireEvent.change(address, { target: { value: 'https://app.example.com/' } });
        fireEvent.keyDown(address, { key: 'Enter' });
        expect(ws.sent.at(-1)).toEqual({ type: 'navigate', tab: viewId, url: 'https://app.example.com/' });

        vi.useFakeTimers();
        ws.drop(1006);
        expect(screen.getByText('Stop sharing')).toBeDisabled();
        act(() => { vi.advanceTimersByTime(1100); });
        vi.useRealTimers();
        const next = FakeSocket.all.at(-1)!;
        act(() => next.onopen?.());
        expect(next.sent[0]).toEqual({ type: 'resume', key });
        next.receive({ type: 'tabs', tabs: [shared] });
        fireEvent.click(screen.getByText('Stop sharing'));
        expect(next.sent.at(-1)).toEqual({ type: 'stopSharing' });
        next.receive({ type: 'tabs', tabs: [] });
        expect(screen.getByRole('alert')).toHaveTextContent('Sign-in sharing ended.');
        expect(screen.queryByText('Open again')).toBeNull();
        expect(next.sent.some(message => message.type === 'open')).toBe(false);
    });

    it('sends nothing when the user cancels, over a Dev Tunnel, or after a refusal, which it shows', async () => {
        mocks.signIns = true;
        mocks.shareSignIn.mockResolvedValue({ ok: false, reason: 'cancelled' });
        render(ui(local));
        const button = await screen.findByText('Share');
        const ws = await socket();
        ws.receive({ type: 'tabs', tabs: [] });
        fireEvent.click(button);
        await waitFor(() => expect(mocks.shareSignIn).toHaveBeenCalledOnce());
        expect(screen.getByTestId('share-error')).toBeEmptyDOMElement();

        mocks.serverKind = 'devtunnel';
        fireEvent.click(button);
        await waitFor(() => expect(screen.getByTestId('share-error')).toHaveTextContent('only with a server connected over SSH'));
        expect(mocks.shareSignIn).toHaveBeenCalledOnce();
        expect(ws.sent.some(message => message.type === 'share')).toBe(false);

        mocks.serverKind = 'ssh';
        mocks.shareSignIn.mockResolvedValue({ ok: true, site: 'example.com', url: 'https://example.com/', cookies });
        fireEvent.click(button);
        await waitFor(() => expect(ws.sent.some(message => message.type === 'share')).toBe(true));
        ws.receive({ type: 'error', tab: 'local-view', message: 'Sign-in sharing is turned off.' });
        await waitFor(() => expect(screen.getByTestId('share-error')).toHaveTextContent('Sign-in sharing is turned off.'));
    });
});

describe('useServerBrowserChat', () => {
    it('runs the chat\'s app from its tab and shows its page and output', async () => {
        mocks.apps = true;
        viewId = 'app:p';
        bindServerBrowserPage(viewId, { workspaceId: 'ws', routingRef: 'remote:srv:ws', processId: 'p' });
        render(ui(<Tab viewId={viewId} />));
        const ws = await tabSocket();
        await waitFor(() => expect(shownServerBrowserChat('scope')?.apps).toBe(true));
        ws.receive({ type: 'tabs', tabs: [], comments: true, apps: true });
        expect(ws.sent).toEqual([{ type: 'app', action: 'show', tab: viewId }]);
        const command = () => screen.getByLabelText('Command that starts the app') as HTMLInputElement;
        expect(screen.getByText(/gets a free port/)).toBeInTheDocument();
        expect(screen.getByText('Run')).toBeDisabled();
        ws.receive({ type: 'app', status: 'stopped', command: 'npm start' });
        expect(command().value).toBe('npm start');
        fireEvent.change(command(), { target: { value: ' npm run dev ' } });
        fireEvent.submit(screen.getByTestId('app-preview-bar'));
        expect(ws.sent.at(-1)).toEqual({ type: 'app', action: 'start', tab: viewId, command: 'npm run dev' });

        // The output shows until the page is there.
        ws.receive({ type: 'app', status: 'starting', command: 'npm run dev' });
        ws.receive({ type: 'appOutput', text: 'one ', more: false });
        ws.receive({ type: 'appOutput', text: '\u001b[2mtwo\u001b[22m', more: true });
        expect(screen.getByTestId('app-preview-output')).toHaveTextContent('one two');
        ws.receive({ type: 'tabs', tabs: [page(viewId)], comments: true, apps: true });
        expect(screen.queryByTestId('server-browser-view')).toBeNull();
        ws.receive({ type: 'app', status: 'running', command: 'npm run dev', url: 'http://localhost:3000/' });
        expect(screen.getByTestId('server-browser-view')).toBeInTheDocument();
        expect(screen.queryByTestId('app-preview-output')).toBeNull();
        expect(onPageState).toHaveBeenLastCalledWith('tab', { url: 'http://localhost:3000/', title: 'App' });
        expect(ws.sent.filter(message => message.type === 'open')).toEqual([]);
        fireEvent.click(screen.getByText('Output'));
        expect(screen.getByTestId('app-preview-output')).toHaveTextContent('one two');

        fireEvent.click(screen.getByText('Restart'));
        expect(ws.sent.at(-1)).toEqual({ type: 'app', action: 'start', tab: viewId });
        fireEvent.click(screen.getByText('Stop'));
        expect(ws.sent.at(-1)).toEqual({ type: 'app', action: 'stop' });
        ws.receive({ type: 'app', status: 'failed', command: 'npm run dev', error: 'The app ended: exit status: 1' });
        expect(screen.getByRole('alert')).toHaveTextContent('The app ended: exit status: 1');
        expect(screen.queryByTestId('server-browser-view')).toBeNull();
    });

    it('opens the page of an app that already runs, and says when the server runs no apps', async () => {
        viewId = 'app:p';
        bindServerBrowserPage(viewId, { workspaceId: 'ws', routingRef: 'remote:srv:ws', processId: 'p' });
        render(ui(<Tab viewId={viewId} />));
        const ws = await tabSocket();
        ws.receive({ type: 'tabs', tabs: [] });
        expect(screen.getByRole('status')).toHaveTextContent("can't run apps");
        ws.receive({ type: 'tabs', tabs: [], apps: true });
        ws.receive({ type: 'app', status: 'running', command: 'npm start', url: 'http://localhost:3000/' });
        expect(ws.sent.at(-1)).toEqual({ type: 'open', tab: viewId, url: 'http://localhost:3000/' });
    });

    it('shows the phone of a running iPhone app over the chat until the App tab has it', async () => {
        mocks.apps = true;
        const ChatWithPhone = () => {
            const app = useServerBrowserChat('ws', 'remote:srv:ws', 'phone');
            return app?.openApp && <SimulatorPhone chat={app.chat} openApp={app.openApp} />;
        };
        const revealed = vi.fn();
        const stop = subscribeWorkspaceDockReveal('scope', revealed);
        render(ui(null, <ChatWithPhone />));
        const ws = await socket();
        const view = 'app:phone' as const;
        const run = (status: 'running' | 'stopped', simulator?: typeof IPHONE) => ws.receive({ type: 'app', status, command: 'x', simulator });
        ws.receive({ type: 'tabs', tabs: [], apps: true });
        run('running');
        expect(screen.queryByTestId('simulator-phone')).toBeNull();

        run('running', IPHONE);
        ws.receive({ type: 'tabs', tabs: [page(view)], apps: true });
        // Its tab waits in the panel.
        expect(readUnifiedPanelState('scope').workspaceTabs.map(tab => tab.resourceId)).toContain(view);
        expect(revealed).not.toHaveBeenCalled();
        const phone = await screen.findByTestId('simulator-phone');
        const own = FakeSocket.all.at(-1)!;
        expect(own).not.toBe(ws);
        act(() => own.onopen?.());
        expect(own.sent.at(-1)).toMatchObject({ type: 'watch', tab: view, width: 402, height: 874 });
        // Only the screen is shown, wherever the page puts it, once the page has the phone's size.
        const at = { type: 'screen', tab: view, x: 40.2, y: 87.4, width: 201, height: 437 } as const;
        own.receive({ ...at, page: { width: 900, height: 874 } });
        expect(phone).toHaveClass('invisible');
        own.receive({ ...at, page: { width: 402, height: 874 } });
        expect(phone).not.toHaveClass('invisible');
        const shown = screen.getByTestId('server-browser-view').parentElement!.style;
        expect([shown.left, shown.top, shown.width, shown.height].map(parseFloat)).toEqual([-20, -20, 200, 200].map(value => expect.closeTo(value)));

        fireEvent.click(screen.getByLabelText('Open in the App tab'));
        expect(revealed).toHaveBeenCalled();
        // Closing the tab leaves the page, which the phone and the agent still use.
        const before = ws.sent.length;
        closeServerBrowserPage(view);
        expect(ws.sent.slice(before)).toEqual([]);
        fireEvent.click(screen.getByLabelText(/^Hide/));
        expect(screen.queryByTestId('simulator-phone')).toBeNull();
        expect(own.readyState).toBe(3);
        // A new run shows it again.
        run('stopped', IPHONE);
        run('running', IPHONE);
        expect(await screen.findByTestId('simulator-phone')).toBeInTheDocument();
        stop();
        cleanup();
        closeServerBrowserPage(view);
    });

    describe('with simulators', () => {
        const chat = { workspaceId: 'ws', routingRef: 'remote:srv:ws', processId: 'p' };
        const asked = (ws: FakeSocket) => ws.sent.filter(message => message.type === 'simulator').map(({ type: _type, tab: _tab, ...action }) => action);
        const opened = async () => {
            mocks.apps = true;
            viewId = 'app:p';
            bindServerBrowserPage(viewId, chat);
            render(ui(<Tab viewId={viewId} />));
            const ws = await tabSocket();
            ws.receive({ type: 'tabs', tabs: [], apps: true, simulators: true });
            return ws;
        };
        /** A square page whose middle shows the phone. */
        const attached = async (simulator: BrowserStreamApp['simulator'] = IPHONE) => {
            const ws = await opened();
            ws.receive({ type: 'tabs', tabs: [page(viewId)], apps: true, simulators: true });
            ws.receive({ type: 'app', status: 'running', command: '', attached: true, simulator, url: 'http://localhost:3000/' });
            ws.receive({ type: 'screen', tab: viewId, x: 200, y: 50, width: 300, height: 600, page: { width: 700, height: 700 } });
            ws.sent.length = 0;
            return ws;
        };
        const choose = (menu: string | RegExp, ...items: string[]) => {
            fireEvent.click(screen.getByRole('button', { name: menu }));
            for (const name of items) fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^✓?${name}`) }));
        };

        it('attaches one of the Mac\'s, adds one, and says what a Mac without any needs', async () => {
            const ws = await opened();
            expect(asked(ws)).toEqual([{ action: 'list' }]);
            expect(screen.queryByRole('button', { name: 'Attach simulator' })).toBeNull();
            ws.receive({ type: 'simulators', tab: viewId, devices: [{ ...IPHONE, running: false }, { ...IPHONE, udid: 'U2', name: 'iPad', family: 'tablet' }] });
            // One that is on already is offered first; picking another only draws it.
            expect(screen.getByRole('heading')).toHaveTextContent('iPad');
            choose(/^iPad/);
            expect(screen.getByRole('menuitem', { name: /iPad.*running/ })).toBeInTheDocument();
            fireEvent.click(screen.getByRole('menuitem', { name: /iPhone 17/ }));
            expect(screen.getByRole('heading')).toHaveTextContent('iPhone 17');
            expect(asked(ws).some(({ action }) => action === 'attach')).toBe(false);
            fireEvent.click(screen.getByRole('button', { name: 'Attach simulator' }));
            expect(asked(ws).at(-1)).toEqual({ action: 'attach', device: 'U1' });
            ws.receive({ type: 'app', status: 'starting', command: '', attached: true, simulator: IPHONE });
            expect(screen.getByRole('button', { name: 'Starting' })).toBeDisabled();
            ws.receive({ type: 'app', status: 'stopped', command: '', simulator: IPHONE });

            choose(/^iPhone 17/, 'Add simulator');
            expect(asked(ws).at(-1)).toEqual({ action: 'kinds' });
            ws.receive({ type: 'simulatorKinds', tab: viewId, systems: [{ id: 'ios', name: 'iOS 26.0', kinds: [{ id: 'k1', name: 'iPhone 17' }, { id: 'k2', name: 'iPad' }] }] });
            fireEvent.change(screen.getByLabelText('Device type'), { target: { value: 'k2' } });
            fireEvent.click(screen.getByRole('button', { name: 'Add' }));
            expect(asked(ws).at(-1)).toEqual({ action: 'add', name: 'iPad', kind: 'k2', os: 'ios' });

            ws.receive({ type: 'simulators', tab: viewId, devices: [], setup: { xcode: true, ios: false } });
            expect(screen.getByTestId('simulator-setup')).toHaveTextContent(/✓ Install Xcode.*○ Download iOS/);
        });

        it('asks the chat\'s agent to build and run the app in it', async () => {
            const ws = await opened();
            ws.receive({ type: 'simulators', tab: viewId, devices: [IPHONE] });
            api.sendMessage.mockRejectedValueOnce(new Error('The chat is gone'));
            fireEvent.click(screen.getByText('Ask AI to run'));
            await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The chat is gone'));
            fireEvent.click(screen.getByText('Ask AI to run'));
            expect(await screen.findByText('Asked')).toBeDisabled();
            expect(screen.queryByRole('alert')).toBeNull();
            expect(api.sendMessage).toHaveBeenLastCalledWith('p', { content: expect.stringMatching(/iPhone 17 \(iOS 26\.0\) with app_preview, device U1/), deliveryMode: 'enqueue' }, { workspace: 'ws' });
        });

        it('opens from a button in the chat\'s header, where there are simulators', async () => {
            const openApp = vi.fn();
            render(<SimulatorButton chat={chat} openApp={openApp} className="" />);
            const ws = await socket();
            ws.receive({ type: 'tabs', tabs: [], apps: true });
            expect(screen.queryByRole('button')).toBeNull();
            ws.receive({ type: 'tabs', tabs: [], apps: true, simulators: true });
            fireEvent.click(screen.getByRole('button', { name: 'iOS Simulator' }));
            expect(openApp).toHaveBeenCalledOnce();
        });

        it('drives the simulator with its buttons, menus and keys', async () => {
            const ws = await attached();
            expect(screen.queryByTestId('browser-toolbar')).toBeNull();
            const pane = screen.getByTestId('simulator-pane');
            for (const label of ['Home', 'Rotate right', 'Save a screenshot', 'Record the screen']) fireEvent.click(screen.getByRole('button', { name: label }));
            expect(asked(ws)).toEqual([{ action: 'press', value: 'home' }, { action: 'rotate', value: 'right' }, { action: 'screenshot' }, { action: 'record' }]);
            choose('Device', 'Appearance', 'Dark');
            expect(asked(ws).slice(-2)).toEqual([{ action: 'settings' }, { action: 'setting', name: 'appearance', value: 'dark' }]);
            choose('Device', 'Location', 'Custom location');
            fireEvent.change(screen.getByLabelText('Latitude, longitude'), { target: { value: '48.1, 11.5' } });
            fireEvent.click(screen.getByRole('button', { name: 'Done' }));
            expect(asked(ws).at(-1)).toEqual({ action: 'location', latitude: 48.1, longitude: 11.5 });
            choose('Device', 'Erase all');
            expect(asked(ws).at(-1)).toEqual({ action: 'settings' });
            fireEvent.click(screen.getByRole('button', { name: 'Erase' }));
            expect(asked(ws).at(-1)).toEqual({ action: 'erase' });

            const field = pane.querySelector('textarea')!;
            fireEvent.keyDown(field, { key: 'l', ctrlKey: true });
            fireEvent.keyDown(field, { key: 'ArrowUp', ctrlKey: true });
            fireEvent.keyDown(field, { key: 'H', ctrlKey: true, shiftKey: true });
            expect(asked(ws).slice(-3)).toEqual(['lock', 'volume_up', 'home'].map(value => ({ action: 'press', value })));
            // Everything else is typed.
            fireEvent.keyDown(field, { key: 'a', code: 'KeyA' });
            expect(ws.sent.at(-1)).toMatchObject({ type: 'input', input: { kind: 'key', key: 'a' } });

            choose('View', 'Resolution', '25%');
            expect(ws.sent.at(-1)).toMatchObject({ type: 'watch', scale: 0.25 });
            choose(/^iPhone 17/, 'Detach');
            expect(asked(ws).at(-1)).toEqual({ action: 'detach' });
        });

        it('has the buttons of the device, and says when the agent uses it', async () => {
            const ws = await attached({ ...IPHONE, family: 'duo', agent: true, recording: true });
            expect(screen.getByRole('status')).toHaveTextContent('agent is using');
            fireEvent.click(screen.getByText('Half open'));
            fireEvent.click(screen.getByLabelText('Stop and save the recording'));
            expect(asked(ws)).toEqual([{ action: 'fold', angle: 90 }, { action: 'stopRecording' }]);
            ws.receive({ type: 'app', status: 'running', command: '', attached: true, simulator: { ...IPHONE, udid: 'TV', family: 'tv' } });
            ws.receive({ type: 'screen', tab: viewId, x: 0, y: 0, width: 700, height: 394, page: { width: 700, height: 700 } });
            fireEvent.click(screen.getByLabelText('Left'));
            expect(ws.sent.slice(-2).map(message => 'input' in message && 'event' in message.input && message.input)).toMatchObject([{ key: 'ArrowLeft', event: 'down' }, { key: 'ArrowLeft', event: 'up' }]);
        });

        it('adds a picked element with a comment to the chat\'s message', async () => {
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => {}, set: () => true }) as never);
            vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
            const ws = await attached();
            fireEvent.click(screen.getByLabelText('Select an element'));
            expect(asked(ws)).toEqual([{ action: 'elements' }]);
            const whole = { label: 'App', x: 0, y: 0, width: 1, height: 1 };
            ws.receive({ type: 'simulatorElements', tab: viewId, elements: [whole, { id: 'ok', label: 'OK', role: 'button', x: 0.2, y: 0.2, width: 0.2, height: 0.2 }] });
            const pick = screen.getByTestId('simulator-pick');
            pick.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
            fireEvent.click(pick, { clientX: 30, clientY: 30 });
            expect(screen.getByTestId('simulator-note')).toHaveTextContent('OK');
            fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Bigger' } });
            fireEvent.click(screen.getByText('Add to message'));
            expect(screen.queryByTestId('simulator-note')).toBeNull();
            // The whole screen, with a second comment.
            fireEvent.click(screen.getByText('Ask'));
            fireEvent.click(screen.getByText('Add to message'));
            const chips = getBrowserAnnotationChips(chat);
            expect(chips.map(({ number, comment, selection }) => [number, comment, selection.kind, selection.element?.text])).toEqual([[1, 'Bigger', 'element', 'OK'], [2, '', 'area', undefined]]);
            expect(formatBrowserAnnotationChips(chips)).toContain('iPhone 17 (iOS 26.0)');
            resetBrowserAnnotationChipsForTest();
            vi.restoreAllMocks();
        });
    });

    describe('with a page the thread opened', () => {
        const Previewed = () => {
            const pages = useServerBrowserChat('ws', 'remote:srv:ws', 'p');
            return pages && <PagePreview chat={pages.chat} openPage={pages.openPage} />;
        };
        const shown = async (host = true) => {
            render(host ? ui(null, <Previewed />) : <Previewed />);
            await socket();
            const list = (...tabs: ReturnType<typeof page>[]) => {
                // The preview connects once there is a page.
                for (let at = 0; at < FakeSocket.all.length; at++) {
                    act(() => FakeSocket.all[at].onopen?.());
                    FakeSocket.all[at].receive({ type: 'tabs', tabs, control: true });
                }
            };
            const sent = () => FakeSocket.all.flatMap(ws => ws.sent);
            return { list, sent };
        };
        const box = () => screen.queryByTestId('page-preview');
        const id = (name: string) => `${name}-${viewId}`;

        it('shows the newest one over the chat until it is hidden or closed', async () => {
            const reveal = vi.fn();
            const unsubscribe = subscribeWorkspaceDockReveal('scope', reveal);
            const { list } = await shown();
            expect(box()).toBeNull();
            list(page(id('a')));
            expect(box()).toHaveTextContent('Dev app');
            expect(await screen.findByText('Remote · devbox')).toBeInTheDocument();
            list(page(id('a')), page(id('b'), { title: 'Second' }));
            expect(box()).toHaveTextContent('Second');
            expect(reveal).not.toHaveBeenCalled();
            expect(readUnifiedPanelState('scope').workspaceTabs).toEqual([]);
            fireEvent.click(screen.getByLabelText(/^Hide/));
            expect(box()).toBeNull();
            list(page(id('a')), page(id('b'), { title: 'Third', url: 'http://localhost:3000/next' }));
            expect(box()).toHaveTextContent('Third');
            list();
            expect(box()).toBeNull();
            unsubscribe();
        });

        it('opens it large to watch, and takes it over from the thread until it is handed back', async () => {
            const { list, sent } = await shown(false);
            list(page(id('a'), { canGoBack: true }));
            const canvas = () => screen.getByTestId('server-browser-canvas');
            fireEvent.click(screen.getByTestId('page-preview-open'));
            const dialog = screen.getByRole('dialog', { name: 'Dev app' });
            expect(box()).toBeNull();
            expect(dialog).toHaveTextContent('localhost:3000');
            // A chat without a panel has nowhere else to show it.
            expect(screen.queryByText('Open beside chat')).toBeNull();
            fireEvent.mouseDown(canvas());
            expect(screen.getByLabelText('Back')).toBeDisabled();
            expect(sent().some(message => message.type === 'input')).toBe(false);

            fireEvent.click(screen.getByText('Take over'));
            expect(sent().at(-1)).toEqual({ type: 'control', held: true });
            expect(screen.getByRole('status')).toHaveTextContent('waits until you hand');
            fireEvent.mouseDown(canvas());
            expect(sent().at(-1)).toMatchObject({ type: 'input', tab: id('a'), input: { kind: 'mouse', event: 'down' } });
            fireEvent.click(screen.getByLabelText('Back'));
            expect(sent().at(-1)).toEqual({ type: 'nav', tab: id('a'), action: 'back' });
            fireEvent.click(screen.getByText('Hand back'));
            expect(sent().filter(message => message.type === 'control').at(-1)).toEqual({ type: 'control', held: false });

            fireEvent.click(screen.getByText('Take over'));
            fireEvent.click(screen.getByLabelText('Close'));
            expect(sent().filter(message => message.type === 'control').at(-1)).toEqual({ type: 'control', held: false });
            expect(box()).toBeInTheDocument();
        });

        it('moves it to the panel beside the chat', async () => {
            const { list } = await shown();
            list(page(id('a')), page(id('b'), { title: 'Second' }));
            fireEvent.click(screen.getByTestId('page-preview-open'));
            fireEvent.click(screen.getByText('Open beside chat'));
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(readUnifiedPanelState('scope').workspaceTabs.map(tab => tab.resourceId)).toEqual([id('b')]);
            // The panel has that one now.
            expect(box()).toHaveTextContent('Dev app');
            closeServerBrowserPage(id('b'));
        });
    });

    it('opens a signed-in site in the panel, quietly when it was already open', async () => {
        const [old, fresh] = [`old-${viewId}`, `new-${viewId}`];
        const signed = (id: string, extra = {}) => page(id, { signedIn: ['example.com'], ...extra });
        const reveal = vi.fn();
        const unsubscribe = subscribeWorkspaceDockReveal('scope', reveal);
        render(ui(null));
        const ws = await socket();
        ws.receive({ type: 'tabs', tabs: [signed(old), page('other')] });
        const tabs = () => readUnifiedPanelState('scope').workspaceTabs.map(tab => tab.resourceId);
        expect(tabs()).toEqual([old]);
        expect(reveal).not.toHaveBeenCalled();
        ws.receive({ type: 'tabs', tabs: [signed(old), signed(fresh, { title: 'Second' })] });
        expect(tabs()).toEqual([old, fresh]);
        expect(reveal).toHaveBeenCalledOnce();
        unsubscribe();
        closeServerBrowserPage(fresh);
        expect(ws.sent).toEqual([{ type: 'close', tab: fresh }]);
        closeServerBrowserPage(old);
    });
});
