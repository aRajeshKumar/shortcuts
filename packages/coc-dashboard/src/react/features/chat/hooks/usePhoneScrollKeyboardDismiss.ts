import { useRef, type TouchEvent, type UIEvent } from 'react';
import { useBreakpoint } from '../../../hooks/ui/useBreakpoint';

export function usePhoneScrollKeyboardDismiss() {
    const { isMobile } = useBreakpoint();
    const gesture = useRef<{ x: number; y: number; active: HTMLElement; moved: boolean } | null>(null);

    return {
        onTouchStartCapture: (event: TouchEvent<HTMLElement>) => {
            gesture.current = null;
            const active = document.activeElement;
            if (!isMobile || event.touches.length !== 1 || !(active instanceof HTMLElement)) return;
            if (!active.matches('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], input[type="number"], [contenteditable="true"]')) return;
            if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) ||
                event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
            const touch = event.touches[0];
            gesture.current = { x: touch.clientX, y: touch.clientY, active, moved: false };
        },
        onTouchMoveCapture: (event: TouchEvent<HTMLElement>) => {
            const start = gesture.current;
            if (!start) return;
            if (event.touches.length !== 1) { gesture.current = null; return; }
            const touch = event.touches[0];
            const dx = Math.abs(touch.clientX - start.x);
            const dy = Math.abs(touch.clientY - start.y);
            if (dy > 8 && dy > dx * 1.5) start.moved = true;
        },
        onTouchEndCapture: () => { gesture.current = null; },
        onTouchCancelCapture: () => { gesture.current = null; },
        onScroll: (event: UIEvent<HTMLElement>) => {
            const start = gesture.current;
            if (isMobile && start?.moved && event.target === event.currentTarget && document.activeElement === start.active) {
                gesture.current = null;
                start.active.blur();
            }
        },
    };
}
