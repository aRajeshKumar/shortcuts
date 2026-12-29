// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePhoneScrollKeyboardDismiss } from '../../../src/react/features/chat/hooks/usePhoneScrollKeyboardDismiss';

let mobile = true;
vi.mock('../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: mobile }),
}));

function Chat() {
    const handlers = usePhoneScrollKeyboardDismiss();
    return <>
        <textarea aria-label="composer" />
        <div data-testid="conversation" {...handlers}>
            <div data-testid="message">Message</div>
            <input aria-label="inline editor" />
        </div>
    </>;
}

afterEach(() => { cleanup(); mobile = true; });

function move(target: HTMLElement, x: number, y: number) {
    fireEvent.touchMove(target, { touches: [{ clientX: x, clientY: y }] });
}

function start(target: HTMLElement) {
    fireEvent.touchStart(target, { touches: [{ clientX: 100, clientY: 100 }] });
}

describe('phone conversation keyboard dismissal', () => {
    it('dismisses the focused composer when a touch actually scrolls the conversation', () => {
        render(<Chat />);
        const composer = screen.getByLabelText('composer');
        const conversation = screen.getByTestId('conversation');
        composer.focus();
        start(screen.getByTestId('message'));
        move(conversation, 101, 125);
        expect(document.activeElement).toBe(composer);
        fireEvent.scroll(conversation);
        expect(document.activeElement).not.toBe(composer);
    });

    it('keeps focus for horizontal swipes, programmatic scrolls, and cancelled touches', () => {
        render(<Chat />);
        const composer = screen.getByLabelText('composer');
        const conversation = screen.getByTestId('conversation');
        composer.focus();
        fireEvent.scroll(conversation);
        start(conversation);
        move(conversation, 130, 102);
        fireEvent.scroll(conversation);
        expect(document.activeElement).toBe(composer);
        fireEvent.touchEnd(conversation);
        start(conversation);
        move(conversation, 100, 130);
        fireEvent.touchCancel(conversation);
        fireEvent.scroll(conversation);
        expect(document.activeElement).toBe(composer);
    });

    it('does not blur an editor focused after the gesture began', () => {
        render(<Chat />);
        const composer = screen.getByLabelText('composer');
        const editor = screen.getByLabelText('inline editor');
        const conversation = screen.getByTestId('conversation');
        composer.focus();
        start(conversation);
        move(conversation, 100, 130);
        editor.focus();
        fireEvent.scroll(conversation);
        expect(document.activeElement).toBe(editor);
    });

    it('does not dismiss on desktop, or when dragging an inline editor', () => {
        mobile = false;
        const { rerender } = render(<Chat />);
        const composer = screen.getByLabelText('composer');
        const conversation = screen.getByTestId('conversation');
        composer.focus();
        start(conversation);
        move(conversation, 100, 130);
        fireEvent.scroll(conversation);
        expect(document.activeElement).toBe(composer);
        mobile = true;
        rerender(<Chat />);
        const editor = screen.getByLabelText('inline editor');
        editor.focus();
        start(editor);
        move(editor, 100, 130);
        fireEvent.scroll(conversation);
        expect(document.activeElement).toBe(editor);
    });
});
