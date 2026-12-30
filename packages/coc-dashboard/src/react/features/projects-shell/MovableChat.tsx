/**
 * MovableChat — a chat that can move from its place in the page into a slot elsewhere (the artifact pop-up) and back
 * without mounting again, so a half-typed message, the reading position and a streaming reply all stay.
 *
 * React renders the chat into one element of its own, and only that element moves.
 */

import { Component, createRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface MovableChatProps {
    /** Where the chat shows instead of here; null shows it here. */
    slot: HTMLElement | null;
    children: ReactNode;
}

interface ScrollPlace { element: Element; atEnd: boolean; part: number; left: number }

const FILL_CLASS = 'flex min-h-0 min-w-0 flex-1 flex-col';

/** Moving an element resets the scrolling inside it, and the new width changes its height: keep the end, or the part read. */
function readScroll(host: Element): ScrollPlace[] {
    return [...host.querySelectorAll('*')].filter(element => element.scrollTop > 0 || element.scrollLeft > 0).map(element => {
        const room = element.scrollHeight - element.clientHeight;
        return { element, atEnd: room - element.scrollTop <= 2, part: room > 0 ? element.scrollTop / room : 0, left: element.scrollLeft };
    });
}

function restoreScroll(places: readonly ScrollPlace[]): void {
    for (const { element, atEnd, part, left } of places) {
        const room = element.scrollHeight - element.clientHeight;
        element.scrollTop = atEnd ? room : part * room;
        element.scrollLeft = left;
    }
}

export class MovableChat extends Component<MovableChatProps> {
    private readonly here = createRef<HTMLDivElement>();
    private readonly host = Object.assign(document.createElement('div'), { className: FILL_CLASS });

    private place(): void {
        (this.props.slot ?? this.here.current)?.appendChild(this.host);
    }

    componentDidMount(): void {
        this.place();
    }

    getSnapshotBeforeUpdate(previous: MovableChatProps): ScrollPlace[] | null {
        return previous.slot === this.props.slot ? null : readScroll(this.host);
    }

    componentDidUpdate(_previous: MovableChatProps, _state: unknown, places: ScrollPlace[] | null): void {
        if (!places) return;
        const focused = this.host.contains(document.activeElement) ? document.activeElement : null;
        this.place();
        restoreScroll(places);
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }

    componentWillUnmount(): void {
        this.host.remove();
    }

    render(): ReactNode {
        return <div ref={this.here} className={FILL_CLASS}>{createPortal(this.props.children, this.host)}</div>;
    }
}
