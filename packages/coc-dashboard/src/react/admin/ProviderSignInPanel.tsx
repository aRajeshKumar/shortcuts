/** Signing in to an AI provider: what happens, the code or Claude's own terminal, and the check of the account. */
import { useMemo, useState } from 'react';
import type { ProviderAccount } from '@plusplusoneplusplus/coc-api';
import { agentProvidersApi, type ProviderSignInSession } from '../api/agentProviders';
import type { CocClient } from '../api/coc-client';
import { getSpaCocClientErrorMessage } from '../api/cocClient';
import { DeviceCodePanel } from './accounts/DeviceCodePanel';
import { TerminalPanel } from '../features/terminal/TerminalPanel';
import { useAdminServer } from './adminTarget';
import { tr } from '../../i18n';

export function ProviderSignInPanel({ provider, name, server, account = '', onDone, onClose }: {
    provider: string;
    name: string;
    /** Where it signs in; the one whose settings are open when left out. */
    server?: { client: CocClient; label: string | null };
    /** The account that is meant to sign in, if that is known. */
    account?: string;
    onDone: (account: ProviderAccount) => void;
    onClose: () => void;
}) {
    const admin = useAdminServer();
    const { client, label } = server ?? admin;
    const [session, setSession] = useState<ProviderSignInSession | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const api = useMemo(() => {
        const providers = agentProvidersApi(client);
        // The panel below follows the sign-in; the steps go along.
        return { ...providers, getSignIn: (id: string) => providers.getSignIn(id).then(next => { setSession(next); return next; }) };
    }, [client]);

    const start = async () => {
        setBusy(true);
        setError('');
        try {
            setSession(await api.signIn(provider, account));
        } catch (err) {
            setError(getSpaCocClientErrorMessage(err, tr('admin.somethingWentWrong')));
        } finally {
            setBusy(false);
        }
    };
    const done = ({ status }: ProviderSignInSession) => {
        setSession(null);
        if (status.state === 'done') onDone(status.account);
        else if (status.state === 'failed') setError(status.error);
    };

    const state = session?.status.state;
    const current = state === 'waiting' ? 1 : state === 'checking' ? 2 : 0;
    const codex = provider === 'codex';
    /** Only Claude Code itself may sign people in to Claude, so they see it at work. */
    const claude = provider === 'claude';
    /** Whose page takes the code. */
    const site = claude ? 'Claude' : codex ? 'ChatGPT' : 'GitHub';
    const first = claude ? tr('admin.stepOpenTheTerminal') : tr('admin.stepGetACode');
    const steps = [first, claude ? tr('admin.stepSignInThere') : tr('admin.stepApproveOnSite', { site }), tr('admin.stepCheckTheAccount')];
    return (
        <section className="aip-sign-in" aria-label={label ? tr('admin.signInToNameOnComputer', { name, computer: label }) : tr('admin.signInToName', { name })} data-testid={`provider-sign-in-${provider}`}>
            <ol className="aip-steps">
                {steps.map((step, index) => (
                    <li key={step} className={index < current ? 'is-done' : undefined} aria-current={index === current ? 'step' : undefined}>
                        <span aria-hidden="true">{index < current ? '✓' : index + 1}</span>{step}
                    </li>
                ))}
            </ol>
            {account && <p>{tr('admin.approveAsAccount', { site, account })}</p>}
            {session ? <>
                <DeviceCodePanel key={session.id} api={api} session={session} onDone={done} onCancel={onClose} waiting={claude && (
                    <>
                        <p>{tr('admin.signInInTheTerminal')}</p>
                        <div className="aip-sign-in-terminal">
                            <TerminalPanel sessionId={`sign-in-${session.id}`} workspaceId={session.id} signInServer={client.options.baseUrl ?? ''} isActive focusRequest={1} />
                        </div>
                    </>
                ) || undefined} />
                {state === 'starting' && !codex && !claude && <p className="aip-provider-meta">{tr('admin.firstSignInDownloads', { name })}</p>}
                {state === 'waiting' && <p className="aip-provider-meta">{claude ? tr('admin.nextCoCChecksTheClaudeAccount') : codex ? tr('admin.nextCoCChecksTheChatGptAccount') : tr('admin.nextCoCChecksTheAccount')}</p>}
            </> : <>
                {error && <p className="aip-field-error" role="alert" data-testid="provider-sign-in-error">{error}</p>}
                <p>{claude ? tr('admin.claudeSignsInItself') : tr('admin.codeToEnterOnSite', { site })}</p>
                {codex && <p className="aip-provider-meta">{tr('admin.allowDeviceCodeSignIn')}</p>}
                <p className="aip-provider-meta">{codex || claude ? tr('admin.commandLineSignsInToo', { name }) : tr('admin.signInKeptInAFile', { name })}</p>
                <div className="aip-inline">
                    <button type="button" className="ar-btn ar-btn-primary ar-btn-sm" disabled={busy} onClick={() => void start()} data-testid="provider-sign-in-start">
                        {error ? tr('admin.tryAgain') : first}
                    </button>
                    <button type="button" className="ar-btn ar-btn-ghost ar-btn-sm" onClick={onClose}>{tr('common.cancel')}</button>
                </div>
            </>}
        </section>
    );
}
