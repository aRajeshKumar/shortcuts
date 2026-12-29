/** Asks before it signs out of an AI provider on one computer. */
import { useState } from 'react';
import type { ProviderAccount } from '@plusplusoneplusplus/coc-api';
import { agentProvidersApi } from '../api/agentProviders';
import { getSpaCocClientErrorMessage } from '../api/cocClient';
import { useAdminServer } from './adminTarget';
import { tr } from '../../i18n';

export function ProviderSignOutPanel({ provider, name, account, onDone, onClose }: {
    provider: string;
    name: string;
    account: string;
    onDone: (now: ProviderAccount) => void;
    onClose: () => void;
}) {
    const { client, label } = useAdminServer();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const signOut = async () => {
        setBusy(true);
        setError('');
        try {
            onDone(await agentProvidersApi(client).signOut(provider));
        } catch (err) {
            setError(getSpaCocClientErrorMessage(err, tr('admin.somethingWentWrong')));
            setBusy(false);
        }
    };
    const title = label ? tr('admin.signOutAccountOnComputer', { account, name, computer: label }) : tr('admin.signOutAccount', { account, name });
    return (
        <section className="aip-sign-in" aria-label={title} data-testid={`provider-sign-out-${provider}`}>
            <p><strong>{title}</strong></p>
            <p className="aip-provider-meta">{tr('admin.signOutAlsoElsewhere', { name })}</p>
            {error && <p className="aip-field-error" role="alert" data-testid="provider-sign-out-error">{error}</p>}
            <div className="aip-inline">
                <button type="button" className="ar-btn ar-btn-danger ar-btn-sm" disabled={busy} onClick={() => void signOut()} data-testid="provider-sign-out-confirm">
                    {busy ? tr('admin.signingOut') : tr('admin.signOut')}
                </button>
                <button type="button" className="ar-btn ar-btn-ghost ar-btn-sm" disabled={busy} onClick={onClose}>{tr('common.cancel')}</button>
            </div>
        </section>
    );
}
