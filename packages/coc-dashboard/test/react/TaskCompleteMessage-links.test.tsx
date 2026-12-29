import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConversationTurnBubble } from '../../src/react/features/chat/conversation/ConversationTurnBubble';
import type { ClientConversationTurn } from '../../src/react/types/dashboard';

vi.mock('../../src/react/hooks/preferences/useDisplaySettings', () => ({
    useDisplaySettings: () => ({ toolCompactness: 0 }),
}));

function completion(summary: string) {
    return { type: 'tool-complete' as const, toolCall: {
        id: 'done', toolName: 'task_complete', args: { summary }, result: summary, status: 'completed',
    } };
}

function mount(message: string, summary = message) {
    const timeline: ClientConversationTurn['timeline'] = [
        { type: 'content', content: message },
        completion(summary),
    ];
    return render(<ConversationTurnBubble turn={{ role: 'assistant', content: '', streaming: false, timeline }} />);
}

describe('task_complete summaries with links', () => {
    it('shows matching text and a matching PR link once', async () => {
        const message = 'Pushed [PR #3265](https://github.com/plusplusoneplusplus/shortcuts/pull/3265).';
        const { container } = mount(message);

        const link = container.querySelector<HTMLAnchorElement>('a[href]')!;
        await waitFor(() => expect(link.classList.contains('coc-link-chip-pr')).toBe(true));
        expect(link.getAttribute('href')).toBe('https://github.com/plusplusoneplusplus/shortcuts/pull/3265');
        expect(container.querySelectorAll('a[href]')).toHaveLength(1);
        expect(screen.getByTestId('task-complete-message').textContent).toBe('✓Task complete');
    });

    it('shows matching text twice when the link targets differ', () => {
        const { container } = mount(
            'Pushed [the fix](https://github.com/plusplusoneplusplus/shortcuts/pull/3265).',
            'Pushed [the fix](https://github.com/plusplusoneplusplus/shortcuts/pull/3266).',
        );

        expect([...container.querySelectorAll<HTMLAnchorElement>('a[href]')].map(link => link.getAttribute('href'))).toEqual([
            'https://github.com/plusplusoneplusplus/shortcuts/pull/3265',
            'https://github.com/plusplusoneplusplus/shortcuts/pull/3266',
        ]);
        expect([...container.querySelectorAll('.markdown-body p')]
            .filter(paragraph => paragraph.textContent === 'Pushed the fix.')).toHaveLength(2);
    });

    it('shows a matching bare URL once', () => {
        const url = 'https://example.com/report';
        const { container } = mount(`Pushed ${url}.`);

        const link = container.querySelector<HTMLAnchorElement>('a[href]')!;
        expect(link.getAttribute('href')).toBe(url);
        expect(container.querySelectorAll('a[href]')).toHaveLength(1);
        expect(screen.getByTestId('task-complete-message').textContent).toBe('✓Task complete');
    });

    it('shows a matching file path link once', () => {
        const { container } = mount('Changed /workspace/packages/coc-dashboard/src/react/App.tsx:42.');

        expect(container.querySelectorAll('.file-path-link')).toHaveLength(1);
        expect(screen.getByTestId('task-complete-message').textContent).toBe('✓Task complete');
    });

    it('shows a matching list with links once', () => {
        const message = [
            '- [PR #3265](https://github.com/plusplusoneplusplus/shortcuts/pull/3265)',
            '- [PR #3266](https://github.com/plusplusoneplusplus/shortcuts/pull/3266)',
        ].join('\n');
        const { container } = mount(message);

        expect(container.querySelectorAll('ul')).toHaveLength(1);
        expect(container.querySelectorAll('li a[href]')).toHaveLength(2);
        expect(screen.getByTestId('task-complete-message').textContent).toBe('✓Task complete');
    });
});
