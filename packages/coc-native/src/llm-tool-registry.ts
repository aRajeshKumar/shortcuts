/**
 * The user-toggleable LLM tools of chat executor sessions, run natively
 * (`rust/core/src/llm_tool_registry/`): the tool table in display order, its
 * feature groups, the off and approval list rules, and the compact parameter
 * summaries of the workspace LLM Tools settings page. Was coc's
 * `server/llm-tools/llm-tool-registry.ts`, `llm-tool-parameters.ts` and
 * `llm-tool-parameter-schemas.ts`; tables cross as JSON text so their key
 * order is unchanged.
 *
 * Context-specific tools (resolve_comment, add_diff_comment) that only
 * specialised executor flows inject are not listed: they cannot be toggled.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** Compact, display-only description of one tool input parameter. */
export interface LlmToolParam {
    /** Parameter name as declared in the tool input schema. */
    name: string;
    /**
     * A JSON-schema primitive (`string`, `number`, `boolean`, `integer`),
     * `{...}` for objects, `[...]` for arrays, `enum` for typeless enums, or
     * `any` when the type cannot be determined.
     */
    type: string;
    /** Whether the tool's input schema requires the parameter. */
    required: boolean;
}

export interface LlmToolMeta {
    /** Tool name as registered with `defineTool()` (the AI-facing name). */
    name: string;
    /** Human-readable label for the settings UI. */
    label: string;
    /** Short description shown in the settings UI. */
    description: string;
    /** Whether the tool is on when no explicit preference exists. */
    enabledByDefault: boolean;
    /**
     * Compact parameter summary for the settings UI. Absent when no schema is
     * known ("parameters unavailable"); empty when the tool takes none.
     */
    params?: LlmToolParam[];
    /** Whether a repo may mark the tool "require approval" (settings list only). */
    approvalGateable?: boolean;
    /** Whether `run_tool_script` scripts may call the tool. Defaults to true. */
    scriptable?: boolean;
    /** The tool only reads data. Canvas `host.runScript` may call read-only tools only. */
    readOnly?: boolean;
}

/** The tool-name groups of the registry. */
export type LlmToolGroups = Bindings.LlmToolGroups;

/** The slice of the addon this capability needs. */
export interface NativeLlmToolRegistryAddon {
    llmToolRegistryJson: typeof Bindings.llmToolRegistryJson;
    llmToolGroups: typeof Bindings.llmToolGroups;
    effectiveLlmToolRegistryJson: typeof Bindings.effectiveLlmToolRegistryJson;
    llmToolSettingsListJson: typeof Bindings.llmToolSettingsListJson;
    isScriptableLlmTool: typeof Bindings.isScriptableLlmTool;
    isRemovedLlmToolName: typeof Bindings.isRemovedLlmToolName;
    isLlmToolApprovalGateable: typeof Bindings.isLlmToolApprovalGateable;
    filterRemovedLlmToolNames: typeof Bindings.filterRemovedLlmToolNames;
    filterApprovalRequiredLlmToolNames: typeof Bindings.filterApprovalRequiredLlmToolNames;
    llmToolEnabledMask: typeof Bindings.llmToolEnabledMask;
    llmToolParameterSchemasJson: typeof Bindings.llmToolParameterSchemasJson;
    summarizeLlmToolParametersJson: typeof Bindings.summarizeLlmToolParametersJson;
    compactLlmToolParamTypeJson: typeof Bindings.compactLlmToolParamTypeJson;
}

const REQUIRED = [
    'llmToolRegistryJson', 'llmToolGroups', 'effectiveLlmToolRegistryJson', 'llmToolSettingsListJson',
    'isScriptableLlmTool', 'isRemovedLlmToolName', 'isLlmToolApprovalGateable', 'filterRemovedLlmToolNames',
    'filterApprovalRequiredLlmToolNames', 'llmToolEnabledMask', 'llmToolParameterSchemasJson',
    'summarizeLlmToolParametersJson', 'compactLlmToolParamTypeJson',
] as const;

let cached: NativeLlmToolRegistryAddon | undefined;

/** Required LLM tool registry capability; a missing or stale addon is a hard error. */
export function loadNativeLlmToolRegistry(): NativeLlmToolRegistryAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Partial<NativeLlmToolRegistryAddon> | null;
    if (addon && REQUIRED.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as NativeLlmToolRegistryAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the LLM tool registry capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

let registry: readonly LlmToolMeta[] | undefined;
let groups: LlmToolGroups | undefined;

/** Every toggleable tool, in settings display order. The same array on every call. */
export function llmToolRegistry(): readonly LlmToolMeta[] {
    return (registry ??= JSON.parse(loadNativeLlmToolRegistry().llmToolRegistryJson()) as LlmToolMeta[]);
}

/** The tool-name groups (feature gates, approval rules, default-off and removed tools). */
export function llmToolGroups(): LlmToolGroups {
    return (groups ??= loadNativeLlmToolRegistry().llmToolGroups());
}

/** Whether `run_tool_script` scripts may call this tool. Unregistered tools are not scriptable. */
export function isScriptableLlmTool(toolName: string): boolean {
    return loadNativeLlmToolRegistry().isScriptableLlmTool(toolName);
}

/** Whether the tool no longer exists (it may linger in saved preferences). */
export function isRemovedLlmToolName(toolName: string): boolean {
    return loadNativeLlmToolRegistry().isRemovedLlmToolName(toolName);
}

/** `toolNames` without removed tools. */
export function filterRemovedLlmToolNames(toolNames: readonly string[]): string[] {
    return loadNativeLlmToolRegistry().filterRemovedLlmToolNames([...toolNames]);
}

/** Whether a repo may mark the tool "require approval" (never `ask_user`, chips, cards or removed tools). */
export function isLlmToolApprovalGateable(toolName: string): boolean {
    return loadNativeLlmToolRegistry().isLlmToolApprovalGateable(toolName);
}

/** Drop non-gateable, removed and repeated names from an approval-required list. */
export function filterApprovalRequiredLlmToolNames(toolNames: readonly string[]): string[] {
    return loadNativeLlmToolRegistry().filterApprovalRequiredLlmToolNames([...toolNames]);
}
