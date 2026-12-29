import type { BrowserStreamTab } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useLayoutEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { Button } from '../../../ui/Button';
import { Dialog } from '../../../ui/Dialog';
import { tr } from '../../../../i18n';
import { NativeViewNavButtons, nativeViewToolbarButton } from './NativeViewTab';
import { appViewId, boundServerBrowserChat, type ServerBrowserChat, type ServerBrowserConnection } from './serverBrowser';
import { RemotePageBadge } from './ServerPreviewOffer';
import { ServerBrowserView } from './ServerBrowserView';
import { browserLabelForUrl } from './unifiedBrowserTabs';
import { useOwnServerBrowser, useServerBrowser } from './useServerBrowserChat';

/** The size agents' pages start with; the box and the pop-up scale the picture instead of the page. */
const PAGE = { width: 1280, height: 800 };
const BOX_FRAME_MS = 200;

/** Pages the user hid, by view and address. */
const hidden = new Set<string>();

interface PagePreviewProps {
    chat: ServerBrowserChat;
    /** Moves the page to a tab of the panel; absent where there is no panel. */
    openPage?(page: BrowserStreamTab): void;
    /** Reserves conversation tail room only while the small preview is visible. */
    onVisibilityChange?(shown: boolean): void;
}

/** The newest page a chat opened in its server's browser: a small live picture over the chat, large on a click. */
export function PagePreview(props: PagePreviewProps) {
    const connection = useServerBrowser(props.chat);
    return connection && <Newest {...props} connection={connection} />;
}

function Newest({ connection, ...props }: PagePreviewProps & { connection: ServerBrowserConnection }) {
    const { tabs, app } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
    const phone = app?.status === 'running' && app.simulator !== undefined;
    const appView = appViewId(props.chat.processId);
    // Panel tabs have the others, and a phone has its own place over the chat.
    const page = tabs?.filter(tab => !tab.signedIn && !boundServerBrowserChat(tab.id)
        && (tab.id !== appView || app?.status === 'running' && !phone)).at(-1);
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    return page ? <Preview {...props} page={page} phone={phone} onMoved={redraw} /> : null;
}

function Preview({ chat, openPage, onVisibilityChange, page, phone, onMoved }: PagePreviewProps & { page: BrowserStreamTab; phone: boolean; onMoved(): void }) {
    const connection = useOwnServerBrowser(chat);
    const [large, setLarge] = useState(false);
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    if (!connection) return null;
    if (large) {
        return <LargePage page={page} connection={connection} onClose={() => setLarge(false)}
            onOpenBeside={openPage && (() => { openPage(page); setLarge(false); onMoved(); })} />;
    }
    const key = JSON.stringify([page.id, page.url]);
    if (hidden.has(key)) return null;
    return <Box page={page} connection={connection} left={phone} onVisibilityChange={onVisibilityChange}
        onOpen={() => setLarge(true)} onHide={() => { hidden.add(key); redraw(); }} />;
}

const pageTitle = (page: BrowserStreamTab) => page.title || browserLabelForUrl(page.url);

function Box({ page, connection, left, onOpen, onHide, onVisibilityChange }: {
    page: BrowserStreamTab;
    connection: ServerBrowserConnection;
    left: boolean;
    onOpen(): void;
    onHide(): void;
    onVisibilityChange?(shown: boolean): void;
}) {
    useLayoutEffect(() => {
        onVisibilityChange?.(true);
        return () => onVisibilityChange?.(false);
    }, [onVisibilityChange]);
    return (
        <div
            role="group"
            aria-label={tr('repoDetail.pagePreview')}
            // Beside the button that jumps to the last message, or across from the phone.
            className={`absolute bottom-3 ${left ? 'left-3' : 'right-14'} z-10 flex w-[min(21rem,calc(100%-4.5rem))] flex-col overflow-hidden rounded-xl border border-line bg-white text-xs shadow-lg dark:border-line-dark dark:bg-panel-dark`}
            data-testid="page-preview"
        >
            <div className="flex items-center gap-1.5 border-b border-line py-1 pl-3 pr-1 dark:border-line-dark">
                <span className="truncate font-semibold text-ink dark:text-ink-dark">{pageTitle(page)}</span>
                <RemotePageBadge chat={connection.chat} />
                <button type="button" className="ml-auto h-6 w-6 flex-shrink-0 rounded text-base leading-none text-ink-soft hover:bg-black/5 dark:text-ink-dark-muted dark:hover:bg-white/10"
                    aria-label={tr('repoDetail.pagePreviewHide')} title={tr('repoDetail.pagePreviewHide')} onClick={onHide}>×</button>
            </div>
            <div className="relative flex aspect-[16/10]">
                <ServerBrowserView connection={connection} tab={page.id} shown page={PAGE} frameMs={BOX_FRAME_MS} readOnly />
                <button type="button" className="absolute inset-0 cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                    aria-label={tr('repoDetail.pagePreviewOpen')} onClick={onOpen} data-testid="page-preview-open" />
            </div>
        </div>
    );
}

function LargePage({ page, connection, onClose, onOpenBeside }: { page: BrowserStreamTab; connection: ServerBrowserConnection; onClose(): void; onOpenBeside?(): void }) {
    const { connected, control } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
    const [taken, setTaken] = useState(false);
    const inControl = taken && connected;
    // The server hands the pages back when the connection drops.
    useEffect(() => {
        if (!inControl) return;
        connection.send({ type: 'control', held: true });
        return () => connection.send({ type: 'control', held: false });
    }, [connection, inControl]);
    return (
        <Dialog open onClose={onClose} title={pageTitle(page)} borderless trapFocus className="max-w-[min(92vw,calc((90vh-6.5rem)*1.6))]" renderHeader={() => (
            <div className="flex items-center gap-2 border-b border-line px-3 py-2 dark:border-line-dark">
                <NativeViewNavButtons canGoBack={page.canGoBack} canGoForward={page.canGoForward} disabled={!inControl} testIdPrefix="page-preview"
                    onNav={action => { if (action !== 'stop') connection.send({ type: 'nav', tab: page.id, action }); }} />
                <RemotePageBadge chat={connection.chat} />
                <div className="min-w-0 flex-1 truncate rounded-md bg-black/5 px-2.5 py-1 text-xs text-ink dark:bg-white/10 dark:text-ink-dark" title={page.url}>
                    {page.url.replace(/^https?:\/\//, '')}
                </div>
                {onOpenBeside && <button type="button" className={`flex-shrink-0 text-xs ${nativeViewToolbarButton}`} onClick={onOpenBeside}>{tr('repoDetail.openBesideChat')}</button>}
                <button type="button" className="h-7 w-7 flex-shrink-0 rounded text-lg leading-none text-ink-soft hover:bg-black/5 dark:text-ink-dark-muted dark:hover:bg-white/10"
                    aria-label={tr('common.close')} title={tr('common.close')} onClick={onClose}>×</button>
            </div>
        )}>
            <div className="flex aspect-[16/10] w-full">
                <ServerBrowserView connection={connection} tab={page.id} shown page={PAGE} readOnly={!inControl} />
            </div>
            <div className="flex min-h-12 items-center gap-2 border-t border-line px-3 py-2 text-xs dark:border-line-dark">
                <span role="status">{!connected ? tr('repoDetail.reconnecting') : taken ? tr('repoDetail.youHavePage') : null}</span>
                {/* An older server would not hold the agent's commands. */}
                {control && <Button size="sm" className="ml-auto" disabled={!connected} data-dialog-initial-focus onClick={() => setTaken(!taken)}>
                    {taken ? tr('repoDetail.handPageBack') : tr('shared.takeOver')}
                </Button>}
            </div>
        </Dialog>
    );
}
