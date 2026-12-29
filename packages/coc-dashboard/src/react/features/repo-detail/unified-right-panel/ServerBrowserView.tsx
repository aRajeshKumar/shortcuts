import { useCallback, useEffect, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { BrowserStreamInput } from '@plusplusoneplusplus/coc-shared/coc';
import { isMacPlatform } from '../../../utils/composerKeyboardShortcuts';
import { browserKeyInput, browserModifiers } from './serverBrowserKeys';
import type { ServerBrowserConnection } from './serverBrowser';
import { tr } from '../../../../i18n';

const RESIZE_MS = 100;
const LINE_PX = 40;
const BUTTONS = ['left', 'middle', 'right'] as const;

export interface ServerBrowserViewProps {
    connection: ServerBrowserConnection;
    tab: string;
    /** The view is on screen; nothing is streamed otherwise. */
    shown: boolean;
    /** The page's own size, else that of the view. */
    page?: { width: number; height: number };
    /** The part of this display's pixels to stream, up to 1. */
    scale?: number;
    /** The least time between two frames. */
    frameMs?: number;
    canvasRef?: RefObject<HTMLCanvasElement>;
    /** Only shows the page. */
    readOnly?: boolean;
}

/** One page of a server's browser, drawn from its frames. Mouse and keyboard go straight to the page. */
export function ServerBrowserView({ connection, tab, shown, page, scale = 1, frameMs = 0, canvasRef, readOnly = false }: ServerBrowserViewProps) {
    const box = useRef<HTMLDivElement>(null);
    const ownCanvas = useRef<HTMLCanvasElement>(null);
    const canvas = canvasRef ?? ownCanvas;
    const keyboard = useRef<HTMLTextAreaElement>(null);
    const mac = isMacPlatform();
    const [viewSize, setSize] = useState<{ width: number; height: number } | null>(null);
    const { width, height } = page ?? viewSize ?? {};
    const [windowShown, setWindowShown] = useState(() => !document.hidden);

    useEffect(() => {
        const change = () => setWindowShown(!document.hidden);
        document.addEventListener('visibilitychange', change);
        return () => document.removeEventListener('visibilitychange', change);
    }, []);

    useEffect(() => {
        const node = box.current;
        if (!node) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const measure = () => {
            const width = Math.round(node.clientWidth);
            const height = Math.round(node.clientHeight);
            if (width > 0 && height > 0) setSize(old => old?.width === width && old.height === height ? old : { width, height });
        };
        measure();
        const observer = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(measure, RESIZE_MS);
        });
        observer.observe(node);
        return () => { clearTimeout(timer); observer.disconnect(); };
    }, []);

    useEffect(() => {
        if (!shown || !windowShown || !width || !height) return;
        return connection.watch({
            tab, width, height, scale: (window.devicePixelRatio || 1) * scale,
            draw: async jpeg => {
                const next = performance.now() + frameMs;
                const image = await createImageBitmap(jpeg);
                const target = canvas.current;
                if (target) {
                    if (target.width !== image.width || target.height !== image.height) {
                        target.width = image.width;
                        target.height = image.height;
                    }
                    target.getContext('2d')!.drawImage(image, 0, 0);
                }
                image.close();
                const rest = next - performance.now();
                if (rest > 0) await new Promise(resolve => setTimeout(resolve, rest));
            },
        });
    }, [connection, tab, shown, windowShown, width, height, scale, frameMs, canvas]);

    const send = useCallback((input: BrowserStreamInput) => connection.send({ type: 'input', tab, input }), [connection, tab]);

    /** At most one move and one wheel message per frame of this window. */
    const pending = useRef<{ move?: BrowserStreamInput; wheel?: Extract<BrowserStreamInput, { kind: 'wheel' }>; frame?: number }>({});
    const flush = useCallback(() => {
        const { move, wheel, frame } = pending.current;
        if (frame !== undefined) cancelAnimationFrame(frame);
        pending.current = {};
        if (move) send(move);
        if (wheel) send(wheel);
    }, [send]);
    const later = () => { pending.current.frame ??= requestAnimationFrame(flush); };
    useEffect(() => () => {
        if (pending.current.frame !== undefined) cancelAnimationFrame(pending.current.frame);
        pending.current = {};
    }, [send]);

    const place = (event: { clientX: number; clientY: number }) => {
        const rect = canvas.current!.getBoundingClientRect();
        return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    };
    const mouse = (kind: 'move' | 'down' | 'up', event: ReactMouseEvent) => {
        const input: BrowserStreamInput = {
            kind: 'mouse', event: kind, ...place(event), ...browserModifiers(event, mac),
            // A drag reports the held button on every move.
            button: kind === 'move' ? event.buttons & 1 ? 'left' : 'none' : BUTTONS[event.button] ?? 'none',
            buttons: event.buttons, clicks: kind === 'move' ? 0 : event.detail,
        };
        if (kind === 'move') { pending.current.move = input; later(); return; }
        flush();
        send(input);
    };

    useEffect(() => {
        const node = canvas.current;
        if (!node || readOnly) return;
        // React listens for wheel passively, so the panel would scroll as well.
        const onWheel = (event: WheelEvent) => {
            // Ctrl/Cmd+wheel zooms the app.
            if (event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? node.clientHeight : 1;
            const before = pending.current.wheel;
            pending.current.wheel = {
                kind: 'wheel', ...place(event), ...browserModifiers(event, mac),
                deltaX: (before?.deltaX ?? 0) + event.deltaX * unit, deltaY: (before?.deltaY ?? 0) + event.deltaY * unit,
            };
            later();
        };
        node.addEventListener('wheel', onWheel, { passive: false });
        return () => node.removeEventListener('wheel', onWheel);
    }, [mac, flush, readOnly]);

    /** Pasted, composed and dictated text lands in the hidden field and moves on to the page. */
    const sendText = () => {
        const field = keyboard.current!;
        if (field.value) send({ kind: 'text', text: field.value });
        field.value = '';
    };
    const onKey = (event: React.KeyboardEvent) => {
        const input = browserKeyInput(event.nativeEvent, mac);
        if (!input) return;
        event.preventDefault();
        // The dashboard's own shortcuts must not run as well.
        event.stopPropagation();
        flush();
        send(input);
        // macOS reports no key-up while Cmd is held.
        if (mac && event.metaKey && input.event === 'down') send({ ...input, event: 'up' });
    };

    return (
        <div ref={box} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-white focus-within:ring-1 focus-within:ring-inset focus-within:ring-accent" data-testid="server-browser-view">
            <canvas
                ref={canvas}
                className="absolute inset-0 h-full w-full"
                {...readOnly ? {} : {
                    onPointerDown: event => event.currentTarget.setPointerCapture?.(event.pointerId),
                    onMouseDown: event => {
                        // Keeps the focus on the keyboard field.
                        event.preventDefault();
                        keyboard.current?.focus({ preventScroll: true });
                        mouse('down', event);
                    },
                    onMouseMove: event => mouse('move', event),
                    onMouseUp: event => mouse('up', event),
                    onContextMenu: event => event.preventDefault(),
                } satisfies ComponentProps<'canvas'>}
                data-testid="server-browser-canvas"
            />
            {!readOnly && <textarea
                ref={keyboard}
                aria-label={tr('repoDetail.page')}
                className="pointer-events-none absolute left-0 top-0 h-px w-px resize-none border-0 p-0 opacity-0"
                autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false}
                onKeyDown={onKey}
                onKeyUp={onKey}
                onInput={event => { if (!(event.nativeEvent as InputEvent).isComposing) sendText(); }}
                onCompositionEnd={sendText}
            />}
        </div>
    );
}
