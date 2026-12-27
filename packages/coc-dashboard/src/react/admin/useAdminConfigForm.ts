/**
 * useAdminConfigForm — controller for the "Task limits" (AI behavior) and "Suggestions & questions" (Chat) cards.
 *
 * Owns the timeout form, the chat behaviour toggles (follow-up suggestions, ask-user), per-card
 * dirty/saving state, validation, and the `admin.updateConfig` payloads. Both cards read the same resolved config
 * object, so they hydrate together.
 */
import { useCallback, useState } from 'react';
import { getSpaCocClientErrorMessage } from '../api/cocClient';
import { invalidateDisplaySettings } from '../hooks/preferences/useDisplaySettings';
import { useAdminServer } from './adminTarget';
import { updateServerConfig } from '../api/settings';
import { tr } from '../../i18n';

interface AiExecSnapshot {
    timeout: string;
    idleTimeout: string;
}

interface ChatSnapshot {
    followUpEnabled: boolean;
    askUserEnabled: boolean;
}

export interface UseAdminConfigFormOptions {
    addToast: (message: string, type: 'success' | 'error') => void;
}

export function useAdminConfigForm({ addToast }: UseAdminConfigFormOptions) {
    const adminServer = useAdminServer();
    // Task limits
    const [configForm, setConfigForm] = useState<Record<string, string>>({});
    const [aiExecSnapshot, setAiExecSnapshot] = useState<AiExecSnapshot>({ timeout: '', idleTimeout: '' });
    const [aiExecSaving, setAiExecSaving] = useState(false);

    // Suggestions & questions
    const [chatFollowUpEnabled, setChatFollowUpEnabled] = useState(true);
    const [chatAskUserEnabled, setChatAskUserEnabled] = useState(false);
    const [chatSnapshot, setChatSnapshot] = useState<ChatSnapshot>({ followUpEnabled: true, askUserEnabled: false });
    const [chatSaving, setChatSaving] = useState(false);

    /** Loads both cards from a freshly-fetched resolved config. */
    const hydrate = useCallback((resolved: any) => {
        const form = {
            timeout: resolved.timeout != null ? String(resolved.timeout) : '',
            idleTimeout: resolved.idleTimeout != null ? String(resolved.idleTimeout) : '',
        };
        setConfigForm(form);
        setAiExecSnapshot(form);

        const fue = resolved.chat?.followUpSuggestions?.enabled ?? true;
        const aue = resolved.chat?.askUser?.enabled ?? false;
        setChatFollowUpEnabled(fue);
        setChatAskUserEnabled(aue);
        setChatSnapshot({ followUpEnabled: fue, askUserEnabled: aue });
    }, []);

    const aiExecDirty = configForm.timeout !== aiExecSnapshot.timeout ||
        configForm.idleTimeout !== aiExecSnapshot.idleTimeout;

    const chatDirty = chatFollowUpEnabled !== chatSnapshot.followUpEnabled ||
        chatAskUserEnabled !== chatSnapshot.askUserEnabled;

    const handleSaveAiExec = useCallback(async () => {
        const errors: string[] = [];
        const timeoutStr = configForm.timeout.trim();
        let timeoutValue: number | null = null;
        if (timeoutStr !== '') {
            const timeout = Number(timeoutStr);
            if (isNaN(timeout) || !Number.isInteger(timeout) || timeout < 1) {
                errors.push(tr('admin.timeoutMustBeAPositiveInteger'));
            } else {
                timeoutValue = timeout;
            }
        }
        const idleTimeoutStr = (configForm.idleTimeout ?? '').trim();
        let idleTimeoutValue: number | null = null;
        if (idleTimeoutStr !== '') {
            const idleTimeout = Number(idleTimeoutStr);
            if (isNaN(idleTimeout) || !Number.isInteger(idleTimeout) || idleTimeout < 1) {
                errors.push(tr('admin.idleTimeoutMustBeAPositive'));
            } else {
                idleTimeoutValue = idleTimeout;
            }
        }
        if (errors.length) { addToast(errors.join('; '), 'error'); return; }
        setAiExecSaving(true);
        try {
            const payload: Record<string, unknown> = { timeout: timeoutValue, idleTimeout: idleTimeoutValue };
            await updateServerConfig(payload, adminServer.client);
            addToast(tr('admin.settingsSaved'), 'success');
            setAiExecSnapshot({ timeout: configForm.timeout, idleTimeout: configForm.idleTimeout });
        } catch (err: unknown) {
            addToast(getSpaCocClientErrorMessage(err, tr('common.saveFailed')), 'error');
        } finally {
            setAiExecSaving(false);
        }
    }, [adminServer, configForm, addToast]);

    const handleCancelAiExec = useCallback(() => {
        setConfigForm({ ...aiExecSnapshot });
    }, [aiExecSnapshot]);

    const handleSaveChat = useCallback(async () => {
        setChatSaving(true);
        try {
            const payload: Record<string, unknown> = {
                'chat.followUpSuggestions.enabled': chatFollowUpEnabled,
                'chat.askUser.enabled': chatAskUserEnabled,
            };
            await updateServerConfig(payload, adminServer.client);
            addToast(tr('admin.settingsSaved'), 'success');
            if (!adminServer.isRemote) invalidateDisplaySettings();
            setChatSnapshot({ followUpEnabled: chatFollowUpEnabled, askUserEnabled: chatAskUserEnabled });
        } catch (err: unknown) {
            addToast(getSpaCocClientErrorMessage(err, tr('common.saveFailed')), 'error');
        } finally {
            setChatSaving(false);
        }
    }, [adminServer, chatFollowUpEnabled, chatAskUserEnabled, addToast]);

    const handleCancelChat = useCallback(() => {
        setChatFollowUpEnabled(chatSnapshot.followUpEnabled);
        setChatAskUserEnabled(chatSnapshot.askUserEnabled);
    }, [chatSnapshot]);

    return {
        // Task limits
        configForm, setConfigForm,
        aiExecDirty, aiExecSaving,
        handleSaveAiExec, handleCancelAiExec,
        // Suggestions & questions
        chatFollowUpEnabled, setChatFollowUpEnabled,
        chatAskUserEnabled, setChatAskUserEnabled,
        chatDirty, chatSaving,
        handleSaveChat, handleCancelChat,
        // Shared
        hydrate,
    };
}

export type AdminConfigForm = ReturnType<typeof useAdminConfigForm>;
