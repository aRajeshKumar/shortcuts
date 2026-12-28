import { useCallback, useEffect, useState } from 'react';
import { Code, ConnectError } from '@connectrpc/connect';
import { ChatView } from '@plusplusoneplusplus/coc-api';
import { chatRpc } from '../../api/chatRpc';
import { buildRemoteCloneKey } from '../../repos/cloneIdentity';
import { getCocClientForWorkspace } from '../../repos/cloneRegistry';
import { chatHash, type ShellProject } from './projectsModel';

export interface ProjectFiledChat {
    /** Still finding out where the chat lives; don't show it at the repo's address yet. */
    checking: boolean;
    /** The chat couldn't be read. */
    error: string | null;
    retry: () => void;
}

/**
 * A chat started from a repo page is filed under the project that holds the repo, and can only be answered at the
 * project's address. For a chat open at a repo's address that the repo's own list doesn't have (`listed`), ask the
 * server which project it belongs to and replace the address with that project's.
 */
export function useProjectFiledChat(repo: ShellProject | null, chatId: string | null, listed: boolean): ProjectFiledChat {
    const selectionId = repo?.selectionId;
    const serverId = repo?.serverId;
    const key = repo && chatId && !listed ? `${selectionId}|${chatId}` : null;
    const [read, setRead] = useState<{ key: string; here?: boolean; error?: string } | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!key || !selectionId || !chatId) {return undefined;}
        let cancelled = false;
        setRead(null);
        (async () => {
            try {
                const { chat } = await chatRpc(getCocClientForWorkspace(selectionId)).getChat({ id: chatId, view: ChatView.RECORD });
                if (cancelled) {return;}
                if (!chat?.projectId) {
                    setRead({ key, here: true });
                    return;
                }
                const project = serverId ? buildRemoteCloneKey(serverId, chat.projectId) : chat.projectId;
                const query = window.location.hash.indexOf('?');
                window.location.replace(chatHash(project, chatId) + (query < 0 ? '' : window.location.hash.slice(query)));
            } catch (error) {
                if (cancelled) {return;}
                // ChatDetail has its own page for a chat that doesn't exist.
                if (error instanceof ConnectError && error.code === Code.NotFound) {setRead({ key, here: true });}
                else {setRead({ key, error: error instanceof ConnectError ? error.rawMessage : error instanceof Error ? error.message : String(error) });}
            }
        })();
        return () => { cancelled = true; };
    }, [key, selectionId, serverId, chatId, attempt]);
    const current = key && read?.key === key ? read : null;
    const retry = useCallback(() => setAttempt(n => n + 1), []);
    return { checking: !!key && !current?.here && !current?.error, error: current?.error ?? null, retry };
}
