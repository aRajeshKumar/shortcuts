/**
 * The chat executors' decisions, run natively (`rust/core/src/executors`).
 *
 * Was coc `server/executors/`: `conversation-handoff.ts` (whole: the bounded
 * `<conversation_handoff>` block of a reconstructed continuation, its budget
 * and markers), the pure half of `prompt-builder.ts` (which addon tools a
 * repo's disabled list keeps and their tool guidance, the ask_user conflict
 * check, the `tavily_web_search` guidance) and the pure half of
 * `skill-config-resolver.ts` (the `preferences.json` disabled-skill list and
 * its strict check, disabled-list merging, the unified skill layers), the
 * pure half of `chat-turn-context-builder.ts` (the project thread guidance,
 * the turn's tool guidance and prompt prefix, the canvas extension catalog,
 * the `/browser` command check and note, whether an orchestrator's thread
 * list goes out in full) and of `process-lifecycle-runner.ts` (the status a
 * turn settles in, its token fields, the `.plan.md` a conversation created,
 * the plan path guard, dream run ids and a failed follow-up's error). The
 * exported names and shapes are the old ones where they moved whole.
 *
 * coc keeps building the tools, the store and file reads, `JSON.parse` of
 * `preferences.json`, the per-folder checks and the process lifecycle's
 * store writes, callbacks and events.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export interface NativeExecutorDecisionsAddon {
    executorDecisionConstants: typeof Bindings.executorDecisionConstants;
    executorBuildConversationHandoff: typeof Bindings.executorBuildConversationHandoff;
    executorHandoffTokenBudget: typeof Bindings.executorHandoffTokenBudget;
    executorEstimateHandoffTokens: typeof Bindings.executorEstimateHandoffTokens;
    executorHandoffOmittedHistory: typeof Bindings.executorHandoffOmittedHistory;
    executorApplyLlmToolPreferences: typeof Bindings.executorApplyLlmToolPreferences;
    executorAskUserConflict: typeof Bindings.executorAskUserConflict;
    executorGlobalDisabledSkills: typeof Bindings.executorGlobalDisabledSkills;
    executorMergeSkillNames: typeof Bindings.executorMergeSkillNames;
    executorUnifiedSkillLayers: typeof Bindings.executorUnifiedSkillLayers;
    executorTurnGuidance: typeof Bindings.executorTurnGuidance;
    executorTurnText: typeof Bindings.executorTurnText;
    executorBrowserModeRequested: typeof Bindings.executorBrowserModeRequested;
    executorBrowserModePrompt: typeof Bindings.executorBrowserModePrompt;
    executorProjectThreadsDigestFull: typeof Bindings.executorProjectThreadsDigestFull;
    executorScanForPlanFile: typeof Bindings.executorScanForPlanFile;
    executorIsPlanFilePath: typeof Bindings.executorIsPlanFilePath;
    executorSettledStatus: typeof Bindings.executorSettledStatus;
    executorIsTerminalStatus: typeof Bindings.executorIsTerminalStatus;
    executorLifecycleTokenUpdates: typeof Bindings.executorLifecycleTokenUpdates;
    executorDreamProcessIds: typeof Bindings.executorDreamProcessIds;
    executorFollowUpFailure: typeof Bindings.executorFollowUpFailure;
}

const ADDON_FUNCTIONS: readonly (keyof NativeExecutorDecisionsAddon)[] = [
    'executorDecisionConstants',
    'executorBuildConversationHandoff',
    'executorHandoffTokenBudget',
    'executorEstimateHandoffTokens',
    'executorHandoffOmittedHistory',
    'executorApplyLlmToolPreferences',
    'executorAskUserConflict',
    'executorGlobalDisabledSkills',
    'executorMergeSkillNames',
    'executorUnifiedSkillLayers',
    'executorTurnGuidance',
    'executorTurnText',
    'executorBrowserModeRequested',
    'executorBrowserModePrompt',
    'executorProjectThreadsDigestFull',
    'executorScanForPlanFile',
    'executorIsPlanFilePath',
    'executorSettledStatus',
    'executorIsTerminalStatus',
    'executorLifecycleTokenUpdates',
    'executorDreamProcessIds',
    'executorFollowUpFailure',
];

let cached: NativeExecutorDecisionsAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeExecutorDecisions(): NativeExecutorDecisionsAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeExecutorDecisionsAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the executor decisions capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** The fields of a stored conversation turn the handoff reads. */
export interface HandoffTurnLike {
    role: string;
    content?: unknown;
    turnIndex: number;
    provider?: unknown;
    images?: { length?: unknown } | null;
    deletedAt?: unknown;
    displayOnly?: unknown;
    streaming?: unknown;
    interrupted?: unknown;
    compactionSummary?: unknown;
}

export interface ConversationHandoffInput {
    /** Canonical CoC transcript of the conversation being continued. */
    turns?: readonly HandoffTurnLike[];
    /**
     * Turn index of the current user message; only turns strictly before it
     * are eligible. When omitted, a trailing user turn is treated as the
     * current message and excluded.
     */
    cutoffTurnIndex?: number;
    /** Provider the reconstructed session is being started on. */
    targetProvider: string;
    /** Target model's context window, when known. Drives the budget. */
    contextWindow?: number;
    /** Use the extended budget (half the target window, no 20k ceiling). */
    extendedBudget?: boolean;
}

/** Only the fields the handoff reads cross; images cross as their count. */
function slimTurn(turn: HandoffTurnLike): Record<string, unknown> {
    return {
        role: turn.role,
        content: typeof turn.content === 'string' ? turn.content : undefined,
        turnIndex: turn.turnIndex,
        provider: turn.provider ? String(turn.provider) : undefined,
        images: Number(turn.images?.length ?? 0),
        deletedAt: !!turn.deletedAt,
        displayOnly: !!turn.displayOnly,
        streaming: !!turn.streaming,
        interrupted: !!turn.interrupted,
        compactionSummary: typeof turn.compactionSummary === 'string' ? turn.compactionSummary : undefined,
    };
}

/**
 * Render the `<conversation_handoff>` block for a reconstructed continuation,
 * or `undefined` when there is nothing to hand over.
 */
export function buildConversationHandoff(input: ConversationHandoffInput): string | undefined {
    const turns = input.turns ?? [];
    if (turns.length === 0) return undefined;
    const wire = {
        turns: turns.map(slimTurn),
        cutoffTurnIndex: typeof input.cutoffTurnIndex === 'number' ? input.cutoffTurnIndex : undefined,
        targetProvider: input.targetProvider,
        contextWindow: typeof input.contextWindow === 'number' ? input.contextWindow : undefined,
        extendedBudget: input.extendedBudget === true,
    };
    return loadNativeExecutorDecisions().executorBuildConversationHandoff(JSON.stringify(wire)) ?? undefined;
}
