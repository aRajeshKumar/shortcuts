/** The `coc://chat-terminal` page: a chat's agent in its own terminal, on the chat's session. */

import { useState } from 'react';
import { TerminalPanel } from '../../terminal/TerminalPanel';
import { isChatAgentTerminalEnabled } from '../../../utils/config';
import { useChatAutomationChat } from './chatAutomationChats';
import type { ChatAutomationOwner } from './chatAutomationModel';
import type { CocPage } from './unifiedPanelAddresses';
import { useServerSettings, type ServerSettings } from './useServerSettings';
import { tr } from '../../../../i18n';

const TERMINALS_ON: ServerSettings<boolean> = {
    own: () => isChatAgentTerminalEnabled(),
    of: features => features?.terminalEnabled !== false && features?.chatAgentTerminalEnabled === true,
};

/** Whether the agent of the chat on screen can be opened in its own terminal. */
export function useChatTerminalAvailable(owner: ChatAutomationOwner | null, provider: string | undefined): boolean {
    const asked = owner !== null && provider === 'codex';
    return useServerSettings(asked ? owner.ownerRoutingRef ?? owner.ownerWorkspaceId : undefined, TERMINALS_ON) === true;
}

export function ChatTerminalTab({ page, active }: { page: Extract<CocPage, { kind: 'chat-terminal' }>; active: boolean }) {
    const chat = useChatAutomationChat(page.scopeWorkspaceId, page.chatId);
    const [run, setRun] = useState(1);
    const [endedRun, setEndedRun] = useState(0);
    if (chat === null) return null;
    const ended = endedRun === run;
    const reopen = () => setRun(run + 1);
    return (
        <div className="flex h-full min-h-0 flex-col" data-testid="chat-terminal">
            <div className="min-h-0 flex-1">
                <TerminalPanel
                    key={run}
                    sessionId={`chat-${chat.processId}`}
                    workspaceId={page.ownerWorkspaceId}
                    routingRef={page.ownerRoutingRef}
                    agentChatId={chat.processId}
                    isActive={active}
                    focusRequest={run}
                    readOnly={ended}
                    onRestart={reopen}
                    onExit={() => setEndedRun(run)}
                    onOpenFailed={() => setEndedRun(run)}
                />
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
