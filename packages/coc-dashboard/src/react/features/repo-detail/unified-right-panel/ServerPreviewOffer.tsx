import { useEffect, useState } from 'react';
import { useCloneBaseUrl } from '../../../repos/cloneRouting';
import { getRemoteServers, getServerEndpoint } from '../../../utils/serverRegistry';
import { nativeViewToolbarButton } from './NativeViewTab';
import type { ServerBrowserChat } from './serverBrowser';
import { useServerBrowserEnabled } from './useServerBrowserChat';
import { tr } from '../../../../i18n';

const withoutSlash = (url: string) => url.replace(/\/+$/, '');

/** The registered name of the server a chat runs on, when that is not the dashboard's own; undefined until the list answers. */
export function useChatServerName(chat: ServerBrowserChat): string | undefined {
    const baseUrl = useCloneBaseUrl(chat.routingRef);
    const [name, setName] = useState<string>();
    useEffect(() => {
        if (!baseUrl) return;
        let disposed = false;
        const found = (label?: string) => { if (!disposed) setName(label || tr('repoDetail.anotherComputer')); };
        getRemoteServers().then(servers => found(servers.find(server => withoutSlash(getServerEndpoint(server) ?? '') === withoutSlash(baseUrl))?.label), () => found());
        return () => { disposed = true; };
    }, [baseUrl]);
    return baseUrl && name;
}

/** Marks a page that a chat's server shows, by that computer's name; nothing for the dashboard's own server. */
export function RemotePageBadge({ chat }: { chat: ServerBrowserChat }) {
    const server = useChatServerName(chat);
    if (!server) return null;
    return (
        <span className="flex min-w-0 max-w-[11rem] flex-shrink-0 items-center gap-1 rounded-md border border-[#c7ddfb] bg-[#edf5ff] px-1.5 py-0.5 text-[11px] font-semibold text-[#235d9e] dark:border-[#2f4a6d] dark:bg-[#1d2b3d] dark:text-[#8fc0f5]"
            title={tr('repoDetail.remotePageHint', { server })} data-testid="remote-page-badge">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true">
                <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8m-4-4v4M7 10h10m-3-3 3 3-3 3" />
            </svg>
            <span className="truncate">{tr('repoDetail.remotePage', { server })}</span>
        </span>
    );
}

/** Below a localhost page that did not load here: the chat's own computer may have it. */
export function ServerPreviewOffer({ chat, onOpen }: { chat: ServerBrowserChat; onOpen(): void }) {
    const baseUrl = useCloneBaseUrl(chat.routingRef);
    const named = useChatServerName(chat);
    const enabled = useServerBrowserEnabled(chat.routingRef);
    const server = baseUrl ? named : window.location.hostname;
    if (!server || enabled === undefined) return null;
    return (
        <div className="flex flex-col items-center gap-2" data-testid="server-preview-offer">
            <p role="status">{tr(enabled ? 'repoDetail.threadRunsOnServer' : 'repoDetail.threadRunsOnServerWithoutPreview', { server })}</p>
            {enabled
                ? <button className={nativeViewToolbarButton} type="button" onClick={onOpen}>{tr('repoDetail.openPreviewFromServer', { server })}</button>
                : <a className={nativeViewToolbarButton} href={`${withoutSlash(baseUrl ?? '')}/#admin/browser`} target="_blank" rel="noreferrer">{tr('repoDetail.openServerBrowserSettings', { server })}</a>}
        </div>
    );
}
