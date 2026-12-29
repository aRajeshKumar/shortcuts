import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';

const { getSelectionMock } = vi.hoisted(() => ({ getSelectionMock: vi.fn() }));

vi.mock('../../../src/react/features/chat/quick-ask/quick-ask-selection', () => ({
    getQuickAskSelection: getSelectionMock,
    deriveContext: () => ({ contextBefore: '', contextAfter: '' }),
    isSelectableText: () => true,
    MIN_SELECTION_CHARS: 2,
    CONTEXT_CHARS: 80,
}));

import { QuickAskTurnLayer } from '../../../src/react/features/chat/quick-ask/QuickAskTurnLayer';
import type { QuickAskSelection } from '../../../src/react/features/chat/quick-ask/types';
import { applyRuntimeConfigPatch } from '../../../src/react/utils/config';

const SELECTION: QuickAskSelection = {
    turnIndex: 3,
    selectedText: 'Two more PRs are in CI.',
    contextBefore: '',
    contextAfter: '',
    rect: { top: 200, left: 120, bottom: 220, right: 260 },
};

type ReplyFn = (selectedText: string, autoDictate: boolean) => void;

function Harness({ onReply, askEnabled, onAttachContext }: { onReply?: ReplyFn; askEnabled?: boolean; onAttachContext?: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    return (
        <div>
            <div ref={ref}>Two more PRs are in CI.</div>
            <QuickAskTurnLayer
                containerRef={ref as unknown as React.RefObject<HTMLElement | null>}
                turnIndex={3}
                notes={[]}
                onAsk={() => {}}
                onRetry={() => {}}
                onDelete={() => {}}
                onCopy={() => {}}
                onReply={onReply}
                askEnabled={askEnabled}
                onAttachContext={onAttachContext}
            />
        </div>
    );
}

async function raisePill() {
    fireEvent.mouseUp(document);
    await waitFor(() => expect(screen.getByTestId('quick-ask-pill-container')).toBeInTheDocument());
}

beforeEach(() => {
    (window as any).__DASHBOARD_CONFIG__ = { apiBasePath: '/api', wsPath: '/ws' };
    getSelectionMock.mockReset();
    getSelectionMock.mockReturnValue(SELECTION);
});

afterEach(() => {
    applyRuntimeConfigPatch({ voiceDictationEnabled: false });
    vi.restoreAllMocks();
});

describe('QuickAskTurnLayer — ↩ Reply', () => {
    it('shows Reply first in the pill only when onReply is supplied', async () => {
        const { unmount } = render(<Harness />);
        await raisePill();
        expect(screen.queryByTestId('quick-reply-pill')).toBeNull();
        unmount();

        render(<Harness onReply={vi.fn()} onAttachContext={vi.fn()} />);
        await raisePill();
        const buttons = screen.getByTestId('quick-ask-pill-container').querySelectorAll('button');
        expect(Array.from(buttons).map(b => b.dataset.testid)).toEqual(['quick-reply-pill', 'quick-ask-pill', 'quick-ask-attach-pill']);
    });

    it('passes the selected quote to the composer instead of opening a reply popover', async () => {
        const onReply = vi.fn();
        render(<Harness onReply={onReply} />);
        await raisePill();
        fireEvent.click(screen.getByTestId('quick-reply-pill'));

        expect(screen.queryByTestId('quick-ask-pill-container')).toBeNull();
        expect(onReply).toHaveBeenCalledWith('Two more PRs are in CI.', false);
        expect(screen.queryByTestId('quick-reply-popover')).toBeNull();
    });

    it('shows the mic only when voice dictation is enabled', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: false });
        const { unmount } = render(<Harness onReply={vi.fn()} />);
        await raisePill();
        expect(screen.queryByTestId('quick-reply-voice-pill')).toBeNull();
        unmount();

        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        render(<Harness onReply={vi.fn()} />);
        await raisePill();
        expect(screen.getByTestId('quick-reply-voice-pill')).toBeInTheDocument();
    });

    it('the pill mic asks the composer to start dictation with the quote', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        const onReply = vi.fn();
        render(<Harness onReply={onReply} />);
        await raisePill();
        fireEvent.click(screen.getByTestId('quick-reply-voice-pill'));

        expect(onReply).toHaveBeenCalledWith('Two more PRs are in CI.', true);
        expect(screen.queryByTestId('quick-reply-popover')).toBeNull();
    });
});
