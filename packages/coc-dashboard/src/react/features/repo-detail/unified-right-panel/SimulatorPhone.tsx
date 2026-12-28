import type { BrowserStreamApp } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { tr } from '../../../../i18n';
import { ServerBrowserConnection, appViewId, type ServerBrowserChat } from './serverBrowser';
import { SimulatorScreen, useSimulatorScreen } from './SimulatorScreen';
import { useServerBrowser } from './useServerBrowserChat';

/** The page's size here, whatever the phone's: the page gives most of it to the phone. */
const PAGE = { width: 402, height: 874 };
const BUTTON = 'flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-sm text-white hover:bg-black/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** Views of apps whose phone the user hid. */
const hidden = new Set<string>();

/** The iPhone Simulator a chat's app runs in, over the chat until the App tab shows it. */
export function SimulatorPhone({ chat, openApp }: { chat: ServerBrowserChat; openApp(): void }) {
    const connection = useServerBrowser(chat);
    return connection && <WhileRunning connection={connection} openApp={openApp} />;
}

function WhileRunning({ connection, openApp }: { connection: ServerBrowserConnection; openApp(): void }) {
    const { apps, app, watched } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    const view = appViewId(connection.chat.processId);
    const running = apps && app?.status === 'running' && app.simulator;
    const inPanel = watched === view;
    // Stays hidden while another chat is on screen, but not past this run or a look at the tab.
    if (inPanel || app && !running) hidden.delete(view);
    if (!running || inPanel || hidden.has(view)) return null;
    return <Phone chat={connection.chat} family={running.family} openApp={openApp} onHide={() => { hidden.add(view); redraw(); }} />;
}

function Phone({ chat, family, openApp, onHide }: { chat: ServerBrowserChat; family: NonNullable<BrowserStreamApp['simulator']>['family']; openApp(): void; onHide(): void }) {
    // Its own, because a connection streams one page and the panel may show another.
    const [connection, setConnection] = useState<ServerBrowserConnection>();
    const view = appViewId(chat.processId);
    const screen = useSimulatorScreen(connection, view, PAGE);
    useEffect(() => {
        const own = new ServerBrowserConnection(chat);
        setConnection(own);
        return () => own.dispose();
    }, [chat]);
    if (!connection) return null;

    return (
        <div
            role="group"
            aria-label={tr('repoDetail.simulator')}
            // Beside the button that jumps to the last message.
            className={`group absolute bottom-3 right-14 z-10 flex items-start gap-1 ${screen ? '' : 'invisible'}`}
            style={{ height: 'min(28rem, calc(100% - 1.5rem))' }}
            data-testid="simulator-phone"
        >
            <div className="flex flex-col gap-1 pt-4 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                <button type="button" className={BUTTON} aria-label={tr('repoDetail.simulatorOpen')} title={tr('repoDetail.simulatorOpen')} onClick={openApp}>⤢</button>
                <button type="button" className={BUTTON} aria-label={tr('repoDetail.simulatorHide')} title={tr('repoDetail.simulatorHide')} onClick={onHide}>×</button>
            </div>
            <SimulatorScreen connection={connection} tab={view} shown page={PAGE} screen={screen} family={family} style={{ height: '100%' }} />
        </div>
    );
}
