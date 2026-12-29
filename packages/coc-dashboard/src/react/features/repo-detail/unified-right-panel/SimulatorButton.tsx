import { useSyncExternalStore } from 'react';
import { tr } from '../../../../i18n';
import type { ServerBrowserChat, ServerBrowserConnection } from './serverBrowser';
import { useServerBrowser } from './useServerBrowserChat';

export function SimulatorIcon({ size = 16 }: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5.5 1.5h5a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 4 13V3a1.5 1.5 0 0 1 1.5-1.5M7 3.7h2" />
        </svg>
    );
}

export interface SimulatorButtonProps {
    chat: ServerBrowserChat;
    /** Shows the chat's App tab. */
    openApp(): void;
}

/** Opens the simulator from a chat's header, where the chat's server has simulators. */
export function SimulatorButton({ chat, openApp, className, menuItem = false }: SimulatorButtonProps & { className: string; menuItem?: boolean }) {
    const connection = useServerBrowser(chat);
    return connection && <WhereThereAre connection={connection} openApp={openApp} className={className} menuItem={menuItem} />;
}

function WhereThereAre({ connection, openApp, className, menuItem }: { connection: ServerBrowserConnection; openApp(): void; className: string; menuItem: boolean }) {
    const { apps, simulators } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
    if (!apps || !simulators) return null;
    return <button type="button" role={menuItem ? 'menuitem' : undefined} className={className} aria-label={tr('repoDetail.simulator')} title={tr('repoDetail.simulator')} data-testid="chat-simulator-btn" onClick={openApp}><SimulatorIcon />{menuItem && <span>{tr('repoDetail.simulator')}</span>}</button>;
}
