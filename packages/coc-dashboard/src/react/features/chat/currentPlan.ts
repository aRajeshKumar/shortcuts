/**
 * The plan a project's orchestrator chat is currently about. That chat never ends and starts plans through threads,
 * so a plan it once wrote is only offered until the user says something else.
 */

import type { ClientConversationTurn } from '../../types/dashboard';
import { scanTurnsForPlanWrites, type PlanCanvasRecord } from '../../utils/conversationScan';
import { isTypedTurn } from './conversation/relayMessages';

export interface ImplementPlanSource {
    planFilePath: string;
    planFiles: string[];
    planCanvasId?: string;
}

/**
 * The plan written or updated since the last message the user typed (a decision card answer is one), or null.
 * `known` is the plan artifact saved on the chat, so an update is recognised when its first write is not loaded.
 */
export function findCurrentPlan(turns: ClientConversationTurn[], known?: PlanCanvasRecord): ImplementPlanSource | null {
    let asked = 0;
    turns.forEach((turn, index) => {
        if (!turn.deletedAt && isTypedTurn(turn)) asked = index;
    });
    const writes = scanTurnsForPlanWrites(turns, asked, known).reverse();
    const planFiles = [...new Set(writes.flatMap(write => 'filePath' in write ? [write.filePath] : []))];
    if (planFiles.length) return { planFilePath: planFiles[0], planFiles };
    const canvas = writes.find((write): write is PlanCanvasRecord => 'canvasId' in write);
    return canvas ? { planFilePath: canvas.title, planFiles: [], planCanvasId: canvas.canvasId } : null;
}
