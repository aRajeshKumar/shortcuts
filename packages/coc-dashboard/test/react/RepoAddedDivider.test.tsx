import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ConversationTurnBubble } from '../../src/react/features/chat/conversation/ConversationTurnBubble';
import { addedRepoName, isAddSandboxRepoToolName } from '../../src/react/features/chat/conversation/tool-calls/RepoAddedDivider';
import type { ClientConversationTurn } from '../../src/react/types/dashboard';

vi.mock('../../src/react/hooks/preferences/useDisplaySettings', () => ({ useDisplaySettings: () => ({}) }));
vi.mock('../../src/react/shared/MarkdownView', () => ({
    MarkdownView: ({ html }: { html: string }) => <div data-testid="markdown-view" dangerouslySetInnerHTML={{ __html: html }} />,
}));

afterEach(() => cleanup());

function addCall(id: string, repo: string, extra: Record<string, unknown> = {}) {
    const result = JSON.stringify({ name: repo, path: `/sb/${repo}`, added: true, readOnly: false });
    return [
        { type: 'tool-start', timestamp: `${id}-s`, toolCall: { id, toolName: 'add_sandbox_repo', args: { repo }, status: 'running' } },
        { type: 'tool-complete', timestamp: `${id}-c`, toolCall: { id, toolName: 'add_sandbox_repo', args: { repo }, status: 'completed', result, ...extra } },
    ];
}

const turn = (timeline: unknown[]): ClientConversationTurn =>
    ({ role: 'assistant', content: '', timestamp: '2026-12-02T00:00:00Z', streaming: false, timeline: timeline as any });

describe('add_sandbox_repo separator', () => {
    it('names the repo only once the call succeeded', () => {
        const base = { id: 'a', toolName: 'mcp__coc__add_sandbox_repo' };
        expect(isAddSandboxRepoToolName(base.toolName)).toBe(true);
        expect(addedRepoName({ ...base, status: 'completed', result: '{"name":"coc-ios","added":true}' })).toBe('coc-ios');
        expect(addedRepoName({ ...base, status: 'running' })).toBeNull();
        // A repo already in the sandbox changes nothing: no "Added" separator.
        expect(addedRepoName({ ...base, status: 'completed', result: '{"name":"coc-ios","added":false}' })).toBeNull();
        expect(addedRepoName({ ...base, status: 'completed', result: '{"error":"nope"}' })).toBeNull();
    });

    it('renders one separator for repos added back to back', () => {
        const { getAllByTestId, container } = render(<ConversationTurnBubble turn={turn([...addCall('r1', 'coc-ios'), ...addCall('r2', 'coc-android')])} />);
        const dividers = getAllByTestId('repo-added-divider');
        expect(dividers).toHaveLength(1);
        expect(dividers[0].textContent).toBe('Added coc-ios and coc-android to this thread');
        expect(dividers[0].querySelectorAll('code')).toHaveLength(2);
        expect(container.querySelector('.tool-call-card, .tool-call-header')).toBeNull();
    });

    it('keeps the tool card when the call failed', () => {
        const { queryByTestId } = render(<ConversationTurnBubble turn={turn(addCall('r1', 'coc-ios', { status: 'failed', error: 'no access', result: undefined }))} />);
        expect(queryByTestId('repo-added-divider')).toBeNull();
    });
});
