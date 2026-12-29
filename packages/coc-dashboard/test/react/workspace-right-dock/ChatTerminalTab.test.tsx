/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalPanelProps } from '../../../src/react/features/terminal/TerminalPanel';
import type { TerminalSessionInfo } from '../../../src/react/features/terminal/hooks/useTerminalWebSocket';

const terminals = vi.hoisted(() => ({ shown: [] as TerminalPanelProps[] }));
vi.mock('../../../src/react/features/terminal/TerminalPanel', async () => {
    const { useEffect } = await import('react');
    return {
        TerminalPanel: (props: TerminalPanelProps) => {
            useEffect(() => { terminals.shown.push(props); }, []);
            return <div data-testid="agent-terminal">{props.agentChatId}{props.readOnly ? ' ended' : ''}</div>;
        },
    };
});
vi.mock('../../../src/react/features/repo-detail/explorer/ExplorerPanel', () => ({ ExplorerPanel: () => null }));
vi.mock('../../../src/react/features/repo-detail/unified-right-panel/useChatAutomation', async importOriginal => ({
    ...await importOriginal<typeof import('../../../src/react/features/repo-detail/unified-right-panel/useChatAutomation')>(),
    useChatAutomation: () => ({ groups: [], summary: { live: 0, active: 0, paused: 0 } }),
}));

import { UnifiedRightPanel } from '../../../src/react/features/repo-detail/unified-right-panel/UnifiedRightPanel';
import { clearChatAutomationChats, publishChatAutomationChat } from '../../../src/react/features/repo-detail/unified-right-panel/chatAutomationChats';
import { clearUnifiedPanelState } from '../../../src/react/features/repo-detail/unified-right-panel/unifiedPanelStore';
import { applyRuntimeConfigPatch } from '../../../src/react/utils/config';
import type { WorkspaceDockController } from '../../../src/react/features/repo-detail/useWorkspaceDock';

const WS = 'ws-terminal';
const dock = {
    isOpen: true, mode: 'explorer', target: WS, targets: [], width: 900, maxWidth: 1200, isDragging: false,
    toggleOpen: vi.fn(), selectMode: vi.fn(), setTarget: vi.fn(() => true), handleMouseDown: vi.fn(), handleTouchStart: vi.fn(),
} as WorkspaceDockController;
const panel = (chatId: string) => <UnifiedRightPanel workspaceId={WS} chatId={chatId} dock={dock} />;
const publish = (chatId: string, provider: string) =>
    publishChatAutomationChat(WS, chatId, { ownerWorkspaceId: WS, processId: `process-${chatId}`, provider });
const openMenu = () => userEvent.click(screen.getByTestId('unified-panel-open-menu'));

beforeEach(() => {
    localStorage.clear();
    clearUnifiedPanelState();
    clearChatAutomationChats();
    terminals.shown = [];
    applyRuntimeConfigPatch({ terminalEnabled: true, chatAgentTerminalEnabled: true });
});
afterEach(() => {
    cleanup();
    location.hash = '';
});

describe('a chat\'s own terminal', () => {
    it.each(['codex', 'copilot', 'claude'])('opens from the menu of a chat of %s, on that chat', async provider => {
        publish('one', provider);
        publish('two', provider);
        const view = render(panel('one'));
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        expect(screen.getByTestId('agent-terminal')).toHaveTextContent(/^process-one$/);
        expect(terminals.shown[0]).toMatchObject({ workspaceId: WS });
        // Until it is there.
        expect(screen.getByText(/^Starting the terminal/)).toBeInTheDocument();
        act(() => terminals.shown[0].onServerSessionCreated?.({} as TerminalSessionInfo));
        expect(screen.queryByText(/^Starting the terminal/)).not.toBeInTheDocument();
        // Again shows the same one.
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        expect(terminals.shown).toHaveLength(1);

        view.rerender(panel('two'));
        expect(screen.queryByText('process-one')).not.toBeInTheDocument();
        expect(screen.queryByText('process-two')).not.toBeInTheDocument();
    });

    it.each([
        ['a chat of another agent', 'opencode', {}],
        ['the setting off', 'codex', { chatAgentTerminalEnabled: false }],
        ['terminals off', 'codex', { terminalEnabled: false }],
    ])('is not offered with %s', async (_, provider, config) => {
        applyRuntimeConfigPatch(config);
        publish('one', provider);
        render(panel('one'));
        await openMenu();
        expect(screen.getByTestId('unified-panel-open-terminal')).toBeInTheDocument();
        expect(screen.queryByTestId('unified-panel-open-chat-terminal')).not.toBeInTheDocument();
    });

    it('goes along to the chat of a session begun in it', async () => {
        publish('one', 'codex');
        const view = render(panel('one'));
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        act(() => terminals.shown[0].onChatChange?.('new/one'));
        expect(location.hash).toBe(`#repos/${WS}/activity/new%2Fone`);
        expect(screen.queryByTestId('agent-terminal')).not.toBeInTheDocument();
        // Until the page has the chat, it may name another process.
        publishChatAutomationChat(WS, 'new/one', { ownerWorkspaceId: WS, processId: 'none', provider: 'codex' });
        view.rerender(panel('new/one'));
        act(() => terminals.shown.at(-1)?.onOpenFailed?.());
        expect(screen.getByTestId('agent-terminal')).toHaveTextContent('none ended');
        act(() => publish('new/one', 'codex'));
        expect(screen.getByTestId('agent-terminal')).toHaveTextContent(/^process-new\/one$/);

        // Back to the first chat, whose terminal was opened again since.
        view.rerender(panel('one'));
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        view.rerender(panel('new/one'));
        location.hash = '';
        act(() => terminals.shown.find(shown => shown.agentChatId === 'process-new/one')?.onChatChange?.('one'));
        expect(location.hash).toBe(`#repos/${WS}/activity/one`);
        view.rerender(panel('one'));
        expect(screen.getAllByTestId('agent-terminal')).toHaveLength(1);
    });

    it.each(['onExit', 'onOpenFailed'] as const)('opens again after %s', async ended => {
        publish('one', 'codex');
        render(panel('one'));
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        expect(screen.queryByText('Open again')).not.toBeInTheDocument();
        act(() => terminals.shown[0][ended]?.(0));
        expect(screen.getByTestId('agent-terminal')).toHaveTextContent('ended');
        await userEvent.click(screen.getByText('Open again'));
        expect(terminals.shown).toHaveLength(2);
        expect(screen.getByTestId('agent-terminal')).not.toHaveTextContent('ended');
        expect(screen.queryByText('Open again')).not.toBeInTheDocument();
    });
});
