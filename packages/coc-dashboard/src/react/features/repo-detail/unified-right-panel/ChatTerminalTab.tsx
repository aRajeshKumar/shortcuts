/** The `coc://chat-terminal` page: a chat's agent in its own terminal, on the chat's session. */

import { useState } from 'react';
import { TerminalPanel } from '../../terminal/TerminalPanel';
import { isChatAgentTerminalEnabled } from '../../../utils/config';
import { useChatAutomationChat } from './chatAutomationChats';
import type { ChatAutomationOwner } from './chatAutomationModel';
import type { CocPage } from './unifiedPanelAddresses';
import { useUnifiedPanelState } from './unifiedPanelStore';
import { moveChatTerminal } from './unifiedPanelTabsModel';
import { useServerSettings, type ServerSettings } from './useServerSettings';
import { tr } from '../../../../i18n';

const TERMINALS_ON: ServerSettings<boolean> = {
    own: () => isChatAgentTerminalEnabled(),
    of: features => features?.terminalEnabled !== false && features?.chatAgentTerminalEnabled === true,
};

const PROVIDERS = ['codex', 'copilot', 'claude'];

/** Whether the agent of the chat on screen can be opened in its own terminal. */
export function useChatTerminalAvailable(owner: ChatAutomationOwner | null, provider: string | undefined): boolean {
    const asked = owner !== null && provider !== undefined && PROVIDERS.includes(provider);
    return useServerSettings(asked ? owner.ownerRoutingRef ?? owner.ownerWorkspaceId : undefined, TERMINALS_ON) === true;
}

interface ChatTerminalTabProps {
    page: Extract<CocPage, { kind: 'chat-terminal' }>;
    active: boolean;
}

export function ChatTerminalTab({ page, active }: ChatTerminalTabProps) {
    const chat = useChatAutomationChat(page.scopeWorkspaceId, page.chatId);
    return chat && <ChatTerminal key={chat.processId} processId={chat.processId} page={page} active={active} />;
}

function ChatTerminal({ page, active, processId }: ChatTerminalTabProps & { processId: string }) {
    const [run, setRun] = useState(1);
    const [startedRun, setStartedRun] = useState(0);
    const [endedRun, setEndedRun] = useState(0);
    const [, setPanel] = useUnifiedPanelState(page.scopeWorkspaceId);
    const ended = endedRun === run;
    const reopen = () => setRun(run + 1);
    // `/new` in the terminal: follow it to the new chat.
    const goTo = (chatId: string) => {
        setPanel(panel => moveChatTerminal(panel, page.chatId, chatId));
        if (active) location.hash = `#repos/${encodeURIComponent(page.scopeWorkspaceId)}/activity/${encodeURIComponent(chatId)}`;
    };
    return (
        <div className="flex h-full min-h-0 flex-col" data-testid="chat-terminal">
            <div className="relative min-h-0 flex-1">
                <TerminalPanel
                    key={run}
                    sessionId={`chat-${processId}`}
                    workspaceId={page.ownerWorkspaceId}
                    routingRef={page.ownerRoutingRef}
                    agentChatId={processId}
                    isActive={active}
                    focusRequest={run}
                    readOnly={ended}
                    onRestart={reopen}
                    onServerSessionCreated={() => setStartedRun(run)}
                    onExit={() => setEndedRun(run)}
                    onOpenFailed={() => setEndedRun(run)}
                    onChatChange={goTo}
                />
                {startedRun !== run && !ended && (
                    <div className="absolute inset-x-0 top-0 p-3 text-xs text-gray-500 dark:text-gray-400">
                        {tr('terminal.startingAgent')}
                    </div>
                )}
            </div>
            {ended && (
                <div className="flex justify-center border-t border-gray-200 p-2 dark:border-gray-700">
                    <button
                        type="button"
                        className="rounded px-3 py-1 text-xs text-blue-600 hover:bg-gray-100 dark:text-blue-400 dark:hover:bg-gray-700"
                        onClick={reopen}
                    >
                        {tr('terminal.openAgain')}
                    </button>
                </div>
            )}
        </div>
    );
}
