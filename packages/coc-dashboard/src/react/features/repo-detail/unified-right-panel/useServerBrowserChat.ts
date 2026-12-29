import type { BrowserStreamTab } from '@plusplusoneplusplus/coc-shared/coc';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isBrowserAppPreviewEnabled, isBrowserOutsideSitesEnabled, isBrowserShareSignInEnabled, isServerBrowserEnabled } from '../../../utils/config';
import { acquireServerBrowser, appViewId, bindServerBrowserPage, boundServerBrowserChat, showServerBrowserChat, ServerBrowserConnection, type ServerBrowserChat } from './serverBrowser';
import { useServerSettings, type ServerSettings } from './useServerSettings';
import { BLANK_BROWSER_LABEL, browserLabelForUrl, browserOpenInput } from './unifiedBrowserTabs';
import { useCanvasTabGuestHost, useUnifiedPanelHost } from './unifiedPanelHost';
import { openUnifiedPanelTab, type OpenUnifiedPanelTabOptions } from './unifiedPanelOpen';
import { tr } from '../../../../i18n';

/** Whether a server runs its chats' browser itself, accepts shared sign-ins, runs their apps and opens outside websites. */
interface ServerBrowserSettings { enabled: boolean; signIns: boolean; apps: boolean; outside: boolean }

const BROWSER_SETTINGS: ServerSettings<ServerBrowserSettings> = {
    own: () => ({ enabled: isServerBrowserEnabled(), signIns: isBrowserShareSignInEnabled(), apps: isBrowserAppPreviewEnabled(), outside: isBrowserOutsideSitesEnabled() }),
    of: features => ({
        enabled: features?.browserControlEnabled === true && features.serverBrowserEnabled === true,
        signIns: features?.browserShareSignInEnabled === true,
        apps: features?.browserAppPreviewEnabled === true,
        outside: features?.browserOutsideSitesEnabled === true,
    }),
};

/** Whether the server that owns `ref` runs the browser itself; undefined until it answers. */
export function useServerBrowserEnabled(ref: string | undefined): boolean | undefined {
    return useServerSettings(ref, BROWSER_SETTINGS)?.enabled;
}

/** The chat's connection while the caller is on screen. */
export function useServerBrowser(chat: ServerBrowserChat): ServerBrowserConnection | null {
    const [connection, setConnection] = useState<ServerBrowserConnection | null>(null);
    useEffect(() => {
        const held = acquireServerBrowser(chat);
        setConnection(held.connection);
        return held.release;
    }, [chat]);
    return connection;
}

/** A connection of the caller alone, because one streams a single page and the panel may show another. */
export function useOwnServerBrowser(chat: ServerBrowserChat): ServerBrowserConnection | undefined {
    const [connection, setConnection] = useState<ServerBrowserConnection>();
    useEffect(() => {
        const own = new ServerBrowserConnection(chat);
        setConnection(own);
        return () => own.dispose();
    }, [chat]);
    return connection;
}

/**
 * A chat on screen whose server runs the browser itself; null while it does not. `openPage` and `openApp` show one of
 * its pages, or its app, in the panel beside it. Sites the user signed in to go there on their own.
 */
export function useServerBrowserChat(workspaceId: string | undefined, routingRef: string | undefined, processId: string | null): { chat: ServerBrowserChat; openPage?(page: BrowserStreamTab): void; openApp?(): void } | null {
    const panel = useUnifiedPanelHost();
    const guest = useCanvasTabGuestHost();
    const host = panel ?? guest;
    const scope = host?.workspaceId;
    const inPanel = !panel && guest !== null;
    const panelChatId = host?.chatId ?? null;
    const settings = useServerSettings(routingRef, BROWSER_SETTINGS);
    const enabled = settings?.enabled;
    const signIns = settings?.signIns === true;
    const apps = settings?.apps === true;
    const outside = settings?.outside === true;
    const chat = useMemo<ServerBrowserChat | null>(() => (
        workspaceId && routingRef && processId ? { workspaceId, routingRef, processId } : null
    ), [workspaceId, routingRef, processId]);

    useEffect(() => {
        if (!scope || !chat) return;
        return showServerBrowserChat({ scope, inPanel, chat, state: enabled ? 'on' : enabled === false ? 'off' : 'unknown', signIns, apps, outside });
    }, [scope, inPanel, chat, enabled, signIns, apps, outside]);

    const openTab = useCallback((viewId: string, page?: BrowserStreamTab, options?: OpenUnifiedPanelTabOptions) => {
        if (!scope || !chat) return;
        bindServerBrowserPage(viewId, chat);
        openUnifiedPanelTab(scope, {
            ...browserOpenInput({ ownerWorkspaceId: chat.workspaceId, ownerRoutingRef: chat.routingRef, chatId: panelChatId }, page?.url),
            resourceId: viewId,
            label: viewId === appViewId(chat.processId) ? tr('repoDetail.app') : page ? page.title || browserLabelForUrl(page.url) : BLANK_BROWSER_LABEL,
        }, options);
    }, [scope, chat, panelChatId]);

    useEffect(() => {
        if (!scope || !chat || !enabled) return;
        const { connection, release } = acquireServerBrowser(chat);
        let known: Set<string> | undefined;
        const sync = () => {
            const { tabs, app } = connection.getSnapshot();
            if (!tabs) return;
            const first = !known;
            const listed = tabs.filter(tab => tab.signedIn || tab.id === appViewId(chat.processId) && app?.simulator);
            for (const tab of listed) {
                if (known?.has(tab.id) || boundServerBrowserChat(tab.id)) continue;
                // Pages that were already open when the chat came on screen wait in the strip, and so does a phone, which shows over the chat.
                openTab(tab.id, tab, !first && tab.signedIn ? undefined : { reveal: false, activate: false });
            }
            known = new Set(listed.map(tab => tab.id));
        };
        sync();
        const unsubscribe = connection.subscribe(sync);
        return () => { unsubscribe(); release(); };
    }, [scope, chat, enabled, openTab]);

    return useMemo(() => chat && enabled ? {
        chat,
        ...(scope ? { openPage: page => openTab(page.id, page) } : {}),
        ...(scope && apps ? { openApp: () => openTab(appViewId(chat.processId)) } : {}),
    } : null, [scope, chat, enabled, apps, openTab]);
}
