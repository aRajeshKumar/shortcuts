/**
 * "↑ 3 new messages": a chat opens at its newest message, and this pill goes up to the "New" divider when the unread
 * messages start above the view. It goes away for good once the user has seen where they start.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Spinner } from '../../../ui';
import type { ClientConversationTurn } from '../../../types/dashboard';
import { isBottomPinned } from '../hooks/useStickToBottom';
import { emptyReplyDisplay } from './emptyReply';
import { relayItemsFromTurn } from './relayMessages';
import { UpPill, scrollBelowPill, topInView } from './PreviousMessageButton';
import type { UnreadMark } from './UnreadDivider';
import { tr } from '../../../../i18n';

/** How long the divider stays in view at the end of a chat, whose content still grows, before it counts as seen. */
const SEEN_AFTER_MS = 1000;

function dividerIn(scroller: HTMLElement): HTMLElement | null {
    return scroller.querySelector<HTMLElement>('[data-testid="unread-divider"]');
}

/** The loaded messages that were unread, without the ones the user typed. `turns` must be in display order. */
export function countUnread(turns: readonly ClientConversationTurn[], mark: UnreadMark | null): number {
    if (!mark || mark.lastTurnIndex == null || (mark.turnIndex == null && mark.startsBefore == null)) return 0;
    const shown = turns.filter(turn => !turn.deletedAt && !turn.archived);
    return shown.filter((turn, i) => turn.turnIndex != null
        && turn.turnIndex >= (mark.turnIndex ?? 0) && turn.turnIndex <= mark.lastTurnIndex!
        && (turn.role !== 'user' || relayItemsFromTurn(turn).length > 0)
        && emptyReplyDisplay(shown, i) !== 'hide').length;
}

/** Whether the unread messages start above the view and are still unseen, and how to go there. */
export function useNewMessagesJump({ scrollRef, mark, firstTurnIndex, loadOlder }: {
    scrollRef: RefObject<HTMLElement | null>;
    mark: UnreadMark | null;
    /** The oldest loaded turn: it changes when a page of older messages goes in above. */
    firstTurnIndex?: number;
    loadOlder?: () => Promise<boolean>;
}): { above: boolean; loading: boolean; jump: () => void } {
    const [above, setAbove] = useState(false);
    const [seenKey, setSeenKey] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const jumping = useRef(false);
    const active = !!mark && mark.key !== seenKey && (mark.turnIndex != null || mark.startsBefore != null);
    const markKey = mark?.key;
    const startsBefore = mark?.startsBefore ?? null;

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller || !active) {
            setAbove(false);
            return;
        }
        let seenTimer: ReturnType<typeof setTimeout> | undefined;
        const check = () => {
            const divider = dividerIn(scroller);
            const top = divider ? topInView(scroller, divider) : 0;
            const isAbove = startsBefore != null || (!!divider && top + divider.offsetHeight <= 0);
            setAbove(isAbove);
            const inView = !!divider && !isAbove && top < scroller.clientHeight;
            if (!inView) {
                clearTimeout(seenTimer);
                seenTimer = undefined;
            } else if (!isBottomPinned(scroller)) {
                setSeenKey(markKey!);
            } else {
                seenTimer ??= setTimeout(() => setSeenKey(markKey!), SEEN_AFTER_MS);
            }
        };
        check();
        scroller.addEventListener('scroll', check, { passive: true });
        return () => {
            clearTimeout(seenTimer);
            scroller.removeEventListener('scroll', check);
        };
    }, [scrollRef, active, markKey, startsBefore, firstTurnIndex]);

    const jump = useCallback(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        jumping.current = true;
        if (startsBefore != null) {
            // The page that just went in may hold the divider: its mark comes next.
            if (startsBefore !== firstTurnIndex || !loadOlder) return;
            setLoading(true);
            void loadOlder().then(loaded => {
                if (loaded) return;
                jumping.current = false;
                setLoading(false);
            });
            return;
        }
        setLoading(false);
        const divider = dividerIn(scroller);
        if (divider) scrollBelowPill(scroller, divider);
    }, [scrollRef, startsBefore, firstTurnIndex, loadOlder]);

    // Older messages went in above: load on, or carry on to the divider, which that also interrupts.
    const jumpRef = useRef(jump);
    jumpRef.current = jump;
    useEffect(() => {
        if (jumping.current) jumpRef.current();
    }, [firstTurnIndex, startsBefore]);

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const stop = () => {
            jumping.current = false;
            setLoading(false);
        };
        const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        const onScrollEnd = () => {
            const divider = dividerIn(scroller);
            const top = divider && topInView(scroller, divider);
            if (top != null && top >= 0 && top < scroller.clientHeight) jumping.current = false;
        };
        for (const name of inputs) scroller.addEventListener(name, stop, { passive: true });
        scroller.addEventListener('scrollend', onScrollEnd);
        return () => {
            for (const name of inputs) scroller.removeEventListener(name, stop);
            scroller.removeEventListener('scrollend', onScrollEnd);
        };
    }, [scrollRef]);

    return { above: above && active, loading, jump };
}

export function NewMessagesButton({ shown, count, more, loading, onClick }: {
    shown: boolean;
    count: number;
    /** There are more unread messages than the ones loaded. */
    more: boolean;
    loading: boolean;
    onClick: () => void;
}) {
    return (
        <UpPill testId="new-messages-btn" shown={shown} className="bg-accent text-white hover:bg-accent-strong"
            icon={loading ? <Spinner size="sm" className="!h-[14px] !w-[14px]" /> : undefined} onClick={onClick}>
            {more ? tr('chat.countOrMoreNewMessages', { count }) : tr('chat.countNewMessages', { count })}
        </UpPill>
    );
}
