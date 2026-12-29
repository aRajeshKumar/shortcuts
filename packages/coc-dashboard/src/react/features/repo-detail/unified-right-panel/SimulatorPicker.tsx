import type { BrowserStreamApp, BrowserStreamDevice, BrowserStreamSimulatorAction, SimulatorSystem } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useState } from 'react';
import { tr } from '../../../../i18n';
import type { ContextMenuItem } from '../../../tasks/comments/ContextMenu';
import { Button } from '../../../ui/Button';
import { Dialog } from '../../../ui/Dialog';
import type { ServerBrowserConnection } from './serverBrowser';
import { SimulatorMenu, choice, separator } from './SimulatorMenu';

export const simulatorField = 'w-full rounded border border-line bg-white px-2 py-1.5 text-sm focus-visible:border-accent focus-visible:outline-none dark:border-line-dark dark:bg-page-dark';

interface SimulatorPickerProps {
    connection: ServerBrowserConnection;
    viewId: string;
    /** The simulator the chat shows. */
    simulator?: BrowserStreamApp['simulator'];
    /** The one to attach, while the chat shows none. */
    picked?: BrowserStreamDevice;
    /** Without it, picking attaches. */
    onPick?(udid: string): void;
    onAct(): void;
}

/** The menu of the Mac's simulators, or what that Mac still needs to have some. */
export function SimulatorPicker({ connection, viewId, simulator, picked, onPick, onAct }: SimulatorPickerProps) {
    const [devices, setDevices] = useState<BrowserStreamDevice[]>();
    const [setup, setSetup] = useState<{ xcode: boolean; ios: boolean }>();
    const [systems, setSystems] = useState<SimulatorSystem[]>();
    const [adding, setAdding] = useState(false);
    const act = (action: BrowserStreamSimulatorAction) => {
        onAct();
        connection.send({ type: 'simulator', tab: viewId, ...action });
    };
    useEffect(() => connection.onMessage(message => {
        if (message.type === 'simulators') { setDevices(message.devices); setSetup(message.setup); }
        else if (message.type === 'simulatorKinds') setSystems(message.systems);
    }), [connection]);

    const chosen = simulator ?? picked;
    const items: ContextMenuItem[] = [
        ...(devices ?? []).map(device => choice(
            tr(device.running ? 'repoDetail.simulatorListedRunning' : 'repoDetail.simulatorListed', { name: device.name, os: device.os }),
            device.udid === chosen?.udid,
            () => {
                if (onPick) onPick(device.udid);
                else if (device.udid !== chosen?.udid) act({ action: 'attach', device: device.udid });
            },
        )),
        ...(devices ? [] : [{ label: tr('common.loading'), disabled: true, onClick: () => {} }]),
        ...(devices?.length ? [separator] : []),
        { label: tr('repoDetail.simulatorAdd'), onClick: () => { act({ action: 'kinds' }); setAdding(true); } },
        ...(simulator ? [
            { label: tr('repoDetail.simulatorDetach'), onClick: () => act({ action: 'detach' }) },
            { label: tr('repoDetail.simulatorShutDown', { name: simulator.name }), onClick: () => act({ action: 'shutDown' }) },
        ] : []),
    ];
    return (
        <div className="flex min-w-0 flex-col items-start gap-2">
            <SimulatorMenu
                label={`${chosen ? `${chosen.name}  ${chosen.os}` : tr('repoDetail.simulatorDevice')} ▾`}
                items={items}
                onOpen={() => act({ action: 'list' })}
                className={`max-w-full truncate rounded-full px-3 py-1 text-xs hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:hover:bg-[#37373d] font-medium`}
            />
            {setup && (
                <ul className="m-0 list-none space-y-1 p-0 text-[11px]" data-testid="simulator-setup">
                    <li>{setup.xcode ? '✓' : '○'} {tr('repoDetail.simulatorNeedsXcode')}</li>
                    <li>{setup.ios ? '✓' : '○'} {tr('repoDetail.simulatorNeedsIos')}</li>
                    <li>○ {tr('repoDetail.simulatorNeedsOne')}</li>
                </ul>
            )}
            {adding && <AddSimulator systems={systems} onClose={() => setAdding(false)} onAdd={made => { act({ action: 'add', ...made }); setAdding(false); }} />}
        </div>
    );
}

function AddSimulator({ systems, onClose, onAdd }: { systems?: SimulatorSystem[]; onClose(): void; onAdd(made: { name: string; kind: string; os: string }): void }) {
    const [name, setName] = useState('');
    const [osId, setOs] = useState('');
    const [kindId, setKind] = useState('');
    const os = systems?.find(system => system.id === osId) ?? systems?.[0];
    const kind = os?.kinds.find(candidate => candidate.id === kindId) ?? os?.kinds[0];
    const add = () => { if (os && kind) onAdd({ name: name.trim() || kind.name, kind: kind.id, os: os.id }); };
    return (
        <Dialog
            open
            onClose={onClose}
            title={tr('repoDetail.simulatorAddTitle')}
            footer={<>
                <Button variant="secondary" onClick={onClose}>{tr('common.cancel')}</Button>
                <Button onClick={add} disabled={!kind}>{tr('repoDetail.simulatorAddConfirm')}</Button>
            </>}
        >
            <div className="flex flex-col gap-3 text-sm">
                <label className="flex flex-col gap-1">{tr('repoDetail.simulatorSystem')}
                    <select className={simulatorField} value={os?.id ?? ''} onChange={event => setOs(event.target.value)}>
                        {systems?.map(system => <option key={system.id} value={system.id}>{system.name}</option>)}
                    </select>
                </label>
                <label className="flex flex-col gap-1">{tr('repoDetail.simulatorKind')}
                    <select className={simulatorField} value={kind?.id ?? ''} onChange={event => setKind(event.target.value)}>
                        {os?.kinds.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                </label>
                <label className="flex flex-col gap-1">{tr('repoDetail.simulatorName')}
                    <input className={simulatorField} value={name} placeholder={kind?.name} onChange={event => setName(event.target.value)} />
                </label>
            </div>
        </Dialog>
    );
}
