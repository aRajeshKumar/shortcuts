/**
 * Model rules of the agent providers, run natively (`rust/core/src/agent_rules`):
 * effort tiers, the Claude catalog, and Copilot's context limits. One JSON
 * operation crosses per call.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import type { ModelInfo } from './generated-model-types';

/** The slice of the addon this capability needs. */
export interface NativeAgentRulesAddon {
    agentRule: typeof Bindings.agentRule;
}

/** Required agent rules capability; a missing or stale addon is a hard error. */
export function loadNativeAgentRules(): NativeAgentRulesAddon {
    const addon = loadNativeAddon() as Partial<NativeAgentRulesAddon> | null;
    if (typeof addon?.agentRule === 'function') return addon as NativeAgentRulesAddon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the agent rules capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

function rule<T>(op: string, args: Record<string, unknown>): T {
    const answer = loadNativeAgentRules().agentRule(op, JSON.stringify(args));
    return (answer == null ? undefined : JSON.parse(answer)) as T;
}

export type EffortTierKey = 'very-low' | 'low' | 'medium' | 'high';

export interface EffortTierDefaultEntry {
    model: string;
    /** `null` leaves the effort to the provider. */
    reasoningEffort: string | null;
}

export type EffortTierDefaultsMap = Record<EffortTierKey, EffortTierDefaultEntry>;

export interface MergedEffortTierEntry extends EffortTierDefaultEntry {
    source: 'config' | 'default';
}

export type MergedEffortTiersMap = Partial<Record<EffortTierKey, MergedEffortTierEntry>>;

export interface StoredEffortTierEntry {
    model: string;
    reasoningEffort?: string | null;
}

export type StoredEffortTiersMap = Partial<Record<EffortTierKey, StoredEffortTierEntry>>;

/**
 * Narrows a value to a tier key. Check a string from a request or a stored
 * task before indexing a tier map with it: `tiers['constructor']` exists.
 */
export function isEffortTierKey(value: unknown): value is EffortTierKey {
    return typeof value === 'string' && rule('model.isEffortTier', { value });
}

/** A provider's default effort tiers, a fresh object each time; `null` for a provider without any. */
export function getDefaultEffortTiers(provider: string): EffortTierDefaultsMap | null {
    return rule('model.effortTiers', { provider });
}

/** Stored tiers, with the provider's defaults for the ones not configured. */
export function mergeEffortTiersWithDefaults(
    provider: string,
    stored: StoredEffortTiersMap | undefined | null,
): MergedEffortTiersMap {
    return rule('model.mergeEffortTiers', { provider, stored });
}

/** The parts of a Claude catalog entry used for matching. */
export interface ClaudeCatalogModelLike {
    id: string;
    name?: string;
    /** The CLI's description (e.g. "Sonnet 4.6 · Best for everyday tasks"). */
    description?: string;
}

/**
 * The Claude catalog entry for a requested model id: exact, then with a dotted
 * version dashed, then by model family. A known family the catalog lacks takes
 * the `default` entry. `undefined` means the id's efforts are unknown.
 */
export function findClaudeCatalogModel<T extends ClaudeCatalogModelLike>(
    models: readonly T[],
    modelId: string | undefined,
): T | undefined {
    const at = rule<number | undefined>('model.findClaudeModel', {
        models: models.map(({ id, name, description }) => ({ id, name, description })),
        id: modelId,
    });
    return at === undefined ? undefined : models[at];
}

export interface ProviderModelResolution {
    /** Model that is safe to send to the provider. Omitted means provider default. */
    model?: string;
    /** True when a requested model was invalid for the provider and was dropped. */
    coerced: boolean;
    /** Original non-empty requested model, when present. */
    requestedModel?: string;
}

/** The model to send to a provider for a requested one, dropping a model it cannot run. */
export function resolveModelForProvider(
    provider: 'copilot' | 'codex' | 'claude' | 'freehand',
    requestedModel: string | undefined | null,
): ProviderModelResolution {
    return rule('model.resolveForProvider', { provider, model: requestedModel });
}

/** Copilot context-window tier selection. */
export type CopilotContextTier = 'default' | 'long_context';

/** The long-context window a Copilot model's tiered billing advertises, if any. */
export function getCopilotLongContextPromptLimit(model: ModelInfo | undefined): number | undefined {
    return rule('model.longContextLimit', { billing: model?.billing });
}

/** The context tier to request for a Copilot model; `undefined` leaves the option out. */
export function getCopilotContextTierForModel(model: ModelInfo | undefined): CopilotContextTier | undefined {
    return getCopilotLongContextPromptLimit(model) === undefined ? undefined : 'long_context';
}
