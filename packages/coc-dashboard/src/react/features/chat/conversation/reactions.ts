/** Emoji reactions the AI added with the `react` tool. */

import type { TurnJson } from '@plusplusoneplusplus/coc-api';
import type { ClientConversationTurn } from '../../../types/dashboard';
import { bareCocToolName } from '../../../utils/conversationScan';
import { normalizeToolForDisplay, type ToolLikeForNormalization } from './tool-calls/toolNormalization';

export function isReactToolName(name: string | undefined): boolean {
    return bareCocToolName(name ?? '') === 'react';
}

function reactEmoji(call: ToolLikeForNormalization | undefined): string | undefined {
    if (!call || !isReactToolName(normalizeToolForDisplay(call).toolName) || call.status !== 'completed') return undefined;
    const args = typeof call.args === 'string' ? safeParse(call.args) : call.args;
    const emoji = typeof args?.emoji === 'string' ? args.emoji.trim() : '';
    return emoji || undefined;
}

function safeParse(value: string): any {
    try { return JSON.parse(value); } catch { return undefined; }
}

/** The reaction on `turns[index]`, read from the assistant turns that answer it. */
export function getUserTurnReaction(turns: readonly (ClientConversationTurn | TurnJson)[], index: number): string | undefined {
    if (turns[index]?.role !== 'user') return undefined;
    let reaction: string | undefined;
    for (let i = index + 1; i < turns.length && turns[i].role === 'assistant'; i++) {
        const turn = turns[i];
        const timelineCalls = (turn.timeline ?? []).map(item => item?.toolCall);
        const calls = timelineCalls.some(Boolean) ? timelineCalls : (turn.toolCalls ?? []);
        // Timeline items repeat a call as it progresses; any completed entry counts.
        for (const call of calls) reaction = reactEmoji(call) ?? reaction;
    }
    return reaction;
}
