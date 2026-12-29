import { useCallback, useRef } from 'react';
import { useBreakpoint } from '../../../hooks/ui/useBreakpoint';
import { PHONE_SWIPE_EDGE } from '../../../hooks/ui/usePhoneSwipe';

const REPLY_THRESHOLD = 60;
const REPLY_SLOP = 10;
const REPLY_MAX_OFFSET = 90;
const MAX_DURATION_MS = 700;

interface ReplySwipeStart {
    x: number;
    y: number;
    at: number;
    row: HTMLDivElement;
    indicator: HTMLElement | null;
}

function replyCrossing(start: number, width: number): number {
    return Math.min(
        Math.max(width / 2, start + REPLY_THRESHOLD * 2),
        Math.max(width - PHONE_SWIPE_EDGE, start + REPLY_THRESHOLD * 1.5),
    );
}

function setSwipeOffset(row: HTMLDivElement, indicator: HTMLElement | null, offset: number, animate = false) {
    row.style.transition = animate ? 'transform 180ms ease-out' : 'none';
    row.style.transform = offset > 0 ? `translateX(${offset}px)` : '';
    if (indicator) {
        const progress = Math.min(Math.max(offset / REPLY_THRESHOLD, 0), 1);
        indicator.style.opacity = String(progress);
        indicator.style.transform = `translateY(-50%) scale(${0.6 + 0.4 * progress})`;
    }
}

export function usePhoneReplySwipe(onReply?: () => void) {
    const { isMobile } = useBreakpoint();
    const start = useRef<ReplySwipeStart | null>(null);
    const enabled = isMobile && !!onReply;

    const onTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
        start.current = null;
        if (!enabled || event.touches.length !== 1) return;
        const touch = event.touches[0];
        if (!touch || touch.clientX < PHONE_SWIPE_EDGE || touch.clientX > window.innerWidth - PHONE_SWIPE_EDGE) return;
        const target = event.target as Element;
        if (target.closest('button, a, input, textarea, select, [contenteditable="true"], [data-own-swipe], .xterm, .monaco-editor')) return;
        const row = event.currentTarget;
        let scrollsRight = false;
        for (let element: Element | null = target; element && element !== row; element = element.parentElement) {
            const style = window.getComputedStyle(element);
            if (element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(style.overflowX) && element.scrollLeft > 0) {
                scrollsRight = true;
                break;
            }
        }
        if (scrollsRight) return;
        start.current = {
            x: touch.clientX,
            y: touch.clientY,
            at: Date.now(),
            row,
            indicator: row.querySelector<HTMLElement>('[data-reply-swipe-indicator]'),
        };
    }, [enabled]);

    const onTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
        const from = start.current;
        const touch = event.touches[0];
        if (!from || event.touches.length !== 1 || !touch) return;
        const dx = touch.clientX - from.x;
        const dy = touch.clientY - from.y;
        if (dx <= 0 || dx < Math.abs(dy) * 2) return;
        if (touch.clientX >= replyCrossing(from.x, window.innerWidth)) {
            setSwipeOffset(from.row, from.indicator, 0);
            return;
        }
        event.stopPropagation();
        const offset = Math.min(Math.max(dx - REPLY_SLOP, 0), REPLY_MAX_OFFSET);
        setSwipeOffset(from.row, from.indicator, offset);
    }, []);

    const reset = useCallback((from: ReplySwipeStart) => {
        setSwipeOffset(from.row, from.indicator, 0, true);
        start.current = null;
    }, []);

    const onTouchEnd = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
        const from = start.current;
        if (!from) return;
        const touch = event.changedTouches[0];
        if (!touch) return reset(from);
        const dx = touch.clientX - from.x;
        const dy = touch.clientY - from.y;
        const shouldReply = enabled
            && Date.now() - from.at <= MAX_DURATION_MS
            && dx >= REPLY_THRESHOLD
            && dx >= Math.abs(dy) * 2
            && touch.clientX < replyCrossing(from.x, window.innerWidth)
            && !window.getSelection()?.toString();
        reset(from);
        if (!shouldReply) return;
        event.preventDefault();
        event.stopPropagation();
        onReply?.();
    }, [enabled, onReply, reset]);

    const onTouchCancel = useCallback(() => {
        if (start.current) reset(start.current);
    }, [reset]);

    return {
        enabled,
        handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
    };
}
