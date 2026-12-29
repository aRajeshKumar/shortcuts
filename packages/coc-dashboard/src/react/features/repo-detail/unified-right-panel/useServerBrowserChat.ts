import { useEffect, useMemo, useState } from 'react';
import { isBrowserAppPreviewEnabled, isBrowserOutsideSitesEnabled, isBrowserShareSignInEnabled, isServerBrowserEnabled } from '../../../utils/config';
import { acquireServerBrowser, appViewId, bindServerBrowserPage, boundServerBrowserChat, showServerBrowserChat, type ServerBrowserChat, type ServerBrowserConnection } from './serverBrowser';
import { useServerSettings, type ServerSettings } from './useServerSettings';
import { browserLabelForUrl, browserOpenInput } from './unifiedBrowserTabs';
import { useCanvasTabGuestHost, useUnifiedPanelHost } from './unifiedPanelHost';
import { openUnifiedPanelTab } from './unifiedPanelOpen';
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

/**
 * A chat on screen: local pages opened in the panel beside it go to its server's browser, and pages
 * the agent (or another page) opens there show up as panel tabs. Returns the chat if its server runs
 * its app, and what opens the app's tab.
 */
export function useServerBrowserChat(workspaceId: string | undefined, routingRef: string | undefined, processId: string | null): { chat: ServerBrowserChat; openApp(): void } | null {
    const panel = useUnifiedPanelHost();
    const guest = useCanvasTabGuestHost();
    const host = panel ?? guest;
    const scope = host?.workspaceId;
    const panelChatId = host?.chatId ?? null;
    const settings = useServerSettings(scope ? routingRef : undefined, BROWSER_SETTINGS);
    const enabled = settings?.enabled;
    const signIns = settings?.signIns === true;
    const apps = settings?.apps === true;
    const outside = settings?.outside === true;
    const chat = useMemo<ServerBrowserChat | null>(() => (
        workspaceId && routingRef && processId ? { workspaceId, routingRef, processId } : null
    ), [workspaceId, routingRef, processId]);

    useEffect(() => {
        if (!scope || !chat) return;
        return showServerBrowserChat({ scope, chat, state: enabled ? 'on' : enabled === false ? 'off' : 'unknown', signIns, apps, outside });
    }, [scope, chat, enabled, signIns, apps, outside]);

    useEffect(() => {
        if (!scope || !chat || !enabled) return;
        const { connection, release } = acquireServerBrowser(chat);
        let known: Set<string> | undefined;
        const sync = () => {
            const { tabs, app } = connection.getSnapshot();
            if (!tabs) return;
            for (const tab of tabs) {
                if (known?.has(tab.id) || boundServerBrowserChat(tab.id)) continue;
                bindServerBrowserPage(tab.id, chat);
                const isApp = tab.id === appViewId(chat.processId);
                openUnifiedPanelTab(scope, {
                    ...browserOpenInput({ ownerWorkspaceId: chat.workspaceId, ownerRoutingRef: chat.routingRef, chatId: panelChatId }, tab.url),
                    resourceId: tab.id,
                    label: isApp ? tr('repoDetail.app') : tab.title || browserLabelForUrl(tab.url),
                // Pages that were already open when the chat came on screen wait in the strip, and so does a phone, which shows over the chat.
                }, known && !(isApp && app?.simulator) ? undefined : { reveal: false, activate: false });
            }
            known = new Set(tabs.map(tab => tab.id));
        };
        sync();
        const unsubscribe = connection.subscribe(sync);
        return () => { unsubscribe(); release(); };
    }, [scope, chat, enabled, panelChatId]);

    return useMemo(() => scope && chat && enabled && apps ? {
        chat,
        openApp: () => {
            const viewId = appViewId(chat.processId);
            bindServerBrowserPage(viewId, chat);
            openUnifiedPanelTab(scope, {
                ...browserOpenInput({ ownerWorkspaceId: chat.workspaceId, ownerRoutingRef: chat.routingRef, chatId: panelChatId }),
                resourceId: viewId,
                label: tr('repoDetail.app'),
            });
        },
    } : null, [scope, chat, enabled, apps, panelChatId]);
}
