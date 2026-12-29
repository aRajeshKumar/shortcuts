import { useEffect, useState } from 'react';
import type { CocClient } from '../../api/coc-client';
import { chatRpc } from '../../api/chatRpc';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { startLiveRead } from '../../api/liveRead';
import { tr } from '../../../i18n';

interface Props {
    client: CocClient;
    workspaceId: string;
    chatId: string;
    enabled: boolean;
    running: boolean;
    readOnly: boolean;
    onStop: () => void;
}

interface View {
    owner: string;
    active: boolean;
    approved: boolean;
    mimeType: string;
    imageBase64: string;
}

export function ComputerUsePanel({ client, workspaceId, chatId, enabled, running, readOnly, onStop }: Props) {
    const [view, setView] = useState<View>();
    const [error, setError] = useState('');
    const [expanded, setExpanded] = useState(false);
    const owner = `${workspaceId}\0${chatId}`;
    const current = enabled && running && view?.owner === owner ? view : undefined;

    useEffect(() => {
        setView(undefined);
        if (!enabled || !expanded || !running) { return; }
        let disposed = false;
        const live = startLiveRead({
            everyMs: 1500,
            read: async () => {
                try {
                    const snapshot = await chatRpc(client).getComputerUse({ workspaceId, chatId });
                    if (!disposed) { setView({ ...snapshot, owner }); setError(''); }
                } catch (failure) {
                    if (!disposed) { setView(undefined); setError(getSpaCocClientErrorMessage(failure, tr('chat.computerReadFailed'))); }
                }
            },
        });
        return () => { disposed = true; live.stop(); };
    }, [client, workspaceId, chatId, owner, enabled, expanded, running]);

    const image = current?.active && current.approved && current.imageBase64
        && ['image/png', 'image/jpeg'].includes(current.mimeType)
        && current.imageBase64.length <= 4 * 1024 * 1024
        ? `data:${current.mimeType};base64,${current.imageBase64}` : undefined;

    if (!enabled) { return null; }
    return (
        <section className="border-b border-line px-3 py-2 text-xs dark:border-line-dark" data-testid="computer-use-panel">
            <div className="flex items-center gap-3">
                <span>{tr('chat.computerUse')}</span>
                {enabled && <button type="button" onClick={() => setExpanded(!expanded)} className="text-accent">{tr('chat.computerView')}</button>}
                {enabled && running && !readOnly && <button type="button" onClick={onStop} className="ml-auto text-danger dark:text-danger-dark">{tr('chat.stopControl')}</button>}
            </div>
            {expanded && enabled && (
                <div className="mt-2 space-y-2">
                    <p className="text-ink-soft dark:text-ink-dark-muted">{tr('chat.computerUseScope')}</p>
                    <p role="status">{current?.active ? tr(current.approved ? 'chat.computerControlActive' : 'chat.computerAwaitingApproval') : tr('chat.computerNextTurn')}</p>
                    {image && <img src={image} alt={tr('chat.computerSnapshot')} className="max-h-72 max-w-full rounded border border-line object-contain dark:border-line-dark" />}
                    <p className="text-ink-soft dark:text-ink-dark-muted">{tr('chat.computerSnapshotsOnly')}</p>
                </div>
            )}
            {error && <p role="alert" className="mt-2 text-danger dark:text-danger-dark">{error}</p>}
        </section>
    );
}
