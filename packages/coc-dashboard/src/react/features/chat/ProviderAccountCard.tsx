/**
 * ProviderAccountCard: a chat that waits because its AI provider has another account than the user's chats use, or
 * none. The server keeps the message, and goes on by itself once the account is right again.
 */

import { useMemo, useState } from 'react';
import { Button } from '../../ui';
import type { CocClient } from '../../api/coc-client';
import { ProviderSignInPanel } from '../../admin/ProviderSignInPanel';
import '../../admin/admin-redesign.css';
import type { ProviderAccountApproval } from './hooks/useChatSSE';
import { tr } from '../../../i18n';

export interface ProviderAccountCardProps {
    approval: ProviderAccountApproval;
    /** Of the chat's own server, which signs in. */
    client: CocClient;
    disabled: boolean;
    error: string;
    onAnswer: (value: 'approve-once' | 'approve-session' | 'deny') => void;
}

export function ProviderAccountCard({ approval, client, disabled, error, onAnswer }: ProviderAccountCardProps) {
    const { provider, name, used, source, wanted, computer } = approval;
    const [signing, setSigning] = useState(false);
    const server = useMemo(() => ({ client, label: computer }), [client, computer]);
    const title = used && wanted ? tr('chat.providerUsesAnotherAccount', { name, account: used, computer })
        : used || wanted ? tr('chat.providerIsSignedOut', { name, computer })
            : tr('chat.providerNotSignedIn', { name, computer });
    return (
        <div
            className="mx-2 my-3 rounded-lg border border-[#d4d4d4] bg-white p-3 text-[13px] text-ink shadow-sm dark:border-[#3e3e3e] dark:bg-panel-dark dark:text-[#e0e0e0]"
            data-testid="provider-account-card"
        >
            <p className="font-semibold [overflow-wrap:anywhere]">{title}</p>
            {wanted && <p className="mt-1 [overflow-wrap:anywhere]">{tr('chat.yourChatsUseAccount', { account: wanted })}</p>}
            {used && source === 'gh-cli' && <p className="mt-1 [overflow-wrap:anywhere]">{tr('chat.accountIsFromGitHubCli', { account: used })}</p>}
            <p className="mt-1 text-xs text-[#717171] dark:text-ink-dark-muted">{tr('chat.messageKeptUntilSettled')}</p>
            {error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
            {signing ? (
                <div className="admin-redesign provider-account-sign-in mt-3">
                    {/* Once it is done the server goes on with the chat, or asks again when it is another account. */}
                    <ProviderSignInPanel provider={provider} name={name} server={server} account={wanted ?? ''} onDone={() => undefined} onClose={() => setSigning(false)} />
                </div>
            ) : (
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onAnswer('deny')} title={tr('chat.stopWithoutSending')} data-testid="provider-account-stop">{tr('chat.stop')}</Button>
                    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onAnswer('approve-once')} title={tr('chat.checkAccountAgain')} data-testid="provider-account-check">{tr('chat.checkAgain')}</Button>
                    {used && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onAnswer('approve-session')} title={tr('chat.allChatsUseItFromNowOn')} data-testid="provider-account-use">{tr('chat.useAccount', { account: used })}</Button>}
                    <Button size="sm" disabled={disabled} onClick={() => setSigning(true)} data-testid="provider-account-sign-in">
                        {wanted ? tr('chat.signInAs', { account: wanted }) : tr('projects.signIn')}
                    </Button>
                </div>
            )}
        </div>
    );
}
