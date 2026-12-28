/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalPanelProps } from '../../../src/react/features/terminal/TerminalPanel';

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
afterEach(cleanup);

describe('a chat\'s own terminal', () => {
    it('opens from the menu of a Codex chat, on that chat', async () => {
        publish('one', 'codex');
        publish('two', 'codex');
        const view = render(panel('one'));
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        expect(screen.getByTestId('agent-terminal')).toHaveTextContent(/^process-one$/);
        expect(terminals.shown[0]).toMatchObject({ workspaceId: WS });
        // Again shows the same one.
        await openMenu();
        await userEvent.click(screen.getByTestId('unified-panel-open-chat-terminal'));
        expect(terminals.shown).toHaveLength(1);

        view.rerender(panel('two'));
        expect(screen.queryByText('process-one')).not.toBeInTheDocument();
        expect(screen.queryByText('process-two')).not.toBeInTheDocument();
    });

    it.each([
        ['a chat of another agent', 'claude', {}],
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
