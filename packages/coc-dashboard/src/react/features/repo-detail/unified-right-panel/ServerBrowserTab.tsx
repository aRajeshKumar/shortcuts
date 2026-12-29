import { browserApprovalSite } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { useCocClient } from '../../../repos/cloneRouting';
import { desktopBrowserBridge, openUrlInSystemBrowser } from '../../../shared/file-path/browser-bridge';
import { BrowserAnnotationButton } from '../../../shared/file-path/BrowserAnnotationButton';
import { useBrowserPageComments } from '../../../shared/file-path/useBrowserPageComments';
import { getBrowserSearchEngine } from '../../../utils/config';
import { isMacPlatform } from '../../../utils/composerKeyboardShortcuts';
import { isLoopbackUrl } from '../../../utils/isLoopbackUrl';
import { AppPreviewBar } from './AppPreviewBar';
import { BrowserAddressBar } from './BrowserAddressBar';
import { BrowserToolbarMenu } from './BrowserToolbarMenu';
import { NativeViewNavButtons, nativeViewToolbar, nativeViewToolbarButton } from './NativeViewTab';
import { ServerBrowserView } from './ServerBrowserView';
import { RemotePageBadge, ServerPreviewOffer, useChatServerName } from './ServerPreviewOffer';
import { SimulatorPane } from './SimulatorPane';
import { SimulatorPicker } from './SimulatorPicker';
import { acquireServerBrowser, appViewId, bindServerBrowserPage, boundServerBrowserChat, closeServerBrowserPage, shownChatElsewhere, shownServerBrowserChat, signInServerName, subscribeShownServerBrowserChats, type ServerBrowserChat, type ServerBrowserConnection } from './serverBrowser';
import { useServerBrowser } from './useServerBrowserChat';
import { serverBrowserAnnotation } from './serverBrowserAnnotation';
import { UnifiedBrowserTab, type UnifiedBrowserTabProps } from './UnifiedBrowserTab';
import { resolveTypedBrowserAddress } from './unifiedBrowserTabs';
import { isCocAddressText } from './unifiedPanelAddresses';
import { tr } from '../../../../i18n';

/**
 * A panel browser tab. Addresses load on this computer, whatever chat is beside the panel; a page of a chat's server
 * that the user moved here stays on that server. Where there is no browser on this computer, a server that opens
 * outside websites does. A localhost address opened from a chat on another computer offers that computer's page when
 * it does not load here.
 */
export function BrowserTab({ panelScope, ...props }: UnifiedBrowserTabProps & { panelScope: string }) {
    const { viewId, tabId, url, onNavigate } = props;
    const shown = useSyncExternalStore(subscribeShownServerBrowserChats, () => shownServerBrowserChat(panelScope));
    const elsewhere = useSyncExternalStore(subscribeShownServerBrowserChats, () => shownChatElsewhere(panelScope));
    // A thread shown in the panel leaves the screen as this tab opens.
    const [opener] = useState(elsewhere);
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    const start = useRef<string>();
    const chat = boundServerBrowserChat(viewId);
    if (chat) {
        return <ServerBrowserTab {...props} key={viewId} chat={chat} start={start.current} onLeave={address => { start.current = undefined; closeServerBrowserPage(viewId); redraw(); onNavigate(tabId, address); }} />;
    }
    const openOn = (server: ServerBrowserChat, address: string) => {
        bindServerBrowserPage(viewId, server);
        start.current = address;
        redraw();
        onNavigate(tabId, address);
    };
    const bridge = desktopBrowserBridge();
    const other = opener ?? elsewhere;
    const shareSignIn = shown?.signIns && bridge?.shareSignIn && (async () => {
        const reply = await bridge.shareSignIn!(viewId, props.sessionKey, await signInServerName(shown.chat));
        if (!reply.ok) {
            if (reply.reason === 'cancelled') return;
            throw new Error(reply.message ?? tr('repoDetail.couldNotShareTheSignIn', { reason: reply.reason }));
        }
        const { connection, release } = acquireServerBrowser(shown.chat);
        // The page shows up in the chat's tab list, which opens its panel tab.
        try { await connection.share(viewId, reply.url, reply.cookies); } finally { release(); }
    });
    return <UnifiedBrowserTab {...props} shareSignIn={shareSignIn || undefined}
        notHere={other && url && isLoopbackUrl(url) ? <ServerPreviewOffer chat={other} onOpen={() => openOn(other, url)} /> : undefined}
        openElsewhere={address => {
            if (bridge || !shown?.outside || isLoopbackUrl(address)) return false;
            openOn(shown.chat, address);
            return true;
        }} />;
}

type ServerBrowserTabProps = UnifiedBrowserTabProps & {
    chat: ServerBrowserChat;
    /** The address typed to open this tab here. */
    start?: string;
    /** The user typed an address that this browser does not open. */
    onLeave(address: string): void;
};

function ServerBrowserTab({ chat, ...props }: ServerBrowserTabProps) {
    const connection = useServerBrowser(chat);
    return connection ? <ConnectedTab {...props} connection={connection} /> : null;
}

function ConnectedTab({ connection, viewId, tabId, url, start, active, visible, onPageState, onLeave }: Omit<ServerBrowserTabProps, 'chat'> & { connection: ServerBrowserConnection }) {
    const { connected, initialConnectionFailed, off, tabs, comments, apps, outside, simulators, app } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
    const unavailableAtAddress = initialConnectionFailed && !off && !isLoopbackUrl(window.location.origin);
    const showsApp = viewId === appViewId(connection.chat.processId);
    // The page of an app that does not run is dead.
    const tab = showsApp && app?.status !== 'running' ? undefined : tabs?.find(candidate => candidate.id === viewId);
    const simulator = showsApp && tab ? app?.simulator : undefined;
    const appStopped = !app || app.status === 'stopped' || app.status === 'failed';
    const [error, setError] = useState<string | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const server = useChatServerName(connection.chat);
    const [seen, markSeen] = useReducer(() => true, false);
    const address = useRef<HTMLInputElement>(null);
    const wanted = useRef(start);
    // The tab's stored address can still be the one it leaves when this view first shows.
    if (showsApp) wanted.current ??= app?.url;
    else if (wanted.current === undefined && isLoopbackUrl(url)) wanted.current = url;

    useEffect(() => connection.onMessage(message => { if (message.type === 'error' && message.tab === viewId) setError(message.message); }), [connection, viewId]);

    const go = (target: string) => {
        wanted.current = target;
        setError(null);
        connection.send({ type: tab ? 'navigate' : 'open', tab: viewId, url: target });
    };
    // A page that is not there yet opens once; one that went away waits for the user.
    const asked = useRef(false);
    useEffect(() => {
        if (tab) { asked.current = true; markSeen(); return; }
        if (!connected || asked.current || !wanted.current) return;
        asked.current = true;
        connection.send({ type: 'open', tab: viewId, url: wanted.current });
    }, [connected, connection, tab, viewId, url, app?.url]);

    const pageUrl = tab?.url;
    const title = tab?.title;
    const reportPage = useRef(onPageState);
    reportPage.current = onPageState;
    useEffect(() => {
        if (pageUrl === undefined) return;
        wanted.current = pageUrl;
        reportPage.current(tabId, { url: pageUrl, title: showsApp ? tr('repoDetail.app') : title ?? '' });
    }, [tabId, pageUrl, title, showsApp]);

    const nav = (action: 'back' | 'forward' | 'reload') => {
        setError(null);
        connection.send({ type: 'nav', tab: viewId, action });
    };
    const openTyped = (typed: string) => {
        if (isCocAddressText(typed)) { onLeave(typed); return; }
        const result = resolveTypedBrowserAddress(typed, getBrowserSearchEngine());
        if (!result.ok) { setError(result.reason); return; }
        const site = browserApprovalSite(result.url);
        if (isLoopbackUrl(result.url) || outside && !showsApp || site && tab?.signedIn?.includes(site)) go(result.url);
        else onLeave(result.url);
        return result.url;
    };

    const { chat } = connection;
    const annotation = useMemo(() => serverBrowserAnnotation(connection), [connection]);
    const pageComments = useBrowserPageComments({
        client: useCocClient(chat.routingRef),
        owner: comments ? chat : null,
        url: tab && !tab.loading ? tab.url : undefined,
        documentKey: viewId,
        shown: active && visible && connected,
        // An older server never answers.
        showPins: !comments ? undefined : command => annotation.showPins(viewId, chat.routingRef, command),
        navigate: go,
    });

    const signedIn = useRef(tab?.signedIn);
    signedIn.current = tab ? tab.signedIn : signedIn.current;
    const message = !tab && connected && signedIn.current ? tr('repoDetail.signInSharingEnded') : error ?? (seen && !tab && connected && (!showsApp || app?.status === 'running') ? tr('repoDetail.thisPageWasClosed') : null);
    return (
        <div
            className="flex min-h-0 flex-1 flex-col bg-white text-[#1f1f1f] dark:bg-page-dark dark:text-ink-dark"
            data-testid="server-browser-tab"
            onKeyDown={event => {
                const mac = isMacPlatform();
                if (event.defaultPrevented || event.altKey || event.shiftKey || !(mac ? event.metaKey : event.ctrlKey)) return;
                const key = event.key.toLowerCase();
                if (key === 'r' && tab) { if (!event.repeat) nav('reload'); }
                else if (key === 'l') { address.current?.focus(); address.current?.select(); }
                else return;
                event.preventDefault();
                event.stopPropagation();
            }}
        >
            {(tab ? !simulator : !showsApp) && <div className={`flex min-w-0 flex-wrap ${nativeViewToolbar}`} data-testid="browser-toolbar">
                <NativeViewNavButtons
                    canGoBack={tab?.canGoBack ?? false}
                    canGoForward={tab?.canGoForward ?? false}
                    disabled={!tab || !connected}
                    onNav={action => { if (action !== 'stop') nav(action); }}
                    testIdPrefix="browser"
                />
                <RemotePageBadge chat={connection.chat} />
                <BrowserAddressBar
                    inputRef={address}
                    url={pageUrl ?? url}
                    enabled={active && visible}
                    ownerKey={viewId}
                    invalid={error !== null}
                    onEdit={() => setError(null)}
                    onOpen={openTyped}
                />
                {server && <BrowserToolbarMenu
                    open={menuOpen && active && visible}
                    onOpenChange={setMenuOpen}
                    gitZoom={null}
                    remote={{ name: server, connected }}
                    canOpenExternal={Boolean(pageUrl ?? url)}
                    onOpenExternal={() => { const target = pageUrl ?? url; if (target) void openUrlInSystemBrowser(target); }}
                />}
                {comments && <BrowserAnnotationButton
                    bridge={annotation} sessionKey={chat.routingRef} viewId={viewId} tabId={tabId}
                    active={active && visible} ready={connected && Boolean(tab) && !tab?.loading} excluded={false}
                    documentKey={pageUrl ?? ''} chatOwner={chat} onComment={pageComments.onComment} />}
                {pageComments.toggle}
            </div>}
            {showsApp && connected && (apps
                ? <AppPreviewBar connection={connection} viewId={viewId} app={app} onStart={() => setError(null)}>
                    {simulators && appStopped && <div className="flex flex-shrink-0 px-3 py-2"><SimulatorPicker connection={connection} viewId={viewId} onAct={() => setError(null)} /></div>}
                </AppPreviewBar>
                : <div role="status" className="px-3 py-1.5 text-[11px] text-ink-soft dark:text-ink-dark-muted">{tr('repoDetail.appPreviewsAreTurnedOff')}</div>)}
            {tab?.signedIn && (
                <div className="flex items-center gap-2 px-3 py-1 text-[11px] text-ink-soft dark:text-ink-dark-muted" data-testid="server-browser-signed-in">
                    <span className="min-w-0 flex-1 truncate">{tr('repoDetail.sharedSignInSignedIn', { signedIn: tab.signedIn.join(', ') })}</span>
                    <button className={nativeViewToolbarButton} type="button" disabled={!connected} onClick={() => connection.stopSharing()}>{tr('repoDetail.stopSharing')}</button>
                </div>
            )}
            {!connected && (off || tabs) && (
                <div role="status" className="px-3 py-1.5 text-[11px] text-ink-soft dark:text-ink-dark-muted">
                    {off ? tr('repoDetail.theBrowserOnTheChatsServer') : tr('repoDetail.reconnecting')}
                </div>
            )}
            {unavailableAtAddress && (
                <div role="status" className="px-3 py-1.5 text-[11px] text-ink-soft dark:text-ink-dark-muted" data-testid="server-browser-unavailable-at-address">
                    {tr('repoDetail.browserUnavailableAtAddress')}
                </div>
            )}
            {message && (
                <div role="alert" className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-[#a1260d] dark:text-danger-dark" data-testid="server-browser-error">
                    <span className="min-w-0 break-words">{message}</span>
                    {!tab && connected && wanted.current && !signedIn.current && <button className={nativeViewToolbarButton} type="button" onClick={() => go(wanted.current!)}>{tr('repoDetail.openAgain')}</button>}
                </div>
            )}
            {tab && simulator && <SimulatorPane key={simulator.udid} connection={connection} viewId={viewId} simulator={simulator} shown={active && visible} onAct={() => setError(null)} />}
            {tab && !simulator && (
                <div className="flex min-h-0 flex-1">
                    <ServerBrowserView connection={connection} tab={viewId} shown={active && visible} />
                    {pageComments.rail}
                </div>
            )}
        </div>
    );
}
