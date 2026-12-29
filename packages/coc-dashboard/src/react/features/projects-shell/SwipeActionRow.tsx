/**
 * SwipeActionRow — a list row that, on phones, swipes left to show its actions,
 * as a row does in the iOS app. Elsewhere it is a plain div.
 */

import { useCallback, useRef, useState, type HTMLAttributes } from 'react';
import { useBreakpoint } from '../../hooks/ui/useBreakpoint';
import { useDismiss } from '../../hooks/ui/useDismiss';
import { cn } from '../../ui/cn';

const ACTION_WIDTH = 80;

export interface SwipeAction {
    id: string;
    label: string;
}

export interface SwipeActionRowProps extends HTMLAttributes<HTMLDivElement> {
    rowRef?: (el: HTMLDivElement | null) => void;
    swipeActions: SwipeAction[];
    onSwipeAction: (id: string) => void;
}

export function SwipeActionRow({ rowRef, swipeActions, onSwipeAction, children, className, style, ...rest }: SwipeActionRowProps) {
    const { isMobile } = useBreakpoint();
    const enabled = isMobile && swipeActions.length > 0;
    const full = swipeActions.length * ACTION_WIDTH;
    const [offset, setOffset] = useState(0);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<{ x: number; y: number; from: number; to: number; sideways: boolean } | null>(null);
    const suppressClickUntil = useRef(0);
    const tray = useRef<HTMLDivElement>(null);
    const row = useRef<HTMLDivElement | null>(null);
    const setRow = useCallback((el: HTMLDivElement | null) => { row.current = el; rowRef?.(el); }, [rowRef]);
    useDismiss(enabled && offset < 0, [row], () => setOffset(0));

    const end = (e: React.TouchEvent) => {
        const current = drag.current;
        drag.current = null;
        setDragging(false);
        if (!current?.sideways) return;
        // The page around the row must not also read this as its own swipe.
        e.stopPropagation();
        suppressClickUntil.current = Date.now() + 500;
        setOffset(current.to < -full / 2 ? -full : 0);
    };

    return (
        <div ref={setRow} {...rest}
            // As in iOS, a tap on an open row only closes it.
            onClickCapture={enabled ? e => {
                if (Date.now() < suppressClickUntil.current) {
                    suppressClickUntil.current = 0;
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                if (offset >= 0) return;
                if (tray.current?.contains(e.target as Node)) return;
                e.preventDefault();
                e.stopPropagation();
                setOffset(0);
            } : undefined}
            className={cn(className, enabled && 'touch-pan-y')}
            style={enabled ? { ...style, transform: offset ? `translateX(${offset}px)` : undefined, transition: dragging ? 'none' : 'transform 200ms ease-out' } : style}
            {...(enabled ? {
                onTouchStart: (e: React.TouchEvent) => {
                    suppressClickUntil.current = 0;
                    if (e.touches.length !== 1) {
                        if (drag.current?.sideways) setOffset(drag.current.from);
                        drag.current = null;
                        setDragging(false);
                        return;
                    }
                    if (tray.current?.contains(e.target as Node)) return;
                    const { clientX: x, clientY: y } = e.touches[0];
                    drag.current = { x, y, from: offset, to: offset, sideways: false };
                },
                onTouchMove: (e: React.TouchEvent) => {
                    const current = drag.current;
                    if (!current || e.touches.length !== 1) return;
                    const dx = e.touches[0].clientX - current.x;
                    const dy = e.touches[0].clientY - current.y;
                    if (!current.sideways) {
                        if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
                        // A scroll, or a swipe right on a closed row, which belongs to the page.
                        if (Math.abs(dx) < Math.abs(dy) * 1.5 || (dx > 0 && current.from === 0)) {
                            drag.current = null;
                            return;
                        }
                        current.sideways = true;
                        setDragging(true);
                    }
                    current.to = Math.min(0, Math.max(-full, current.from + dx));
                    setOffset(current.to);
                },
                onTouchEnd: end,
                onTouchCancel: (e: React.TouchEvent) => {
                    if (drag.current?.sideways) {
                        e.stopPropagation();
                        setOffset(drag.current.from);
                    }
                    drag.current = null;
                    setDragging(false);
                },
            } : {})}>
            {children}
            {enabled && offset < 0 && (
                <div ref={tray} data-testid="swipe-row-actions" className="absolute inset-y-0 left-full flex overflow-hidden" style={{ width: -offset }}>
                    {swipeActions.map(action => (
                        <button key={action.id} type="button" data-testid={`swipe-row-action-${action.id}`}
                            onClick={() => { setOffset(0); onSwipeAction(action.id); }}
                            className={cn('min-w-0 flex-1 truncate px-1 text-[12px] font-medium text-white', action.id === 'resolve' ? 'bg-[#1a7f37]' : 'bg-accent')}>
                            {action.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
