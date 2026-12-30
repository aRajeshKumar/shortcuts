import type { ClientConversationTurn } from '../../../types/dashboard';
import { dateDividerFor } from './DateDivider';
import { emptyReplyDisplay } from './emptyReply';
import { relayItemsFromTurn } from './relayMessages';

/**
 * Adjacent visible results from the same thread, including across hidden empty
 * assistant replies. Never fold waiting/error results or ambiguous identities.
 */
export function threadResultRuns(turns: readonly ClientConversationTurn[], unreadTurnIndex?: number | null): number[][] {
    const runs: number[][] = [];
    let run: number[] = [];
    let identity: string | null = null;
    for (let i = 0; i < turns.length; i++) {
        const turn = turns[i];
        if (unreadTurnIndex != null && turn.turnIndex === unreadTurnIndex) {
            run = [];
            identity = null;
        }
        if (emptyReplyDisplay(turns, i) === 'hide') continue;
        const items = relayItemsFromTurn(turn);
        const item = items.length === 1 ? items[0] : undefined;
        const target = item?.target;
        const id = item?.kind === 'result' && !item.waiting && !item.error && !turn.steered
            ? target?.href ?? (item.fileServerIdentity && target?.threadId
                ? JSON.stringify([item.fileServerIdentity, target.threadId]) : undefined)
            : undefined;
        if (!id) {
            run = [];
            identity = null;
            continue;
        }
        if (id !== identity || dateDividerFor(turn, turns[i - 1])) run = [];
        identity = id;
        run.push(i);
        if (run.length === 2) runs.push(run);
    }
    return runs;
}
