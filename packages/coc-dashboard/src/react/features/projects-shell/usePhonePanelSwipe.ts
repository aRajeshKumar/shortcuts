import { useCallback, useEffect, useRef, useState } from 'react';
import { usePhoneSwipe } from '../../hooks/ui/usePhoneSwipe';

function clearSwipeStyle(element: HTMLDivElement | null) {
    if (!element) return;
    element.style.transform = '';
    element.style.transition = '';
}

/** Slide the narrow resource panel without rendering the chat on every touch move. */
export function usePhonePanelSwipe(enabled: boolean, open: boolean, onOpen: () => void, onClose: () => void, onBack?: () => void, pageKey?: string) {
    const [dragging, setDragging] = useState(false);
    const draggingRef = useRef(false);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const chatRef = useRef<HTMLDivElement | null>(null);
    const openRef = useRef(open);
    openRef.current = open;
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const offsetRef = useRef(0);
    const timerRef = useRef<ReturnType<typeof setTimeout>>();
    const width = () => panelRef.current?.parentElement?.clientWidth || window.innerWidth;
    const paint = useCallback((visible: number, animate = false) => {
        const w = width();
        const offset = Math.max(0, Math.min(w, visible));
        offsetRef.current = offset;
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        for (const [element, x] of [[panelRef.current, w - offset], [chatRef.current, -offset]] as const) {
            if (!element) continue;
            element.style.transition = animate && !reduced ? 'transform 180ms ease-out' : 'none';
            element.style.transform = `translateX(${x}px)`;
        }
    }, []);
    const setPanel = useCallback((element: HTMLDivElement | null) => {
        if (panelRef.current !== element) {
            if (panelRef.current) panelRef.current.inert = false;
            clearSwipeStyle(panelRef.current);
        }
        panelRef.current = element;
        if (element) {
            element.inert = enabledRef.current && !openRef.current;
            if (draggingRef.current) paint(offsetRef.current);
        }
    }, [paint]);
    const setChat = useCallback((element: HTMLDivElement | null) => {
        if (chatRef.current !== element) clearSwipeStyle(chatRef.current);
        chatRef.current = element;
    }, []);
    useEffect(() => {
        if (panelRef.current) panelRef.current.inert = enabled && !open;
    }, [enabled, open]);
    const preview = useCallback((dx: number | null) => {
        if (dx === null && !draggingRef.current) return;
        if (dx !== null) clearTimeout(timerRef.current);
        if (!draggingRef.current) {
            draggingRef.current = true;
            setDragging(true);
        }
        paint((open ? width() : 0) - (dx ?? 0));
    }, [open, paint]);
    const finish = useCallback((nextOpen: boolean) => {
        if (!draggingRef.current) {
            if (nextOpen !== open) { if (nextOpen) onOpen(); else onClose(); }
            return;
        }
        paint(nextOpen ? width() : 0, true);
        if (nextOpen !== open) { if (nextOpen) onOpen(); else onClose(); }
        clearTimeout(timerRef.current);
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        timerRef.current = setTimeout(() => {
            draggingRef.current = false;
            setDragging(false);
            for (const element of [panelRef.current, chatRef.current]) {
                if (!element) continue;
                element.style.transform = '';
                element.style.transition = '';
            }
        }, reduced ? 0 : 180);
    }, [onClose, onOpen, open, paint]);
    const end = useCallback((dx: number, duration: number) => {
        const quick = duration <= 700 && Math.abs(dx) >= 60;
        const visible = Math.max(0, Math.min(width(), (open ? width() : 0) - dx));
        finish(quick ? dx < 0 : visible >= width() / 2);
    }, [finish, open]);
    useEffect(() => () => clearTimeout(timerRef.current), []);
    useEffect(() => {
        clearTimeout(timerRef.current);
        draggingRef.current = false;
        setDragging(false);
        if (!enabled && panelRef.current) panelRef.current.inert = false;
        for (const element of [panelRef.current, chatRef.current]) {
            clearSwipeStyle(element);
        }
    }, [enabled, pageKey]);
    const chatSwipe = usePhoneSwipe({
        onSwipeLeft: enabled ? onOpen : undefined,
        onSwipeRight: onBack,
        onSwipeMove: enabled ? dx => preview(dx !== null && dx > 0 ? null : dx) : undefined,
        onSwipeEnd: enabled ? (dx, duration) => {
            if (dx < 0) end(dx, duration);
            else {
                if (draggingRef.current) finish(false);
                if (duration <= 700 && dx >= 60) onBack?.();
            }
        } : undefined,
        onSwipeCancel: enabled ? () => { if (draggingRef.current) finish(false); } : undefined,
    });
    const panelSwipe = usePhoneSwipe({
        onSwipeRight: enabled ? onClose : undefined,
        onSwipeMove: enabled ? preview : undefined,
        onSwipeEnd: enabled ? end : undefined,
        onSwipeCancel: enabled ? () => { if (draggingRef.current) finish(true); } : undefined,
    });
    return { dragging, setPanel, setChat, chatSwipe, panelSwipe };
}
