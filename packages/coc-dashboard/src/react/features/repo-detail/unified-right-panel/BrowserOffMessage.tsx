import { useEffect, useRef, useState } from 'react';
import { useCloneBaseUrl } from '../../../repos/cloneRouting';
import { getBrowserSearchEngine } from '../../../utils/config';
import { getRemoteServers, getServerEndpoint } from '../../../utils/serverRegistry';
import { BrowserAddressBar } from './BrowserAddressBar';
import { nativeViewToolbar, nativeViewToolbarButton } from './NativeViewTab';
import { resolveTypedBrowserAddress } from './unifiedBrowserTabs';
import { isCocAddressText } from './unifiedPanelAddresses';
import { tr } from '../../../../i18n';

const withoutSlash = (url: string) => url.replace(/\/+$/, '');

/** The registered name of the server at `baseUrl`; undefined until the list answers. */
function useServerName(baseUrl: string | undefined): string | undefined {
    const [name, setName] = useState<string>();
    useEffect(() => {
        if (!baseUrl) return;
        let disposed = false;
        const found = (label?: string) => { if (!disposed) setName(label || tr('repoDetail.anotherComputer')); };
        getRemoteServers().then(servers => found(servers.find(server => withoutSlash(getServerEndpoint(server) ?? '') === withoutSlash(baseUrl))?.label), () => found());
        return () => { disposed = true; };
    }, [baseUrl]);
    return name;
}

/**
 * Stands in for a page on another computer's localhost while that server's browser is off. Loading the
 * address here would show whatever this computer serves at it.
 */
export function BrowserOffMessage({ owner, viewId, url, active, visible, onOpen, onOpenHere }: {
    /** Routes to the server that owns the tab. */
    owner: string;
    viewId: string;
    url: string;
    active: boolean;
    visible: boolean;
    /** The user typed another address. */
    onOpen(address: string): void;
    onOpenHere(): void;
}) {
    const baseUrl = useCloneBaseUrl(owner);
    const server = useServerName(baseUrl);
    const input = useRef<HTMLInputElement>(null);
    const [error, setError] = useState<string | null>(null);
    const openTyped = (typed: string) => {
        if (isCocAddressText(typed)) { onOpen(typed); return; }
        const result = resolveTypedBrowserAddress(typed, getBrowserSearchEngine());
        if (!result.ok) { setError(result.reason); return; }
        onOpen(result.url);
        return result.url;
    };
    if (!server) return <div className="min-h-0 flex-1" data-testid="server-browser-pending" />;
    return (
        <div className="flex min-h-0 flex-1 flex-col bg-white text-[#1f1f1f] dark:bg-page-dark dark:text-ink-dark" data-testid="server-browser-off">
            <div className={`flex min-w-0 ${nativeViewToolbar}`}>
                <BrowserAddressBar inputRef={input} url={url} enabled={active && visible} ownerKey={viewId}
                    invalid={error !== null} onEdit={() => setError(null)} onOpen={openTyped} />
            </div>
            {error && <div role="alert" className="px-3 py-1.5 text-[11px] text-[#a1260d] dark:text-danger-dark">{error}</div>}
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-ink-soft dark:text-ink-dark-muted">
                <p role="status">{tr('repoDetail.thisPageRunsOnServer', { server })}</p>
                {baseUrl && (
                    <a className={nativeViewToolbarButton} href={`${withoutSlash(baseUrl)}/#admin/browser`} target="_blank" rel="noreferrer">
                        {tr('repoDetail.openServerBrowserSettings', { server })}
                    </a>
                )}
                <button className={nativeViewToolbarButton} type="button" onClick={onOpenHere}>{tr('repoDetail.openOnThisComputer')}</button>
            </div>
        </div>
    );
}
