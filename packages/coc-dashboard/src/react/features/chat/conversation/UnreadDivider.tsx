/**
 * "New" divider: a blue-violet wavy rule above the first message that arrived after the user last had this chat open,
 * like the Claude app.
 *
 * The last-read point is the newest turn timestamp the user saw, stored per chat in localStorage. It is read when the
 * chat opens, and again when the user comes back to a hidden page that got messages. The divider position is frozen at
 * that moment so messages that arrive (or that the user sends) while the chat is in view never move it.
 */
import { useEffect, useRef, useState } from 'react';
import { WavyDivider } from './DateDivider';
import { tr } from '../../../../i18n';

const STORAGE_PREFIX = 'coc-chat-last-read:';

function storageKey(chatKey: string): string {
    return STORAGE_PREFIX + chatKey;
}

export function readLastRead(chatKey: string): number | null {
    try {
        const raw = localStorage.getItem(storageKey(chatKey));
        const value = raw == null ? NaN : Number(raw);
        return Number.isFinite(value) ? value : null;
    } catch {
        return null;
    }
}

function writeLastRead(chatKey: string, time: number): void {
    try {
        const previous = readLastRead(chatKey);
        if (previous == null || time > previous) localStorage.setItem(storageKey(chatKey), String(time));
    } catch { /* storage unavailable */ }
}

function turnTime(turn: { timestamp?: string }): number | null {
    if (!turn.timestamp) return null;
    const time = new Date(turn.timestamp).getTime();
    return Number.isNaN(time) ? null : time;
}

function firstNewerIndex(turns: ReadonlyArray<{ timestamp?: string }>, lastRead: number): number {
    return turns.findIndex(turn => {
        const time = turnTime(turn);
        return time != null && time > lastRead;
    });
}

/**
 * Index of the first turn newer than `lastRead`, or null. No divider when the chat was never opened before (nothing
 * to compare with) or when every turn is new (the divider would only sit above the first message).
 */
export function firstUnreadIndex(turns: ReadonlyArray<{ timestamp?: string }>, lastRead: number | null): number | null {
    if (lastRead == null) return null;
    const index = firstNewerIndex(turns, lastRead);
    return index > 0 ? index : null;
}

/** What was unread when the chat was opened (or came back into view). */
export interface UnreadMark {
    /** Changes when a new position is taken. */
    key: string;
    /** The turn to draw the "New" divider above, or null. */
    turnIndex: number | null;
    /** The newest turn at that moment: later ones arrived in front of the user. */
    lastTurnIndex: number | null;
    /** The oldest loaded turn when that one is unread too and older ones are not loaded yet, else null. */
    startsBefore: number | null;
}

/**
 * The chat's unread mark, or null before the conversation is there. `turns` must be in display order. `ready` is false
 * while the conversation is still loading or shows a cached copy, so the position is frozen against the real history.
 * `hasOlder` is true while older turns are not loaded; loading them can place a mark that starts there.
 */
export function useUnreadDivider(
    chatKey: string | undefined,
    turns: ReadonlyArray<{ turnIndex?: number; timestamp?: string }>,
    ready: boolean,
    hasOlder = false,
): UnreadMark | null {
    const [frozen, setFrozen] = useState<(UnreadMark & { chatKey: string }) | null>(null);
    const lastReadRef = useRef<{ chatKey: string; value: number | null } | null>(null);
    if (chatKey && lastReadRef.current?.chatKey !== chatKey) {
        lastReadRef.current = { chatKey, value: readLastRead(chatKey) };
    }

    useEffect(() => {
        if (!chatKey || !ready || turns.length === 0) return;
        const current = frozen?.chatKey === chatKey ? frozen : null;
        if (current && current.startsBefore == null) return;
        const lastRead = lastReadRef.current?.value ?? null;
        const startsBefore = hasOlder && lastRead != null && firstNewerIndex(turns, lastRead) === 0 ? turns[0].turnIndex ?? null : null;
        if (current && current.startsBefore === startsBefore) return;
        const index = firstUnreadIndex(turns, lastRead);
        setFrozen({
            chatKey,
            key: `${chatKey}|${lastRead}`,
            turnIndex: index == null ? null : turns[index].turnIndex ?? null,
            lastTurnIndex: current ? current.lastTurnIndex : turns[turns.length - 1].turnIndex ?? null,
            startsBefore,
        });
    }, [chatKey, ready, turns, frozen, hasOlder]);

    // Record what the user has now seen: the newest turn, while the page is visible.
    let newest: number | null = null;
    for (const turn of turns) {
        const time = turnTime(turn);
        if (time != null && (newest == null || time > newest)) newest = time;
    }
    useEffect(() => {
        if (!chatKey || !ready || newest == null) return;
        const mark = () => { if (document.visibilityState !== 'hidden') writeLastRead(chatKey, newest!); };
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') return;
            const lastRead = readLastRead(chatKey);
            if (lastRead != null && newest! > lastRead) {
                // Messages came while the page was hidden: they are what is new now.
                lastReadRef.current = { chatKey, value: lastRead };
                setFrozen(null);
            }
            mark();
        };
        mark();
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [chatKey, ready, newest]);

    return frozen && frozen.chatKey === chatKey ? frozen : null;
}

export function UnreadDivider() {
    return <WavyDivider label={tr('chat.new2')} tone="new" testId="unread-divider" />;
}
