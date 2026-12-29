import { browserApprovalSite } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { useCloneBaseUrl, useCocClient } from '../../../repos/cloneRouting';
import { resolveCloneRoute } from '../../../repos/cloneRegistry';
import { desktopBrowserBridge, openUrlInSystemBrowser } from '../../../shared/file-path/browser-bridge';
import { BrowserAnnotationButton } from '../../../shared/file-path/BrowserAnnotationButton';
import { useBrowserPageComments } from '../../../shared/file-path/useBrowserPageComments';
import { getBrowserSearchEngine } from '../../../utils/config';
import { isMacPlatform } from '../../../utils/composerKeyboardShortcuts';
import { isLoopbackUrl } from '../../../utils/isLoopbackUrl';
import { AppPreviewBar } from './AppPreviewBar';
import { BrowserAddressBar } from './BrowserAddressBar';
import { BrowserOffMessage } from './BrowserOffMessage';
import { NativeViewNavButtons, nativeViewToolbar, nativeViewToolbarButton } from './NativeViewTab';
import { ServerBrowserView } from './ServerBrowserView';
import { SimulatorPane } from './SimulatorPane';
import { SimulatorPicker } from './SimulatorPicker';
import { acquireServerBrowser, appViewId, bindServerBrowserPage, boundServerBrowserChat, closeServerBrowserPage, hasChatWithBrowserOff, isPageOpenedHere, setPageOpenedHere, shownServerBrowserChat, signInServerName, subscribeShownServerBrowserChats, type ServerBrowserChat, type ServerBrowserConnection } from './serverBrowser';
import { useServerBrowser, useServerBrowserEnabled } from './useServerBrowserChat';
import { serverBrowserAnnotation } from './serverBrowserAnnotation';
import { UnifiedBrowserTab, type UnifiedBrowserTabProps } from './UnifiedBrowserTab';
import { resolveTypedBrowserAddress } from './unifiedBrowserTabs';
import { isCocAddressText } from './unifiedPanelAddresses';
import { tr } from '../../../../i18n';

/**
 * A panel browser tab. While the chat beside the panel uses its server's own browser, local
 * addresses mean that server, so they open there; every other page opens on this computer. Where
 * there is no browser on this computer to open it, a server that opens outside websites does. A
 * local address of another computer's tab never loads here unless the user asks for it.
 */
export function BrowserTab({ panelScope, ...props }: UnifiedBrowserTabProps & { panelScope: string }) {
    const { viewId, tabId, url, onNavigate, sessionKey } = props;
    const shown = useSyncExternalStore(subscribeShownServerBrowserChats, () => shownServerBrowserChat(panelScope));
    useCloneBaseUrl(sessionKey); // The owning server can be registered after the tab shows.
    const remote = resolveCloneRoute(sessionKey).kind !== 'local';
    const ownerEnabled = useServerBrowserEnabled(remote ? sessionKey : undefined);
    const chatBehind = useSyncExternalStore(subscribeShownServerBrowserChats, () => hasChatWithBrowserOff(panelScope, sessionKey));
    // Until its chat knows the browser is on, the address would still load here.
    const blocked = remote && (ownerEnabled !== true || chatBehind);
    // Follows addresses the user or the agent opened, not where a page on this computer redirected.
    const [local, setLocal] = useState(() => !isPageOpenedHere(viewId) && (isLoopbackUrl(url) || boundServerBrowserChat(viewId) !== undefined));
    const start = useRef<string>();
    const chat = boundServerBrowserChat(viewId) ?? (local && shown?.state === 'on' ? shown.chat : undefined);
    useEffect(() => { if (local && chat) bindServerBrowserPage(viewId, chat); }, [local, chat, viewId]);

    if (local && chat) {
        return <ServerBrowserTab {...props} key={viewId} chat={chat} start={start.current} onLeave={address => { start.current = undefined; closeServerBrowserPage(viewId); setLocal(false); onNavigate(tabId, address); }} />;
    }
    const bridge = desktopBrowserBridge();
    if (local && blocked && ownerEnabled === false && url) {
        return <BrowserOffMessage owner={sessionKey} viewId={viewId} url={url} active={props.active} visible={props.visible}
            onOpen={address => { setLocal(isLoopbackUrl(address)); onNavigate(tabId, address); }}
            onOpenHere={() => {
                // The web dashboard cannot show the page itself.
                if (!bridge) { void openUrlInSystemBrowser(url); return; }
                setPageOpenedHere(viewId, true);
                setLocal(false);
            }} />;
    }
    // Loading the address here first would reach this computer's own local server.
    if (local && (blocked || shown?.state === 'unknown')) return <div className="min-h-0 flex-1" data-testid="server-browser-pending" />;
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
    return <UnifiedBrowserTab {...props} shareSignIn={shareSignIn || undefined} openElsewhere={address => {
        if (blocked && isLoopbackUrl(address)) {
            // The page the user already chose to open here stays here.
            if (isPageOpenedHere(viewId) && url && URL.canParse(url) && new URL(url).origin === new URL(address).origin) return false;
        } else if (!shown || !isLoopbackUrl(address) && (bridge || !shown.outside)) return false;
        setPageOpenedHere(viewId, false);
        start.current = address;
        setLocal(true);
        onNavigate(tabId, address);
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
                <BrowserAddressBar
                    inputRef={address}
                    url={pageUrl ?? url}
                    enabled={active && visible}
                    ownerKey={viewId}
                    invalid={error !== null}
                    onEdit={() => setError(null)}
                    onOpen={openTyped}
                />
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
