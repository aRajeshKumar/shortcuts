/**
 * usePhoneSwipe — sideways page swipes on phones, as in the iOS app.
 *
 * Spread the result on a page's container. A swipe this hook acts on stops
 * there, so an inner page wins over the shell around it.
 */

import { useRef } from 'react';
import { useBreakpoint } from './useBreakpoint';

export const PHONE_SWIPE_DISTANCE = 60;
/** The screen edges belong to the browser's own back and forward swipes. */
export const PHONE_SWIPE_EDGE = 24;
/** Slower than this is a long press or a text selection, not a swipe. */
const MAX_DURATION_MS = 700;

export interface PhoneSwipeOptions {
    /** The finger moved left: go to the next page. */
    onSwipeLeft?: () => void;
    /** The finger moved right: go back. */
    onSwipeRight?: () => void;
}

interface Start {
    x: number;
    y: number;
    at: number;
    target: Element;
    /** Directions that something under the finger can still scroll. */
    scrollsOnLeft: boolean;
    scrollsOnRight: boolean;
}

function readStart(target: Element, root: Element): Omit<Start, 'x' | 'y' | 'at'> | null {
    // Portals bubble through React, but are not part of this page.
    if (!root.contains(target)) {return null;}
    // These use sideways drags themselves.
    if (target.closest('input, textarea, select, [contenteditable="true"], [data-own-swipe], .xterm, .monaco-editor')) {return null;}
    let scrollsOnLeft = false;
    let scrollsOnRight = false;
    for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
        const style = window.getComputedStyle(el);
        if (style.touchAction === 'none') {return null;}
        if (el.scrollWidth <= el.clientWidth + 1 || !/auto|scroll/.test(style.overflowX)) {continue;}
        // A swipe left scrolls toward the right end, a swipe right back toward the start.
        if (el.scrollLeft + el.clientWidth < el.scrollWidth - 1) {scrollsOnLeft = true;}
        if (el.scrollLeft > 0) {scrollsOnRight = true;}
    }
    return { target, scrollsOnLeft, scrollsOnRight };
}

export function usePhoneSwipe({ onSwipeLeft, onSwipeRight }: PhoneSwipeOptions) {
    const { isMobile } = useBreakpoint();
    const start = useRef<Start | null>(null);

    if (!isMobile) {return {};}
    return {
        onTouchStart: (e: React.TouchEvent) => {
            start.current = null;
            if (e.touches.length !== 1) {return;}
            const { clientX: x, clientY: y } = e.touches[0];
            if (x < PHONE_SWIPE_EDGE || x > window.innerWidth - PHONE_SWIPE_EDGE) {return;}
            const read = readStart(e.target as Element, e.currentTarget);
            if (read) {start.current = { x, y, at: Date.now(), ...read };}
        },
        onTouchEnd: (e: React.TouchEvent) => {
            const from = start.current;
            start.current = null;
            if (!from || Date.now() - from.at > MAX_DURATION_MS) {return;}
            const dx = e.changedTouches[0].clientX - from.x;
            const dy = e.changedTouches[0].clientY - from.y;
            if (Math.abs(dx) < PHONE_SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) {return;}
            if (window.getSelection()?.toString()) {return;}
            const action = dx < 0
                ? (from.scrollsOnLeft ? undefined : onSwipeLeft)
                : (from.scrollsOnRight ? undefined : onSwipeRight);
            if (!action) {return;}
            e.stopPropagation();
            action();
        },
        onTouchCancel: () => { start.current = null; },
    };
}
