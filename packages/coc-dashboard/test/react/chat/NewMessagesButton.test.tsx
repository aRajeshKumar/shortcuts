/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewMessagesButton, countUnread, useNewMessagesJump } from '../../../src/react/features/chat/conversation/NewMessagesButton';
import type { UnreadMark } from '../../../src/react/features/chat/conversation/UnreadDivider';
import type { ClientConversationTurn } from '../../../src/react/types/dashboard';

const mark = (over: Partial<UnreadMark> = {}): UnreadMark => ({ key: 'k', turnIndex: 5, lastTurnIndex: 9, startsBefore: null, ...over });

/** Where the "New" divider is in the transcript; the view is 600 high. */
const DIVIDER_TOP = 1000;
let scrollTo: ReturnType<typeof vi.fn>;

interface Props { mark: UnreadMark; first?: number; loadOlder?: () => Promise<boolean> }

function setup(initial: Props, scrollTop = 3000) {
    const scrollRef = createRef<HTMLDivElement>();
    function View(props: Props) {
        const jump = useNewMessagesJump({ scrollRef, mark: props.mark, firstTurnIndex: props.first ?? 0, loadOlder: props.loadOlder });
        return (
            <>
                <div ref={node => {
                    (scrollRef as { current: HTMLDivElement | null }).current = node;
                    if (!node || node.dataset.ready) return;
                    node.dataset.ready = 'yes';
                    Object.defineProperty(node, 'clientHeight', { value: 600 });
                    node.scrollTop = scrollTop;
                    node.scrollTo = scrollTo as unknown as typeof node.scrollTo;
                }}>
                    {props.mark.turnIndex != null && <div data-testid="unread-divider" />}
                </div>
                <NewMessagesButton shown={jump.above} count={3} more={props.mark.startsBefore != null} loading={jump.loading} onClick={jump.jump} />
            </>
        );
    }
    const { rerender } = render(<View {...initial} />);
    const scroller = scrollRef.current!;
    return {
        scroller,
        moveTo: (top: number) => act(() => { scroller.scrollTop = top; fireEvent.scroll(scroller); }),
        show: (props: Props) => rerender(<View {...props} />),
    };
}

const button = () => screen.getByTestId('new-messages-btn');
const isShown = () => !button().className.includes('invisible');

describe('new messages button', () => {
    beforeEach(() => {
        scrollTo = vi.fn();
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const top = this.dataset.testid === 'unread-divider' ? DIVIDER_TOP - (this.parentElement?.scrollTop ?? 0) : 0;
            return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) };
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it('shows while the unread messages start above the view, and goes to the divider', () => {
        setup({ mark: mark() });
        expect(isShown()).toBe(true);
        expect(button().textContent).toBe('3 new messages');
        fireEvent.click(button());
        expect(scrollTo.mock.calls.map(([options]) => options.top)).toEqual([DIVIDER_TOP - 48]);
    });

    it('stays away once the divider was in view, until there is a new mark', () => {
        const { moveTo, show } = setup({ mark: mark() });
        moveTo(800);
        expect(isShown()).toBe(false);
        moveTo(3000);
        expect(isShown()).toBe(false);
        show({ mark: mark({ key: 'k2' }) });
        expect(isShown()).toBe(true);
    });

    it('is hidden when the unread messages start in view or nothing is unread', () => {
        const { show } = setup({ mark: mark() }, 800);
        expect(isShown()).toBe(false);
        show({ mark: mark({ key: 'k2', turnIndex: null }) });
        expect(isShown()).toBe(false);
    });

    it('loads older messages until the divider is there, then goes to it', async () => {
        const loadOlder = vi.fn(async () => true);
        const { show } = setup({ mark: mark({ turnIndex: null, startsBefore: 60 }), first: 60, loadOlder });
        expect(button().textContent).toBe('3+ new messages');
        await act(async () => { fireEvent.click(button()); });
        expect(loadOlder).toHaveBeenCalledTimes(1);
        // The page is in, its mark is not: no second load yet.
        show({ mark: mark({ turnIndex: null, startsBefore: 60 }), first: 30, loadOlder });
        expect(loadOlder).toHaveBeenCalledTimes(1);
        await act(async () => { show({ mark: mark({ turnIndex: null, startsBefore: 30 }), first: 30, loadOlder }); });
        expect(loadOlder).toHaveBeenCalledTimes(2);
        show({ mark: mark(), first: 0, loadOlder });
        expect(loadOlder).toHaveBeenCalledTimes(2);
        expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it('stops loading when the user scrolls or a page fails', async () => {
        const failing = vi.fn(async () => false);
        const older = mark({ turnIndex: null, startsBefore: 60 });
        const { scroller, show } = setup({ mark: older, first: 60, loadOlder: failing });
        await act(async () => { fireEvent.click(button()); });
        show({ mark: mark(), first: 0 });
        expect(scrollTo).not.toHaveBeenCalled();
        show({ mark: older, first: 60, loadOlder: async () => true });
        await act(async () => { fireEvent.click(button()); });
        fireEvent.wheel(scroller);
        show({ mark: mark(), first: 0 });
        expect(scrollTo).not.toHaveBeenCalled();
    });
});

describe('countUnread', () => {
    const turn = (turnIndex: number, over: Partial<ClientConversationTurn> = {}): ClientConversationTurn =>
        ({ role: 'assistant', content: `reply ${turnIndex}`, turnIndex, timeline: [], ...over });

    it('counts what arrived from the divider to the newest message at opening', () => {
        const turns = [turn(4), turn(5), turn(6), turn(9), turn(10)];
        expect(countUnread(turns, mark())).toBe(3);
        expect(countUnread(turns, mark({ turnIndex: null }))).toBe(0);
        expect(countUnread(turns, null)).toBe(0);
        expect(countUnread(turns, mark({ turnIndex: null, startsBefore: 4 }))).toBe(4);
    });

    it('leaves out typed, deleted and archived messages, and keeps ones from other chats', () => {
        const turns = [
            turn(5, { role: 'user', content: 'typed on the phone' }),
            turn(6),
            turn(7, { deletedAt: '2026-12-28T10:00:00Z' }),
            turn(8, { archived: true }),
            turn(9, { role: 'user', content: 'from a thread', turnSource: { source: 'chat', chatId: 'c1', title: 'Thread' } } as Partial<ClientConversationTurn>),
        ];
        expect(countUnread(turns, mark())).toBe(2);
    });
});
