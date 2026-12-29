/**
 * The header row of a thread opened in the Projects panel: one title (the
 * embedded chat hides its own header), the thread's state and pull requests,
 * the pin toggle, back, and Esc back to the list.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThreadPanelHeader, backOnEscape } from '../../../../src/react/features/projects-shell/ThreadPanelHeader';
import { ThreadOutputsBar } from '../../../../src/react/features/projects-shell/ThreadList';
import { ChatTopic } from '@plusplusoneplusplus/coc-api';

afterEach(cleanup);

function renderHeader(onBack = vi.fn(), onOpenArtifact = vi.fn()) {
    render(<ThreadPanelHeader title="Build the login form" stage="idle" href="#repos/p/chats/t1" meta={null} onBack={onBack}
        outputs={<ThreadOutputsBar item={{ id: 't1', title: 'Build the login form', subtitle: '', state: 'done', pullRequests: [{ name: 'demo-a', url: 'https://github.com/o/r/pull/12' }], artifacts: [{ id: 'a1', title: 'Login mock' }] }} onOpenArtifact={onOpenArtifact} />} />);
    return onBack;
}

describe('ThreadPanelHeader', () => {
    it('keeps the title on one line with its full text available, labeled stage, pull request and full-width link', () => {
        renderHeader();
        const title = screen.getByTestId('projects-panel-thread-title');
        expect(title.textContent).toBe('Build the login form');
        expect(title.getAttribute('title')).toBe('Build the login form');
        expect(title.className).toContain('truncate');
        expect(title.parentElement?.parentElement?.className).not.toContain('flex-wrap');
        expect(screen.getByRole('img', { name: 'Idle' }).getAttribute('title')).toBe('Idle');
        expect(screen.getByTestId('projects-thread-pr').getAttribute('href')).toBe('https://github.com/o/r/pull/12');
        expect(screen.getByTestId('projects-panel-open-full').getAttribute('href')).toBe('#repos/p/chats/t1');
    });

    it('places a validated topic icon between the separate stage dot and title', () => {
        render(<ThreadPanelHeader title="Fix the crash" topic={ChatTopic.BUG} stage="working" href="#x" meta={null} onBack={vi.fn()} />);
        const icon = screen.getByTestId('chat-title-topic-icon');
        const title = screen.getByTestId('projects-panel-thread-title');
        expect(icon.getAttribute('data-topic')).toBe('bug');
        expect(screen.getByTestId('projects-panel-thread-drag-handle').nextElementSibling).toBe(title);
        expect(screen.getByRole('img', { name: 'Working' }).nextElementSibling).toBe(icon);
    });

    it('drags the thread by its icons or the space after the title, leaving the title selectable', () => {
        render(<ThreadPanelHeader dragId="t1" title="Select me" stage="idle" href="#x" meta={null} onBack={vi.fn()} />);
        expect(screen.getByTestId('projects-panel-thread-title').closest('[draggable="true"]')).toBeNull();
        for (const testId of ['projects-panel-thread-drag-handle', 'projects-panel-thread-drag-space']) {
            const setData = vi.fn();
            fireEvent.dragStart(screen.getByTestId(testId), { dataTransfer: { setData } });
            expect(setData).toHaveBeenCalledWith('application/x-coc-project-thread', 't1');
        }
    });

    it('uses the general icon for older or unknown topic values', () => {
        render(<ThreadPanelHeader title="Older chat" topic={999 as ChatTopic} stage="idle" href="#x" meta={null} onBack={vi.fn()} />);
        expect(screen.getByTestId('chat-title-topic-icon').getAttribute('data-topic')).toBe('general');
    });

    it('gives an embedded chat a slot for its actions in the same row', () => {
        const actionsRef = vi.fn();
        render(<ThreadPanelHeader title="T" stage="idle" href="#x" meta={null} onBack={vi.fn()} actionsRef={actionsRef} />);
        const slot = screen.getByTestId('projects-panel-thread-actions');
        expect(actionsRef).toHaveBeenCalledWith(slot);
        expect(slot.parentElement?.parentElement).toBe(screen.getByTestId('projects-panel-thread-title').parentElement?.parentElement);
    });

    it('pins and unpins from the header, and shows no pin toggle without a handler', () => {
        const onTogglePin = vi.fn();
        const { rerender } = render(<ThreadPanelHeader title="T" stage="idle" href="#x" meta={null} onBack={vi.fn()} onTogglePin={onTogglePin} />);
        const pin = screen.getByTestId('projects-panel-pin');
        expect(pin.getAttribute('aria-pressed')).toBe('false');
        expect(pin.getAttribute('aria-label')).toBe('Pin thread');
        fireEvent.click(pin);
        expect(onTogglePin).toHaveBeenCalledTimes(1);
        rerender(<ThreadPanelHeader title="T" stage="idle" href="#x" meta={null} onBack={vi.fn()} pinned onTogglePin={onTogglePin} />);
        expect(screen.getByTestId('projects-panel-pin').getAttribute('aria-label')).toBe('Unpin thread');
        rerender(<ThreadPanelHeader title="T" stage="idle" href="#x" meta={null} onBack={vi.fn()} />);
        expect(screen.queryByTestId('projects-panel-pin')).toBeNull();
    });

    it('has no actions slot unless asked', () => {
        render(<ThreadPanelHeader title="T" stage="idle" href="#x" meta={null} onBack={vi.fn()} />);
        expect(screen.queryByTestId('projects-panel-thread-actions')).toBeNull();
    });

    it('labels a failed thread in its dot and tooltip', () => {
        render(<ThreadPanelHeader title="T" stage="failed" failed href="#x" meta={null} onBack={vi.fn()} />);
        expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Failed');
        expect(screen.getByRole('img').getAttribute('title')).toBe('Failed');
    });

    it('opens an artifact from the outputs bar', () => {
        const onOpenArtifact = vi.fn();
        renderHeader(vi.fn(), onOpenArtifact);
        fireEvent.click(screen.getByTestId('projects-thread-outputs-artifact'));
        expect(onOpenArtifact).toHaveBeenCalledWith({ id: 'a1', title: 'Login mock' });
    });

    it('has no outputs bar for a thread without outputs', () => {
        render(<ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done' }} onOpenArtifact={vi.fn()} />);
        expect(screen.queryByTestId('projects-thread-outputs-bar')).toBeNull();
    });

    it('keeps a lone PR as a chip and folds several into one summary button that lists them', () => {
        render(<ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done', pullRequests: [
            { name: 'a', url: 'https://github.com/o/a/pull/1', state: 'merged' },
            { name: 'b', url: 'https://github.com/o/b/pull/2', state: 'merged' },
            { name: 'b', url: 'https://github.com/o/b/pull/3', state: 'open' },
        ] }} />);
        expect(screen.queryByTestId('projects-thread-pr')).toBeNull();
        const summary = screen.getByTestId('projects-thread-pr-summary');
        expect(summary.textContent).toBe('1 open·2 merged▾');
        fireEvent.click(summary);
        const rows = screen.getAllByTestId('projects-thread-pr-summary-row');
        expect(rows.map(row => row.getAttribute('href'))).toEqual([
            'https://github.com/o/b/pull/3', 'https://github.com/o/a/pull/1', 'https://github.com/o/b/pull/2',
        ]);
        expect(rows[0].textContent).toBe('b #3');
    });

    it('keeps many artifacts on one line: what fits, then a "+N" button listing all', () => {
        const barWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return this.dataset.testid === 'projects-thread-outputs-bar' ? 400 : 0;
        });
        const pillWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
            return this.getAttribute('role') === 'listitem' ? 100 : 0;
        });
        try {
            const onOpenArtifact = vi.fn();
            const artifacts = Array.from({ length: 18 }, (_, i) => ({ id: `a${i}`, title: `Pic ${i}` }));
            render(<ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done', artifacts }} onOpenArtifact={onOpenArtifact} />);
            // 400 - 52 for "+N": three pills of 100 and gaps of 12 fit.
            expect(screen.getAllByTestId('projects-thread-outputs-artifact')).toHaveLength(3);
            expect(screen.getByTestId('projects-thread-outputs-bar').className).toContain('flex-nowrap');
            fireEvent.click(screen.getByTestId('projects-thread-outputs-more'));
            expect(screen.getByTestId('projects-thread-outputs-more').textContent).toBe('+15');
            expect(screen.getAllByTestId(/^projects-thread-artifact-a/)).toHaveLength(18);
            fireEvent.click(screen.getByTestId('projects-thread-artifact-a17'));
            expect(onOpenArtifact).toHaveBeenCalledWith(artifacts[17]);
        } finally {
            barWidth.mockRestore();
            pillWidth.mockRestore();
        }
    });

    it('shows every pill and no "+N" when they all fit', () => {
        render(<ThreadOutputsBar item={{ id: 't', title: 'T', subtitle: '', state: 'done', artifacts: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }} onOpenArtifact={vi.fn()} />);
        expect(screen.getAllByTestId('projects-thread-outputs-artifact')).toHaveLength(2);
        expect(screen.queryByTestId('projects-thread-outputs-more')).toBeNull();
    });

    it('goes back from the back button', () => {
        const onBack = renderHeader();
        fireEvent.click(screen.getByTestId('projects-panel-back'));
        expect(onBack).toHaveBeenCalledTimes(1);
    });
});

describe('backOnEscape', () => {
    function press(target: Element, key = 'Escape') {
        const onBack = vi.fn();
        const event = { key, defaultPrevented: false, target, preventDefault: vi.fn() } as any;
        backOnEscape(event, onBack);
        return onBack;
    }

    it('goes back on Esc from the transcript', () => {
        const div = document.createElement('div');
        expect(press(div)).toHaveBeenCalledTimes(1);
    });

    it('leaves Esc to a field being typed in and ignores other keys', () => {
        const editor = document.createElement('div');
        editor.setAttribute('contenteditable', 'true');
        expect(press(editor)).not.toHaveBeenCalled();
        expect(press(document.createElement('textarea'))).not.toHaveBeenCalled();
        expect(press(document.createElement('div'), 'Enter')).not.toHaveBeenCalled();
    });
});
