/** Which account each AI provider uses: its words, and the table of the user's other computers. */
import { useEffect, useState } from 'react';
import type { ProviderAccount } from '@plusplusoneplusplus/coc-api';
import type { RemoteServer } from '@plusplusoneplusplus/coc-shared/coc';
import { agentProvidersApi, type ProviderAccounts } from '../api/agentProviders';
import { getCocClientFor, getSpaCocClientErrorMessage } from '../api/cocClient';
import { PROVIDER_LABELS } from '../shared/providerVisuals';
import { fetchRemoteServers, getServerEndpoint } from '../utils/serverRegistry';
import { machineIdentityHint, machineStatusText, useAdminServer } from './adminTarget';
import { tr } from '../../i18n';

const SIGN_IN_PROVIDERS = ['copilot', 'codex', 'claude'] as const;

export const isSignedOut = (account: ProviderAccount) => !account.source && !account.error;

/** Whose account it is, or what stands in for one. */
export function accountName({ name, source, variable, error }: ProviderAccount): string {
    if (error) return tr('admin.accountUnknown');
    if (name) return name;
    switch (source) {
        case '': return tr('admin.signedOut');
        case 'sign-in': return tr('admin.signedIn');
        case 'api-key': return tr('admin.apiKey');
        case 'cloud': return tr('admin.cloudCredentials');
        case 'not-needed': return tr('admin.noAccountNeeded');
        default: return variable || tr('admin.tokenInEnvironment');
    }
}

/** Where the account comes from, when that is not the provider's own sign-in. */
export function accountOrigin({ source, variable }: ProviderAccount): string {
    if (source === 'gh-cli') return tr('admin.accountFromGitHubCli');
    if (source !== 'environment' && !variable) return '';
    return variable ? tr('admin.accountFromVariable', { variable }) : tr('admin.accountFromEnvironment');
}

/** A computer's answer; undefined while it is asked. */
type Answer = { accounts: ProviderAccounts } | { problem: string };

async function ask(server: RemoteServer): Promise<Answer> {
    const endpoint = getServerEndpoint(server);
    if (!endpoint || (server.kind !== 'url' && server.status !== 'online')) return { problem: machineStatusText(server) };
    try {
        const accounts = await agentProvidersApi(getCocClientFor(endpoint)).accounts();
        // Copilot is always on, so only a server from before accounts leaves it out.
        return accounts.copilot ? { accounts } : { problem: tr('admin.updateCoCToSeeAccounts') };
    } catch (error) {
        const down = server.status === 'offline' || server.status === 'failed';
        return { problem: down ? machineStatusText(server) : getSpaCocClientErrorMessage(error, tr('admin.offline')) };
    }
}

function AccountCell({ provider, account }: { provider: string; account: ProviderAccount | undefined }) {
    if (!account) return <td data-label={provider} className="aip-provider-meta">{tr('common.off')}</td>;
    const warn = isSignedOut(account) || account.error;
    return (
        <td data-label={provider} className={warn ? 'is-warn' : undefined} title={account.error || undefined}>
            <div>
                {accountName(account)}
                {accountOrigin(account) && <div className="aip-provider-meta">{accountOrigin(account)}</div>}
            </div>
        </td>
    );
}

/** The accounts on the computers registered with this one; nothing without any. `reload` asks them again. */
export function OtherComputerAccounts({ reload }: { reload: number }) {
    const { isRemote } = useAdminServer();
    const [servers, setServers] = useState<RemoteServer[]>([]);
    const [answers, setAnswers] = useState<Record<string, Answer>>({});
    useEffect(() => {
        // The registry is the connected server's.
        if (isRemote) return;
        let current = true;
        fetchRemoteServers().then(found => {
            if (!current) return;
            setServers(found);
            for (const server of found) {
                void ask(server).then(answer => { if (current) setAnswers(all => ({ ...all, [server.id]: answer })); });
            }
        }, () => { /* the Servers page says why */ });
        return () => { current = false; };
    }, [isRemote, reload]);
    if (servers.length === 0) return null;
    return (
        <section className="ar-card" aria-labelledby="aip-computers" data-testid="provider-computers">
            <header className="aip-list-head"><h3 className="aip-panel-title" id="aip-computers">{tr('admin.accountsOnYourOtherComputers')}</h3></header>
            <div className="aip-computers">
                <table>
                    <thead>
                        <tr>
                            <th scope="col">{tr('admin.computer')}</th>
                            {SIGN_IN_PROVIDERS.map(id => <th key={id} scope="col">{PROVIDER_LABELS[id]}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {servers.map(server => {
                            const answer = answers[server.id];
                            return (
                                <tr key={server.id} data-testid={`provider-computer-${server.id}`}>
                                    <th scope="row">{server.label || machineIdentityHint(server)}</th>
                                    {answer && 'accounts' in answer
                                        ? SIGN_IN_PROVIDERS.map(id => <AccountCell key={id} provider={PROVIDER_LABELS[id]} account={answer.accounts[id]} />)
                                        : <td colSpan={SIGN_IN_PROVIDERS.length} className="aip-provider-meta">{answer ? answer.problem : tr('admin.checking')}</td>}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
