import type { BrowserStreamApp, BrowserStreamDevice } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useState } from 'react';
import { tr } from '../../../../i18n';
import { chatMessages } from '../../../api/chatMessages';
import { getSpaCocClientErrorMessage } from '../../../api/cocClient';
import { useCocClient } from '../../../repos/cloneRouting';
import { Button } from '../../../ui/Button';
import { nativeViewToolbar, nativeViewToolbarButton } from './NativeViewTab';
import type { ServerBrowserConnection } from './serverBrowser';
import { SimulatorIcon } from './SimulatorButton';
import { SimulatorPicker } from './SimulatorPicker';
import { SimulatorFrame } from './SimulatorScreen';

/** Points of a usual screen of each kind. */
const SIZES: Record<BrowserStreamDevice['family'], { width: number; height: number }> = {
    phone: { width: 402, height: 874 }, duo: { width: 402, height: 874 }, tablet: { width: 1032, height: 1376 },
    tv: { width: 1920, height: 1080 }, vision: { width: 1920, height: 1080 },
};
/** How long the button says that it asked. */
const ASKED_MS = 3000;

/** Asks the chat's agent to build the app and run it in this simulator. */
export function SimulatorAskToRun({ connection, device, onError }: { connection: ServerBrowserConnection; device: BrowserStreamDevice; onError(message: string | null): void }) {
    const { chat } = connection;
    const client = useCocClient(chat.routingRef);
    const [state, setState] = useState<'asking' | 'asked'>();
    useEffect(() => {
        if (state !== 'asked') return;
        const timer = setTimeout(() => setState(undefined), ASKED_MS);
        return () => clearTimeout(timer);
    }, [state]);
    const ask = async () => {
        setState('asking');
        onError(null);
        try {
            const content = tr('repoDetail.simulatorRunRequest', { name: device.name, os: device.os, id: device.udid });
            await chatMessages(client).sendMessage(chat.processId, { content, deliveryMode: 'enqueue' }, { workspace: chat.workspaceId });
            setState('asked');
        } catch (error) {
            setState(undefined);
            onError(getSpaCocClientErrorMessage(error, tr('repoDetail.simulatorCouldNotAsk')));
        }
    };
    return (
        <button type="button" className={`${nativeViewToolbarButton} bg-black/5 font-medium dark:bg-white/10`} disabled={state !== undefined} onClick={() => void ask()}>
            {tr(state === 'asked' ? 'repoDetail.simulatorAsked' : 'repoDetail.simulatorAskToRun')}
        </button>
    );
}

/** Before the chat shows a simulator: which one, drawn, and the ways to start it. */
export function SimulatorStart({ connection, viewId, app, onError }: {
    connection: ServerBrowserConnection;
    viewId: string;
    app: BrowserStreamApp | null;
    onError(message: string | null): void;
}) {
    const [devices, setDevices] = useState<BrowserStreamDevice[]>();
    const [picked, setPicked] = useState<string>();
    const starting = app?.status === 'starting';
    useEffect(() => {
        const stop = connection.onMessage(message => { if (message.type === 'simulators') setDevices(message.devices); });
        connection.send({ type: 'simulator', tab: viewId, action: 'list' });
        return stop;
    }, [connection, viewId]);

    const last = app?.simulator;
    const device = starting && last ? last
        : devices?.find(({ udid }) => udid === (picked ?? last?.udid)) ?? devices?.find(({ running }) => running) ?? devices?.find(({ family }) => family === 'phone') ?? devices?.[0];
    const { width, height } = SIZES[device?.family ?? 'phone'];
    const attach = () => {
        if (!device) return;
        onError(null);
        connection.send({ type: 'simulator', tab: viewId, action: 'attach', device: device.udid });
    };
    return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="simulator-start">
            <div className={`flex min-w-0 flex-wrap ${nativeViewToolbar}`}>
                {!starting && <SimulatorPicker connection={connection} viewId={viewId} picked={device} onPick={setPicked} onAct={() => onError(null)} />}
                <span className="flex-1" />
                {device && !starting && <SimulatorAskToRun connection={connection} device={device} onError={onError} />}
            </div>
            {device && (
                <div className="flex min-h-[20rem] flex-1 items-center justify-center overflow-hidden bg-[#f0f0f2] [container-type:size] dark:bg-[#181818]">
                    <SimulatorFrame family={device.family} width={width} height={height} style={{ height: `min(100cqh - 2rem, 40rem, (100cqw - 2rem) * ${height / width})` }}>
                        <div className="flex h-full flex-col items-center justify-center gap-2 bg-white px-4 text-center text-ink dark:bg-page-dark dark:text-ink-dark">
                            <span className="mb-1 flex h-12 w-12 items-center justify-center rounded-xl bg-[#1f1f1f] text-white dark:bg-white dark:text-[#1f1f1f]"><SimulatorIcon size={26} /></span>
                            <h2 className="m-0 text-base font-semibold">{device.name}</h2>
                            <p className="m-0 max-w-[17rem] text-xs text-ink-soft dark:text-ink-dark-muted">{tr('repoDetail.simulatorAgentSees')}</p>
                            <Button className="mt-3" disabled={starting} onClick={attach}>{tr(starting ? 'repoDetail.app_starting' : 'repoDetail.simulatorAttach')}</Button>
                        </div>
                    </SimulatorFrame>
                </div>
            )}
        </div>
    );
}
