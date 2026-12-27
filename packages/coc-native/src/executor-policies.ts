/**
 * The chat executors' policies, run natively (`rust/core/src/executors`).
 *
 * Was coc `server/executors/`: `tool-call-ledger.ts` (whole), the pure half
 * of `chat-image-policy.ts` (failure texts, which attachments are images, the
 * Copilot vision check and the temp-folder cleanup), the reasoning half of
 * `chat-turn-policy-resolver.ts` and the fixed rules of
 * `llm-tool-approval-gate.ts` (which tools are gated, card labels, texts)
 * and the title model policy of `title-generator.ts`. The exported names and shapes are the old ones where they moved whole.
 *
 * coc keeps the WSL transport check and connector image revalidation, the
 * model resolution, config read and metadata fetch of the turn policy, and
 * the approval gate's handler wrapping, prompt and session approvals, and
 * the title service's provider call.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export interface NativeExecutorPoliciesAddon {
    executorToolLedgerList: typeof Bindings.executorToolLedgerList;
    executorChatImageFailureText: typeof Bindings.executorChatImageFailureText;
    executorChatImageIndexes: typeof Bindings.executorChatImageIndexes;
    executorCopilotImageModelFailure: typeof Bindings.executorCopilotImageModelFailure;
    executorCleanupChatAttachmentTempDir: typeof Bindings.executorCleanupChatAttachmentTempDir;
    executorResolveTurnReasoning: typeof Bindings.executorResolveTurnReasoning;
    executorPersistedReasoningEffort: typeof Bindings.executorPersistedReasoningEffort;
    executorLlmToolApprovalConstants: typeof Bindings.executorLlmToolApprovalConstants;
    executorLlmToolGatedTools: typeof Bindings.executorLlmToolGatedTools;
    executorLlmToolApprovalLabel: typeof Bindings.executorLlmToolApprovalLabel;
    executorTitleGenerationPolicy: typeof Bindings.executorTitleGenerationPolicy;
    executorTitleModelMismatch: typeof Bindings.executorTitleModelMismatch;
}

const ADDON_FUNCTIONS: readonly (keyof NativeExecutorPoliciesAddon)[] = [
    'executorToolLedgerList',
    'executorChatImageFailureText',
    'executorChatImageIndexes',
    'executorCopilotImageModelFailure',
    'executorCleanupChatAttachmentTempDir',
    'executorResolveTurnReasoning',
    'executorPersistedReasoningEffort',
    'executorLlmToolApprovalConstants',
    'executorLlmToolGatedTools',
    'executorLlmToolApprovalLabel',
    'executorTitleGenerationPolicy',
    'executorTitleModelMismatch',
];

let cached: NativeExecutorPoliciesAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeExecutorPolicies(): NativeExecutorPoliciesAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeExecutorPoliciesAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the executor policies capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** `JSON.stringify` of an optional value; `undefined` stays absent. */
function optJson(value: unknown): string | undefined {
    return value === undefined ? undefined : JSON.stringify(value);
}

// ============================================================================
// Tool-call ledger
// ============================================================================

export type LedgerScope = 'current' | 'any';

export interface LedgerEntry {
    id: string;
    name: string;
    status: 'running' | 'completed' | 'failed';
    result?: string;
    error?: string;
    /** True when the call belongs to the in-flight turn. */
    current: boolean;
}

export interface ToolCallLedger {
    /** Tool calls in time order (oldest first), excluding `excludeId`. */
    list(opts: { excludeId?: string; scope: LedgerScope }): Promise<LedgerEntry[]>;
}

/** The timeline item fields the ledger reads. */
export interface LedgerTimelineItem {
    type: string;
    toolCall?: {
        id?: unknown;
        name?: unknown;
        toolName?: unknown;
        parentToolCallId?: unknown;
        result?: unknown;
        error?: unknown;
    } | null;
}

export interface ToolCallLedgerSources {
    /** Live timeline buffer of the in-flight turn (undefined when no turn is streaming). */
    getLiveTimeline: () => readonly LedgerTimelineItem[] | undefined;
    /** Stored conversation turns for the same process. */
    getStoredTurns: () => Promise<readonly { timeline?: readonly LedgerTimelineItem[] | null }[] | undefined>;
}

const TOOL_ITEM_TYPES = new Set(['tool-start', 'tool-complete', 'tool-failed']);

function slimTimeline(items: readonly LedgerTimelineItem[]): unknown[] {
    return items.filter(item => TOOL_ITEM_TYPES.has(item.type)).map(({ type, toolCall: c }) => ({
        type,
        toolCall: c && typeof c === 'object'
            ? { id: c.id, name: c.name, toolName: c.toolName, parentToolCallId: c.parentToolCallId, result: c.result, error: c.error }
            : null,
    }));
}

/**
 * Read-only view of one process's tool calls, used by the `system_one` tool.
 * The current turn comes from the live streaming timeline buffer (store
 * writes are throttled, so the buffer is the source of truth mid-turn);
 * earlier turns from the stored conversation.
 */
export function createToolCallLedger(sources: ToolCallLedgerSources): ToolCallLedger {
    return {
        async list({ excludeId, scope }) {
            const live = slimTimeline(sources.getLiveTimeline() ?? []);
            const stored = scope === 'any'
                ? ((await sources.getStoredTurns()) ?? []).map(turn => slimTimeline(turn.timeline ?? []))
                : undefined;
            return JSON.parse(loadNativeExecutorPolicies().executorToolLedgerList(
                JSON.stringify(live), optJson(stored), optJson(excludeId),
            )) as LedgerEntry[];
        },
    };
}
