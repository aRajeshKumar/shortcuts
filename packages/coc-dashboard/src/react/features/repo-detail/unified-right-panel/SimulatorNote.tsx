import type { BrowserAnnotationSelection, BrowserStreamDevice, SimulatorElement } from '@plusplusoneplusplus/coc-shared/coc';
import { useEffect, useRef, useState } from 'react';
import { tr } from '../../../../i18n';
import { applyBrowserAnnotationEvents, getBrowserAnnotationChips } from '../../../shared/file-path/browser-annotation-chips';
import { BrowserAnnotationSession, type DesktopBrowserAnnotation } from '../../../shared/file-path/browser-annotation';
import { Button } from '../../../ui/Button';
import type { ServerBrowserChat } from './serverBrowser';

const INK = '#ff3b30';
const OUTLINE = '#5B4BDB';

/** What the user points at: the screen as it was then, and maybe one of its parts. */
export interface SimulatorShot {
    picture: HTMLCanvasElement;
    element?: SimulatorElement;
}

type Stroke = { x: number; y: number }[];

/** Nothing shows a simulator's comments but the chat's message box. */
const NO_PAGE: DesktopBrowserAnnotation = {
    supported: false, start: async () => false, stop: async () => {}, remove: async () => {}, setEnabled: async () => {}, onEvent: () => () => {},
};

export const newSimulatorNotes = (viewId: string, chat: ServerBrowserChat) => new BrowserAnnotationSession(NO_PAGE, viewId, chat.routingRef, () => {});

const words = (element: SimulatorElement) => [element.label, element.value].filter(Boolean).join(': ');

/** Puts the picture and the comment into the chat's message box. */
export function addSimulatorNote(notes: BrowserAnnotationSession, chat: ServerBrowserChat, device: BrowserStreamDevice, { picture, element }: SimulatorShot, comment: string): void {
    const { width, height } = picture;
    const place = element ?? { x: 0, y: 0, width: 1, height: 1 };
    const own = getBrowserAnnotationChips(chat).filter(chip => chip.session === notes);
    const id = String(Math.max(0, ...own.map(chip => Number(chip.id))) + 1);
    const selection: BrowserAnnotationSelection = {
        type: 'selection', kind: element ? 'element' : 'area', immediate: false, captureId: id,
        rect: { x: place.x * width, y: place.y * height, width: place.width * width, height: place.height * height },
        page: { url: `simulator:${device.udid}`, title: `${device.name} (${device.os})`, viewport: { width, height, devicePixelRatio: 1 } },
        ...(element ? { tag: element.role, element: { selector: null, shadowHosts: [], tag: element.role ?? '', id: element.id ?? '', classes: [], text: words(element), outerHTML: '' } } : {}),
    };
    applyBrowserAnnotationEvents(chat, notes, [
        { ...selection, image: { dataUrl: picture.toDataURL('image/png'), width, height } },
        { type: 'comment', id, number: own.length + 1, comment, selection },
    ]);
}

/** The still picture over the live screen, to draw on. */
export function SimulatorDrawing({ shot, strokes, onStrokes, target }: {
    shot: SimulatorShot;
    strokes: Stroke[];
    onStrokes(strokes: Stroke[]): void;
    /** The picture with everything on it. */
    target: React.RefObject<HTMLCanvasElement>;
}) {
    const drawing = useRef(false);
    useEffect(() => {
        const canvas = target.current!;
        const { width, height } = shot.picture;
        canvas.width = width;
        canvas.height = height;
        const ink = canvas.getContext('2d')!;
        ink.drawImage(shot.picture, 0, 0);
        ink.lineWidth = Math.max(2, Math.min(width, height) / 100);
        ink.lineCap = ink.lineJoin = 'round';
        if (shot.element) {
            const { x, y, width: wide, height: high } = shot.element;
            ink.strokeStyle = OUTLINE;
            ink.strokeRect(x * width, y * height, wide * width, high * height);
        }
        ink.strokeStyle = INK;
        for (const stroke of strokes) {
            ink.beginPath();
            // A tap leaves a dot.
            ink.moveTo(stroke[0].x * width, stroke[0].y * height);
            for (const { x, y } of stroke) ink.lineTo(x * width, y * height);
            ink.stroke();
        }
    }, [shot, strokes, target]);
    const at = (event: React.PointerEvent) => {
        const rect = event.currentTarget.getBoundingClientRect();
        return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
    };
    return (
        <canvas
            ref={target}
            className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
            data-testid="simulator-drawing"
            onPointerDown={event => {
                event.currentTarget.setPointerCapture?.(event.pointerId);
                drawing.current = true;
                onStrokes([...strokes, [at(event)]]);
            }}
            onPointerMove={event => { if (drawing.current) onStrokes([...strokes.slice(0, -1), [...strokes.at(-1)!, at(event)]]); }}
            onPointerUp={() => { drawing.current = false; }}
            onPointerCancel={() => { drawing.current = false; }}
        />
    );
}

/** Says something about the picture, on the way to the chat's message box. */
export function SimulatorNoteForm({ element, canUndo, onUndo, onCancel, onAdd }: {
    element?: SimulatorElement;
    canUndo: boolean;
    onUndo(): void;
    onCancel(): void;
    onAdd(comment: string): void;
}) {
    const [comment, setComment] = useState('');
    const add = () => onAdd(comment.trim());
    return (
        <form
            className="flex flex-shrink-0 flex-col gap-2 border-t border-line p-3 text-xs dark:border-line-dark"
            data-testid="simulator-note"
            onSubmit={event => { event.preventDefault(); add(); }}
            onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }}
        >
            {element && <div className="truncate font-medium">{words(element) || element.id || element.role}</div>}
            <textarea
                autoFocus
                rows={2}
                className="w-full resize-none rounded border border-line bg-white px-2 py-1.5 text-sm focus-visible:border-accent focus-visible:outline-none dark:border-line-dark dark:bg-page-dark"
                aria-label={tr('repoDetail.simulatorComment')}
                placeholder={tr('repoDetail.simulatorCommentHint')}
                value={comment}
                onChange={event => setComment(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }}
            />
            <div className="flex justify-end gap-2">
                {canUndo && <Button size="sm" variant="ghost" onClick={onUndo}>{tr('repoDetail.simulatorUndo')}</Button>}
                <Button size="sm" variant="secondary" onClick={onCancel}>{tr('common.cancel')}</Button>
                <Button size="sm" type="submit">{tr('repoDetail.simulatorAddToMessage')}</Button>
            </div>
        </form>
    );
}
