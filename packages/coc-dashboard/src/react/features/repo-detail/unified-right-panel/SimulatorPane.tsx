import { rawFilePath, type BrowserStreamApp, type BrowserStreamInput, type BrowserStreamModifiers, type BrowserStreamServerMessage, type BrowserStreamSimulatorAction, type SimulatorButton, type SimulatorElement } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { tr } from '../../../../i18n';
import { workspaceFileApiBase } from '../../../shared/file-viewer/workspacePreview';
import type { ContextMenuItem } from '../../../tasks/comments/ContextMenu';
import { Button } from '../../../ui/Button';
import { Dialog } from '../../../ui/Dialog';
import { isMacPlatform } from '../../../utils/composerKeyboardShortcuts';
import { copyToClipboard } from '../../../utils/format';
import { nativeViewIconButton, nativeViewToolbar, nativeViewToolbarButton } from './NativeViewTab';
import type { ServerBrowserConnection } from './serverBrowser';
import { SimulatorMenu, choice, separator } from './SimulatorMenu';
import { SimulatorDrawing, SimulatorNoteForm, addSimulatorNote, newSimulatorNotes, type SimulatorShot } from './SimulatorNote';
import { SimulatorPicker, simulatorField } from './SimulatorPicker';
import { SimulatorAskToRun } from './SimulatorStart';
import { SimulatorScreen, useSimulatorScreen } from './SimulatorScreen';

/** Sides of the square page that shows the simulator, so that turning it or moving the panel's edge changes little. */
const PAGES = [700, 1000, 1400, 2000];
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const FRAME_RATES = [30, 15, 5];
/** Shares of the display's own resolution. */
const RESOLUTIONS = [1, 0.5, 0.25];
/** Room around the simulator. */
const MARGIN = 32;
/** The screen changes while the user looks for the part to pick. */
const ELEMENTS_MS = 2000;
/** What the simulator needs to put a copied text on its clipboard. */
const COPY_MS = 400;
const APPLE_PARK = { latitude: 37.3349, longitude: -122.009 };
const TEXT_SIZES = [
    ['extra-small', 'XS'], ['small', 'S'], ['medium', 'M'], ['large', 'L'], ['extra-large', 'XL'], ['extra-extra-large', 'XXL'], ['extra-extra-extra-large', 'XXXL'],
    ['accessibility-medium', 'AX1'], ['accessibility-large', 'AX2'], ['accessibility-extra-large', 'AX3'], ['accessibility-extra-extra-large', 'AX4'], ['accessibility-extra-extra-extra-large', 'AX5'],
] as const;
const REMOTE = [['←', 'ArrowLeft', 37, 'simulatorLeft'], ['↑', 'ArrowUp', 38, 'simulatorUp'], ['↓', 'ArrowDown', 40, 'simulatorDown'], ['→', 'ArrowRight', 39, 'simulatorRight'], ['⏎', 'Enter', 13, 'simulatorSelect'], ['⎋', 'Escape', 27, 'simulatorBack']] as const;
const POSES = [[0, 'simulatorClosed'], [90, 'simulatorHalfOpen'], [180, 'simulatorOpened']] as const;

const ICONS = {
    home: 'M2.5 7.5 8 3l5.5 4.5V13h-4V9.5h-3V13h-4z',
    rotate: 'M12.5 8a4.5 4.5 0 1 1-1.6-3.4M11 1.8v3H8',
    screenshot: 'M2 5h3l1-1.8h4L11 5h3v7.5H2zM8 10.7a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4',
    record: 'M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3',
    stop: 'M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10M6.5 6.5h3v3h-3z',
    pick: 'M6 13H3V3h10v3M7.5 7.5l6 2.2-2.6 1.2-1.2 2.6z',
    draw: 'M3 13l.7-2.8L10.8 3 13 5.2 5.8 12.3z',
};

type Simulator = NonNullable<BrowserStreamApp['simulator']>;
type Asking = 'url' | 'location' | 'erase';

function keyInputs(key: string, code: string, keyCode: number, modifiers: BrowserStreamModifiers = {}): BrowserStreamInput[] {
    return (['down', 'up'] as const).map(event => ({ kind: 'key', event, key, code, keyCode, ...modifiers }));
}

/** The smallest part of the screen at a place. */
function elementAt(elements: readonly SimulatorElement[], x: number, y: number): SimulatorElement | undefined {
    return elements.filter(element => x >= element.x && y >= element.y && x <= element.x + element.width && y <= element.y + element.height)
        .reduce<SimulatorElement | undefined>((least, element) => !least || element.width * element.height <= least.width * least.height ? element : least, undefined);
}

function save(url: string, name: string) {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
}

/** The simulator a chat shows: its screen, and what Apple's Simulator app offers around it. */
export function SimulatorPane({ connection, viewId, simulator, shown, onAct, onError }: {
    connection: ServerBrowserConnection;
    viewId: string;
    simulator: Simulator;
    shown: boolean;
    /** The user asks for something new. */
    onAct(): void;
    onError(message: string | null): void;
}) {
    const { chat } = connection;
    const { family } = simulator;
    const area = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawn = useRef<HTMLCanvasElement>(null);
    const [room, setRoom] = useState({ width: 0, height: 0 });
    const [zoom, setZoom] = useState(1);
    const [frameRate, setFrameRate] = useState<number>();
    const [resolution, setResolution] = useState(1);
    const [settings, setSettings] = useState<Extract<BrowserStreamServerMessage, { type: 'simulatorSettings' }>>();
    const [slow, setSlow] = useState(false);
    const [asking, setAsking] = useState<Asking>();
    const [elements, setElements] = useState<SimulatorElement[]>();
    const [picking, setPicking] = useState(false);
    const [under, setUnder] = useState<SimulatorElement>();
    const [shot, setShot] = useState<SimulatorShot>();
    const [strokes, setStrokes] = useState<{ x: number; y: number }[][]>([]);
    const [angle, setAngle] = useState(180);
    const notes = useMemo(() => newSimulatorNotes(viewId, chat), [viewId, chat]);

    useEffect(() => {
        const node = area.current!;
        const measure = () => setRoom({ width: node.clientWidth, height: node.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const side = PAGES.find(candidate => candidate >= Math.max(room.width, room.height) * zoom) ?? PAGES.at(-1)!;
    const page = { width: side, height: side };
    const screen = useSimulatorScreen(connection, viewId, page);
    const ratio = screen ? screen.width / screen.height : 1;
    const height = Math.max(120, Math.min(room.height - MARGIN, (room.width - MARGIN) / ratio)) * zoom;

    const act = (action: BrowserStreamSimulatorAction) => {
        onAct();
        connection.send({ type: 'simulator', tab: viewId, ...action });
    };
    const press = (value: SimulatorButton) => act({ action: 'press', value });
    const rotate = (value: 'left' | 'right') => act({ action: 'rotate', value });
    const type = (...inputs: BrowserStreamInput[]) => inputs.forEach(input => connection.send({ type: 'input', tab: viewId, input }));
    const shortcut = (letter: string, more: BrowserStreamModifiers = {}) => type(...keyInputs(letter, `Key${letter.toUpperCase()}`, letter.toUpperCase().charCodeAt(0), { primary: true, ...more }));
    const record = () => act({ action: simulator.recording ? 'stopRecording' : 'record' });

    useEffect(() => connection.onMessage(message => {
        if (message.type === 'simulatorFile') save(`${workspaceFileApiBase(chat.workspaceId, chat.routingRef)}${rawFilePath({ root: 'capture', id: message.id })}`, message.name);
        else if (message.type === 'simulatorText') void copyToClipboard(message.text);
        else if (message.type === 'simulatorSettings') setSettings(message);
        else if (message.type === 'simulatorElements') setElements(message.elements);
    }), [connection, chat]);

    useEffect(() => {
        if (!picking) return;
        const ask = () => connection.send({ type: 'simulator', tab: viewId, action: 'elements' });
        ask();
        const timer = setInterval(ask, ELEMENTS_MS);
        return () => { clearInterval(timer); setElements(undefined); setUnder(undefined); };
    }, [picking, connection, viewId]);

    /** The screen as it is shown now. */
    const look = (element?: SimulatorElement) => {
        const from = canvas.current;
        if (!from || !screen) return;
        const scale = from.width / screen.page.width;
        const picture = document.createElement('canvas');
        picture.width = Math.round(screen.width * scale);
        picture.height = Math.round(screen.height * scale);
        picture.getContext('2d')!.drawImage(from, screen.x * scale, screen.y * scale, picture.width, picture.height, 0, 0, picture.width, picture.height);
        setPicking(false);
        setStrokes([]);
        setShot({ picture, element });
    };
    const copy = (letter: 'c' | 'x') => {
        shortcut(letter);
        setTimeout(() => act({ action: 'copy' }), COPY_MS);
    };

    const onKey = (event: ReactKeyboardEvent) => {
        // Menus and dialogs lie elsewhere on the page; the comment has a field of its own.
        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || event.target.closest('[data-testid="simulator-note"]')) return;
        if (picking && event.key === 'Escape') { setPicking(false); event.stopPropagation(); return; }
        if (event.altKey || !(isMacPlatform() ? event.metaKey : event.ctrlKey)) return;
        const keys: Record<string, () => void> = event.shiftKey ? { h: () => press('home') } : {
            l: () => press('lock'), arrowup: () => press('volume_up'), arrowdown: () => press('volume_down'),
            arrowleft: () => rotate('left'), arrowright: () => rotate('right'), s: () => act({ action: 'screenshot' }), r: record,
        };
        const run = keys[event.key.toLowerCase()];
        if (!run) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat || event.key.startsWith('Arrow')) run();
    };

    const item = (label: string, onClick: () => void, keys?: string): ContextMenuItem => ({ label: keys ? `${label}  ${isMacPlatform() ? '⌘' : 'Ctrl+'}${keys}` : label, onClick });
    const edit = [
        item(tr('repoDetail.simulatorUndo'), () => shortcut('z')),
        item(tr('repoDetail.simulatorRedo'), () => shortcut('z', { shift: true })),
        separator,
        item(tr('repoDetail.simulatorCut'), () => copy('x')),
        item(tr('common.copy'), () => copy('c')),
        item(tr('repoDetail.simulatorPaste'), () => void navigator.clipboard.readText().then(text => { if (text) type({ kind: 'text', text }); })),
        item(tr('repoDetail.simulatorSelectAll'), () => shortcut('a')),
        separator,
        item(tr('repoDetail.simulatorGetClipboard'), () => act({ action: 'copy' })),
    ];
    const submenu = (label: string, children: ContextMenuItem[]): ContextMenuItem => ({ label, children, onClick: () => {} });
    const device = [
        item(tr('repoDetail.simulatorHome'), () => press('home'), isMacPlatform() ? '⇧H' : 'Shift+H'),
        item(tr('repoDetail.simulatorLock'), () => press('lock'), 'L'),
        item(tr('repoDetail.simulatorAppSwitcher'), () => press('app_switcher')),
        item(tr('repoDetail.simulatorVolumeUp'), () => press('volume_up'), '↑'),
        item(tr('repoDetail.simulatorVolumeDown'), () => press('volume_down'), '↓'),
        separator,
        item(tr('repoDetail.simulatorRotateLeft'), () => rotate('left'), '←'),
        item(tr('repoDetail.simulatorRotateRight'), () => rotate('right'), '→'),
        item(tr('repoDetail.simulatorShake'), () => act({ action: 'shake' })),
        item(tr('repoDetail.simulatorKeyboard'), () => act({ action: 'keyboard' })),
        separator,
        item(tr('repoDetail.simulatorOpenUrl'), () => setAsking('url')),
        submenu(tr('repoDetail.simulatorLocation'), [
            item(tr('repoDetail.simulatorNoLocation'), () => act({ action: 'location' })),
            item('Apple Park', () => act({ action: 'location', ...APPLE_PARK })),
            item(tr('repoDetail.simulatorCustomLocation'), () => setAsking('location')),
        ]),
        submenu(tr('repoDetail.simulatorAppearance'), (['light', 'dark'] as const).map(value =>
            choice(tr(`repoDetail.simulator_${value}`), settings?.appearance === value, () => act({ action: 'setting', name: 'appearance', value })))),
        submenu(tr('repoDetail.simulatorTextSize'), TEXT_SIZES.map(([value, label]) =>
            choice(label, settings?.textSize === value, () => act({ action: 'setting', name: 'textSize', value })))),
        choice(tr('repoDetail.simulatorContrast'), settings?.contrast === true, () => act({ action: 'setting', name: 'contrast', value: settings?.contrast ? 'off' : 'on' })),
        choice(tr('repoDetail.simulatorSlowAnimations'), slow, () => { setSlow(!slow); act({ action: 'setting', name: 'slowAnimations', value: slow ? 'off' : 'on' }); }),
        item(tr('repoDetail.simulatorMemoryWarning'), () => act({ action: 'memoryWarning' })),
        separator,
        item(tr('repoDetail.simulatorRestart'), () => act({ action: 'restart' })),
        item(tr('repoDetail.simulatorErase'), () => setAsking('erase')),
    ];
    const view = [
        submenu(tr('repoDetail.simulatorFrameRate'), [
            choice(tr('repoDetail.simulatorHighest'), frameRate === undefined, () => setFrameRate(undefined)),
            ...FRAME_RATES.map(rate => choice(tr('repoDetail.simulatorFps', { rate }), frameRate === rate, () => setFrameRate(rate))),
        ]),
        submenu(tr('repoDetail.simulatorResolution'), RESOLUTIONS.map(share => choice(`${100 * share}%`, resolution === share, () => setResolution(share)))),
        separator,
        ...ZOOMS.map(factor => choice(factor === 1 ? tr('repoDetail.simulatorFit') : `${100 * factor}%`, zoom === factor, () => setZoom(factor))),
    ];

    const iconButton = (icon: keyof typeof ICONS, label: string, onClick: () => void, pressed?: boolean) => (
        <button type="button" className={`${nativeViewIconButton} ${pressed ? 'bg-accent/15 text-accent dark:text-accent-dark' : ''}`} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={ICONS[icon]} /></svg>
        </button>
    );
    const pointed = (event: ReactMouseEvent) => {
        const rect = event.currentTarget.getBoundingClientRect();
        return elementAt(elements ?? [], (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    };
    const step = (by: number) => ZOOMS[ZOOMS.indexOf(zoom) + by];
    const fold = (to: number) => { setAngle(to); act({ action: 'fold', angle: to }); };

    return (
        <div className="flex min-h-0 flex-1 flex-col" onKeyDownCapture={onKey} data-testid="simulator-pane">
            <div className={`flex min-w-0 flex-wrap ${nativeViewToolbar}`}>
                <SimulatorPicker connection={connection} viewId={viewId} simulator={simulator} onAct={onAct} />
                <SimulatorMenu label={tr('common.edit')} items={edit} />
                <SimulatorMenu label={tr('repoDetail.simulatorDevice')} items={device} onOpen={() => act({ action: 'settings' })} />
                <SimulatorMenu label={tr('repoDetail.simulatorView')} items={view} />
                <span className="flex-1" />
                <button type="button" className={nativeViewIconButton} aria-label={tr('repoDetail.simulatorZoomOut')} title={tr('repoDetail.simulatorZoomOut')} disabled={!step(-1)} onClick={() => setZoom(step(-1))}>−</button>
                <button type="button" className={nativeViewToolbarButton} disabled={zoom === 1} onClick={() => setZoom(1)}>{tr('repoDetail.simulatorFit')}</button>
                <button type="button" className={nativeViewIconButton} aria-label={tr('repoDetail.simulatorZoomIn')} title={tr('repoDetail.simulatorZoomIn')} disabled={!step(1)} onClick={() => setZoom(step(1))}>+</button>
                <button type="button" className={nativeViewToolbarButton} disabled={!screen} onClick={() => look()}>{tr('repoDetail.simulatorAsk')}</button>
                <SimulatorAskToRun connection={connection} device={simulator} onError={onError} />
            </div>
            <div ref={area} className="relative flex min-h-0 flex-1 overflow-auto bg-[#f0f0f2] dark:bg-[#181818]">
                <SimulatorScreen
                    connection={connection} tab={viewId} shown={shown} canvasRef={canvas} page={page} screen={screen} family={family}
                    scale={resolution} frameMs={frameRate ? 1000 / frameRate : 0}
                    style={{ height, margin: 'auto', flexShrink: 0 }}
                >
                    {picking && (
                        <div className="absolute inset-0 cursor-crosshair" data-testid="simulator-pick" onMouseMove={event => setUnder(pointed(event))} onMouseLeave={() => setUnder(undefined)} onClick={event => { const element = pointed(event); if (element) look(element); }}>
                            {under && <div className="pointer-events-none absolute border-2 border-accent bg-accent/20" style={{ left: `${100 * under.x}%`, top: `${100 * under.y}%`, width: `${100 * under.width}%`, height: `${100 * under.height}%` }} />}
                        </div>
                    )}
                    {shot && <SimulatorDrawing shot={shot} strokes={strokes} onStrokes={setStrokes} target={drawn} />}
                </SimulatorScreen>
            </div>
            {simulator.agent && <div role="status" className="flex-shrink-0 bg-accent/10 px-3 py-1 text-center text-[11px]">{tr('repoDetail.simulatorAgent')}</div>}
            {shot
                ? <SimulatorNoteForm element={shot.element} canUndo={strokes.length > 0} onUndo={() => setStrokes(strokes.slice(0, -1))} onCancel={() => setShot(undefined)}
                    onAdd={comment => { addSimulatorNote(notes, chat, simulator, { ...shot, picture: drawn.current! }, comment); setShot(undefined); }} />
                : (
                    <div className="flex flex-shrink-0 flex-wrap items-center justify-center gap-2 border-t border-line px-2 py-1.5 text-xs dark:border-line-dark" role="toolbar" aria-label={tr('repoDetail.simulator')}>
                        {family === 'tv' && REMOTE.map(([sign, key, code, label]) => (
                            <button key={key} type="button" className={nativeViewIconButton} aria-label={tr(`repoDetail.${label}`)} title={tr(`repoDetail.${label}`)} onClick={() => type(...keyInputs(key, key, code))}>{sign}</button>
                        ))}
                        {family === 'duo' && <>
                            {POSES.map(([to, label]) => <button key={to} type="button" className={nativeViewToolbarButton} aria-pressed={angle === to} onClick={() => fold(to)}>{tr(`repoDetail.${label}`)}</button>)}
                            <input type="range" min={0} max={180} value={angle} aria-label={tr('repoDetail.simulatorAngle')} onChange={event => setAngle(Number(event.target.value))} onPointerUp={() => fold(angle)} onKeyUp={() => fold(angle)} />
                        </>}
                        {iconButton('home', tr('repoDetail.simulatorHome'), () => press('home'))}
                        {iconButton('rotate', tr('repoDetail.simulatorRotateRight'), () => rotate('right'))}
                        {iconButton('screenshot', tr('repoDetail.simulatorScreenshot'), () => act({ action: 'screenshot' }))}
                        {iconButton(simulator.recording ? 'stop' : 'record', tr(simulator.recording ? 'repoDetail.simulatorStopRecording' : 'repoDetail.simulatorRecord'), record, simulator.recording === true)}
                        {iconButton('pick', tr('repoDetail.simulatorPick'), () => { onAct(); setPicking(!picking); }, picking)}
                        {iconButton('draw', tr('repoDetail.simulatorDraw'), () => look())}
                    </div>
                )}
            {asking === 'erase'
                ? (
                    <Dialog open onClose={() => setAsking(undefined)} title={tr('repoDetail.simulatorErase')} footer={<>
                        <Button variant="secondary" onClick={() => setAsking(undefined)}>{tr('common.cancel')}</Button>
                        <Button variant="danger" onClick={() => { setAsking(undefined); act({ action: 'erase' }); }}>{tr('repoDetail.simulatorEraseConfirm')}</Button>
                    </>}>{tr('repoDetail.simulatorEraseWarning', { name: simulator.name })}</Dialog>
                )
                : asking && <AskValue kind={asking} onClose={() => setAsking(undefined)} onAct={action => { setAsking(undefined); act(action); }} />}
        </div>
    );
}

function AskValue({ kind, onClose, onAct }: { kind: 'url' | 'location'; onClose(): void; onAct(action: BrowserStreamSimulatorAction): void }) {
    const [value, setValue] = useState('');
    const place = value.split(',').map(part => part.trim() === '' ? NaN : Number(part));
    const valid = kind === 'url' ? value.trim() !== '' : place.length === 2 && place.every(Number.isFinite);
    const done = () => {
        if (valid) onAct(kind === 'url' ? { action: 'openUrl', value: value.trim() } : { action: 'location', latitude: place[0], longitude: place[1] });
    };
    const label = tr(kind === 'url' ? 'repoDetail.simulatorAddress' : 'repoDetail.simulatorPlace');
    return (
        <Dialog open onClose={onClose} title={tr(kind === 'url' ? 'repoDetail.simulatorOpenUrl' : 'repoDetail.simulatorCustomLocation')} footer={<>
            <Button variant="secondary" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button onClick={done} disabled={!valid}>{tr('common.done')}</Button>
        </>}>
            <label className="flex flex-col gap-1 text-sm">{label}
                <input autoFocus className={simulatorField} value={value} spellCheck={false} placeholder={kind === 'url' ? 'https://example.com' : '37.3349, -122.009'}
                    onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') done(); }} />
            </label>
        </Dialog>
    );
}
