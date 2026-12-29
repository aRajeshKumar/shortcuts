/**
 * Dragging a thread from the side panel onto the header of the middle column opens it there.
 */

import { useRef, useState, type DragEvent, type MouseEvent } from 'react';

export const PROJECT_THREAD_DRAG_TYPE = 'application/x-coc-project-thread';

/** Props that let an element be dragged as the thread `id`. */
export function threadDragProps(id: string) {
    return {
        draggable: true,
        onDragStart: (event: DragEvent) => {
            event.dataTransfer.setData(PROJECT_THREAD_DRAG_TYPE, id);
            event.dataTransfer.effectAllowed = 'move';
        },
    };
}

/**
 * For a draggable row with text to copy: a press on `[data-select-text]` selects instead of dragging,
 * and `dragged` says a click only ended such a selection.
 */
export function useSelectableRowText() {
    const press = useRef<{ x: number; y: number } | null>(null);
    return {
        onMouseDown: (event: MouseEvent<HTMLElement>) => {
            const onText = !!(event.target as Element).closest('[data-select-text]');
            event.currentTarget.draggable = !onText;
            press.current = onText ? { x: event.clientX, y: event.clientY } : null;
        },
        dragged: (event: MouseEvent) => !!press.current && event.detail > 0
            && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 4,
    };
}

/** Drop-target props for a dragged thread; `over` while one is held above. Anything else dragged is ignored. */
export function useThreadDrop(onDrop: ((id: string) => void) | undefined) {
    const [over, setOver] = useState(false);
    const accepts = (event: DragEvent) => !!onDrop && Array.from(event.dataTransfer.types).includes(PROJECT_THREAD_DRAG_TYPE);
    const hold = (event: DragEvent) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setOver(true);
    };
    return {
        over,
        dropProps: {
            onDragEnter: hold,
            onDragOver: hold,
            onDragLeave: (event: DragEvent) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
            },
            onDrop: (event: DragEvent) => {
                if (!accepts(event)) return;
                event.preventDefault();
                setOver(false);
                const id = event.dataTransfer.getData(PROJECT_THREAD_DRAG_TYPE);
                if (id) onDrop?.(id);
            },
        },
    };
}

/** The highlight of a header a thread is held above. */
export const THREAD_DROP_HIGHLIGHT = 'bg-accent/10 outline outline-2 -outline-offset-2 outline-accent';
