import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { usePhonePanelSwipe } from '../../../../src/react/features/projects-shell/usePhonePanelSwipe';

vi.mock('../../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: true }),
}));

function Fixture({ enabled, attach = true }: { enabled: boolean; attach?: boolean }) {
    const swipe = usePhonePanelSwipe(enabled, false, () => {}, () => {});
    return <div>
        <div data-testid="chat" ref={attach ? swipe.setChat : undefined} {...swipe.chatSwipe} />
        <div data-testid="panel" ref={attach ? swipe.setPanel : undefined} />
    </div>;
}

describe('phone panel ref cleanup', () => {
    afterEach(() => vi.useRealTimers());

    it.each([true, false])('clears a closed phone panel when disabled (detach=%s)', detach => {
        const view = render(<Fixture enabled />);
        const panel = screen.getByTestId('panel');
        expect(panel.inert).toBe(true);
        view.rerender(<Fixture enabled={false} attach={!detach} />);
        expect(screen.getByTestId('panel')).toBe(panel);
        expect(panel.inert).toBe(false);
        expect(panel.style.transform).toBe('');
        expect(panel.style.transition).toBe('');
    });

    it.each([true, false])('clears both columns during a drag when disabled (detach=%s)', detach => {
        vi.useFakeTimers();
        const view = render(<Fixture enabled />);
        const chat = screen.getByTestId('chat');
        const panel = screen.getByTestId('panel');
        fireEvent.touchStart(chat, { touches: [{ clientX: 300, clientY: 300 }] });
        fireEvent.touchMove(chat, { touches: [{ clientX: 200, clientY: 300 }] });
        fireEvent.touchCancel(chat);
        expect(chat.style.transform).not.toBe('');
        expect(panel.style.transition).toContain('180ms');
        view.rerender(<Fixture enabled={false} attach={!detach} />);
        expect(panel.inert).toBe(false);
        for (const element of [panel, chat]) {
            expect(element.style.transform).toBe('');
            expect(element.style.transition).toBe('');
        }
    });
});
