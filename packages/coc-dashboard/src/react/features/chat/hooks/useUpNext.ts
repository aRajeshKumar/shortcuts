import { useCallback, useEffect, useRef, useState } from 'react';
import type { CocClient } from '../../../api/coc-client';
import { subscribeServerChanges } from '../../../api/serverChanges';
import { NO_TASKS, changeUpNext, readUpNext, type UpNextChange, type UpNextList } from '../../../api/upNext';

/**
 * The tasks that wait in a chat: those the chat was `loaded` with, then read again on each change of the chat.
 * `change` rejects with the reason when the server refuses it.
 */
export function useUpNext(client: CocClient, processId: string | null, loaded: UpNextList | undefined): [UpNextList, (change: UpNextChange) => Promise<void>] {
    const [list, setList] = useState(loaded ?? NO_TASKS);
    // Only the answer to the newest call is shown.
    const calls = useRef(0);
    const show = useCallback(async (call: Promise<UpNextList>) => {
        const own = ++calls.current;
        const next = await call;
        if (own === calls.current) {setList(next);}
    }, []);
    useEffect(() => {
        ++calls.current;
        setList(loaded ?? NO_TASKS);
    }, [loaded, processId]);
    useEffect(() => {
        if (!processId) {return;}
        let reading = false;
        let again = false;
        const read = async () => {
            if (reading) { again = true; return; }
            reading = true;
            do {
                again = false;
                await show(readUpNext(client, processId)).catch(error => console.warn('[chat] could not read the tasks that wait:', error));
            } while (again);
            reading = false;
        };
        const stop = subscribeServerChanges(client, 'chats', (_workspaces, ids) => {
            if (ids.length === 0 || ids.includes(processId)) {void read();}
        });
        return () => { ++calls.current; stop(); };
    }, [client, processId, show]);
    const change = useCallback(async (asked: UpNextChange) => {
        if (processId) {await show(changeUpNext(client, processId, asked));}
    }, [client, processId, show]);
    return [list, change];
}
