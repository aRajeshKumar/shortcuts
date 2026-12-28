import { useEffect, useRef } from 'react';
import type { CocClient } from '../../../api/coc-client';
import { chatReads } from '../../../api/chatReads';
import { changeConcerns, subscribeServerChanges, subscribeServerConnected } from '../../../api/serverChanges';

interface ShownChat {
    lastEventAt?: string | Date;
    endTime?: string | Date;
    status?: string;
    title?: string;
    customTitle?: string;
    lastMessagePreview?: string;
    metadata?: unknown;
    pendingMessages?: { id: string }[];
}

const version = (chat: ShownChat) => JSON.stringify([
    chat.lastEventAt, chat.endTime, chat.status, chat.title, chat.customTitle, chat.lastMessagePreview, chat.metadata ?? {},
    chat.pendingMessages?.map(message => message.id) ?? [],
]);

/** A whole turn can pass while disconnected without changing the chat's status. */
export function useChatCatchUp({
    client, workspaceId, processId, shown, enabled, watchChanges, reading, onRunning, refresh, onError,
}: {
    client: CocClient;
    workspaceId?: string;
    processId: string | null;
    shown: ShownChat | null;
    enabled: boolean;
    watchChanges: boolean;
    reading: boolean;
    onRunning: () => void;
    refresh: (id: string, accept: () => boolean) => Promise<void>;
    onError: (error: unknown) => void;
}): void {
    const latest = useRef({ shown, enabled, reading, onRunning, refresh, onError });
    latest.current = { shown, enabled, reading, onRunning, refresh, onError };
    const previous = useRef({ client, processId, enabled });
    const deferred = useRef(false);
    const checkAfterRead = useRef<() => void>(() => {});
    useEffect(() => {
        const resumed = previous.current.client === client && previous.current.processId === processId
            && !previous.current.enabled && enabled;
        previous.current = { client, processId, enabled };
        deferred.current = false;
        if (!enabled || !processId) {return;}
        let active = true;
        let pending = false;
        let again = false;
        let scheduled: ReturnType<typeof setTimeout> | undefined;
        const accept = () => {
            if (!active || !latest.current.enabled) {return false;}
            if (latest.current.reading) {deferred.current = true; return false;}
            return true;
        };
        const check = () => {
            if (pending) {
                if (scheduled === undefined) {again = true;}
                return;
            }
            if (!accept()) {return;}
            pending = true;
            scheduled = setTimeout(async () => {
                scheduled = undefined;
                try {
                    if (!accept()) {return;}
                    const { process } = await chatReads(client).get(processId, {
                        exclude: 'conversation', ...(workspaceId ? { workspace: workspaceId } : {}),
                    });
                    if (!accept()) {return;}
                    if (!process || !latest.current.shown) {return;}
                    if (process.status === 'running') {
                        latest.current.onRunning();
                    } else if (version(process) !== version(latest.current.shown)) {
                        await latest.current.refresh(processId, () => active && latest.current.enabled);
                    }
                } catch (error) {
                    if (accept()) {latest.current.onError(error);}
                } finally {
                    pending = false;
                    if (again) {again = false; check();}
                }
            }, 0);
        };
        const stopChanges = watchChanges ? subscribeServerChanges(client, 'chats', (workspaces, ids) => {
            if (changeConcerns(workspaces, workspaceId) && (!ids.length || ids.includes(processId))) {check();}
        }) : undefined;
        const stopConnected = subscribeServerConnected(client, reconnect => { if (reconnect) {check();} });
        checkAfterRead.current = check;
        if (resumed) {check();}
        return () => { active = false; clearTimeout(scheduled); stopChanges?.(); stopConnected(); };
    }, [client, workspaceId, processId, enabled, watchChanges]);
    useEffect(() => {
        if (enabled && !reading && deferred.current) {
            deferred.current = false;
            checkAfterRead.current();
        }
    }, [enabled, reading]);
}
