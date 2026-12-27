/**
 * Dashboard preferences, run natively (`rust/core/src/preferences/`): the
 * global file (`<dataDir>/preferences.json`, `{ global }`) and each repo's
 * file (`<dataDir>/repos/<workspaceId>/preferences.json`), read with their
 * validation and written atomically.
 *
 * Values cross as JSON text. Callers pass the LLM tool lists that validation
 * filters with as a {@link PreferencesToolPolicy}.
 */

import * as path from 'node:path';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** Per-mode last-used skill names (array supports multi-skill combinations). */
export interface LastSkillsByMode {
    task?: string[];
    ask?: string[];
}

/** Per-mode last-used AI model names. */
export interface LastModelsByMode {
    task?: string;
    ask?: string;
    /** Default model for note-chat sessions. */
    note?: string;
}

/** Mode keys for the per-repo default model overrides. */
export type DefaultModelMode = 'task' | 'ask' | 'note' | 'schedule' | 'followUp' | 'memory' | 'quickAsk';

/** Per-mode default model overrides. Take precedence over the repo-wide defaultModel. */
export type DefaultModelsByMode = { [K in DefaultModelMode]?: string };

/** A single saved run-script template. */
export interface ScriptTemplateEntry {
    id: string;
    name: string;
    scriptPath: string;
    args?: string;
    workingDirectory?: string;
    model?: string;
    pauseOnFailure?: boolean;
}

/** A single saved skill/model template. */
export interface SkillTemplateEntry {
    id: string;
    name?: string;
    model: string;
    mode: 'ask' | 'task';
    skills: string[];
}

/** Per-repository UI preferences. Unknown keys are dropped on validation. */
export interface PerRepoPreferences {
    /** @deprecated Use lastModels instead. Kept for backward compatibility on read. */
    lastModel?: string;
    lastModels?: LastModelsByMode;
    lastDepth?: 'deep' | 'normal';
    lastEffort?: 'very-low' | 'low' | 'medium' | 'high';
    lastSkills?: LastSkillsByMode;
    skillUsageMap?: Record<string, string>;
    commitSkillUsageMap?: Record<string, string>;
    linkedRepoIds?: string[];
    scriptTemplates?: ScriptTemplateEntry[];
    skillTemplates?: SkillTemplateEntry[];
    filesViewMode?: 'flat' | 'tree';
    notesGit?: {
        enabled: boolean;
        autoCommit?: { enabled: boolean; intervalMs?: number };
        /** Origin for "Reset from origin"; trimmed, blank collapses to unset. */
        remoteUrl?: string;
        /** Branch to reset from; `main` at reset time when unset. */
        branch?: string;
    };
    activityFilters?: { statusFilter?: string; typeFilter?: string };
    disabledLlmTools?: string[];
    approvalRequiredLlmTools?: string[];
    /** Approval opt-outs for current defaults and the retained mcp_call opt-out. */
    approvalOptOutLlmTools?: string[];
    defaultModel?: string;
    defaultModels?: DefaultModelsByMode;
    lastChatProvider?: 'copilot' | 'codex' | 'claude' | 'freehand' | 'auto';
    maxRalphIterations?: number;
    additionalNotesRoots?: string[];
    sync?: { gitRemote?: string; intervalMinutes?: number };
    autoPull?: { enabled: boolean; intervalMinutes: number };
    dreams?: { enabled?: boolean };
    enabledMcpTools?: Record<string, string[]>;
}

/** Global (cross-repo) UI preferences. Unknown keys are dropped on validation. */
export interface GlobalPreferences {
    theme?: 'light' | 'dark' | 'auto';
    /** Language of the dashboard and desktop app (coc-shared/i18n). Absent or 'auto' follows the device. */
    language?: 'auto' | 'en' | 'zh-Hans';
    /** Display order of repository groups (normalizedUrl or `workspace:{id}`). */
    gitGroupOrder?: string[];
    /** Display order of individual repository tabs by workspace ID. */
    repoTabOrder?: string[];
    /** Most recently used remote groups in the remote shell (at most 8). */
    recentRemotes?: string[];
    /** Pinned scopes, `repo:<groupKey>` or `group:<workspaceId>` (at most 8). */
    pinnedScopes?: string[];
    hasSeenWelcome?: boolean;
    onboardingProgress?: {
        hasUsedChat?: boolean;
        hasRunWorkflow?: boolean;
        settingsVisited?: boolean;
        dismissed?: boolean;
        hasCompletedTour?: boolean;
    };
    dismissedTips?: string[];
    activityFilters?: { workspace?: string; myWorkExcludedTypes?: string[] };
    diffWordWrap?: boolean;
    /** Per-handler overrides; `true` or absent = enabled. */
    linkHandlers?: Record<string, boolean>;
    promptAutocomplete?: {
        enabled: boolean;
        ai?: {
            enabled?: boolean;
            model?: string;
            debounceMs?: number;
            timeoutMs?: number;
            maxHistoryItems?: number;
            maxCompletionChars?: number;
            includeGlobalHistory?: boolean;
        };
    };
}

/** Top-level structure of the global preferences file on disk. */
export interface PreferencesFile {
    global?: GlobalPreferences;
    /** Names of the skills turned off everywhere. */
    globalDisabledSkills?: string[];
}

/** The tool-registry lists and notes-root limit that validation filters with. */
export interface PreferencesToolPolicy {
    /** Tools that no longer exist; dropped from every tool list. */
    removedLlmTools: readonly string[];
    /** Tools that can never require approval. */
    nonGateableLlmTools: readonly string[];
    /** Tools that require approval unless the repo opts out. */
    defaultApprovalRequiredLlmTools: readonly string[];
    /** Most `additionalNotesRoots` kept. */
    maxAdditionalNotesRoots: number;
}

// ── Constants ───────────────────────────────────────────────────────────────

/** Name of the preferences file within the data directory and each repo's directory. */
export const PREFERENCES_FILE_NAME = 'preferences.json';

// ── Addon ───────────────────────────────────────────────────────────────────

/** The slice of the addon this capability needs. */
export interface NativePreferencesAddon {
    validatePerRepoPreferencesJson: typeof Bindings.validatePerRepoPreferencesJson;
    validateGlobalPreferencesJson: typeof Bindings.validateGlobalPreferencesJson;
    normalizeGlobalPreferencesForReadJson: typeof Bindings.normalizeGlobalPreferencesForReadJson;
    applyRepoPreferencesPatchJson: typeof Bindings.applyRepoPreferencesPatchJson;
    applyGlobalPreferencesPatchJson: typeof Bindings.applyGlobalPreferencesPatchJson;
    readPreferencesFile: typeof Bindings.readPreferencesFile;
    readGlobalPreferencesFile: typeof Bindings.readGlobalPreferencesFile;
    writePreferencesFile: typeof Bindings.writePreferencesFile;
    readRepoPreferencesFile: typeof Bindings.readRepoPreferencesFile;
    writeRepoPreferencesFile: typeof Bindings.writeRepoPreferencesFile;
    resolveRepoDefaultModel: typeof Bindings.resolveRepoDefaultModel;
}

const ADDON_FUNCTIONS: Array<keyof NativePreferencesAddon> = [
    'validatePerRepoPreferencesJson', 'validateGlobalPreferencesJson', 'normalizeGlobalPreferencesForReadJson',
    'applyRepoPreferencesPatchJson', 'applyGlobalPreferencesPatchJson', 'readPreferencesFile',
    'readGlobalPreferencesFile', 'writePreferencesFile', 'readRepoPreferencesFile', 'writeRepoPreferencesFile',
    'resolveRepoDefaultModel',
];

function isPreferencesAddon(addon: unknown): addon is NativePreferencesAddon {
    const candidate = addon as Record<string, unknown> | null;
    return !!candidate && ADDON_FUNCTIONS.every(name => typeof candidate[name] === 'function');
}

let cached: NativePreferencesAddon | undefined;

/** Required preferences capability; a missing or stale addon is a hard error. */
export function loadNativePreferences(): NativePreferencesAddon {
    if (cached) return cached;
    const addon = loadNativeAddon();
    if (isPreferencesAddon(addon)) return (cached = addon);
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the preferences capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** `JSON.stringify`, with `undefined` sent as `null` (both validate to `{}`). */
const toJson = (value: unknown): string => JSON.stringify(value) ?? 'null';

function toPolicy(policy: PreferencesToolPolicy): Bindings.PreferencesToolPolicy {
    return {
        removedLlmTools: [...policy.removedLlmTools],
        nonGateableLlmTools: [...policy.nonGateableLlmTools],
        defaultApprovalRequiredLlmTools: [...policy.defaultApprovalRequiredLlmTools],
        maxAdditionalNotesRoots: policy.maxAdditionalNotesRoots,
    };
}

function globalFilePath(dataDir: string): string {
    return path.join(dataDir, PREFERENCES_FILE_NAME);
}

/** `<dataDir>/repos/<workspaceId>/preferences.json`, as forge's `getRepoDataPath` builds it. */
function repoFilePath(dataDir: string, workspaceId: string): string {
    return path.join(dataDir, 'repos', workspaceId, PREFERENCES_FILE_NAME);
}

// ── Files ───────────────────────────────────────────────────────────────────

/** The global preferences file; `{}` when it is missing or invalid. */
export function readPreferences(dataDir: string): PreferencesFile {
    return JSON.parse(loadNativePreferences().readPreferencesFile(globalFilePath(dataDir))) as PreferencesFile;
}

/**
 * Write the global preferences file as given (atomic write-then-rename; creates the data dir).
 * Throws when `coc-server` owns the store; use {@link updatePreferences}.
 */
export function writePreferences(dataDir: string, data: PreferencesFile): void {
    loadNativePreferences().writePreferencesFile(globalFilePath(dataDir), toJson(data));
}

/** A repo's validated preferences; `{}` when the file is missing or invalid. */
export function readRepoPreferences(dataDir: string, workspaceId: string, policy: PreferencesToolPolicy): PerRepoPreferences {
    return JSON.parse(loadNativePreferences().readRepoPreferencesFile(repoFilePath(dataDir, workspaceId), toPolicy(policy))) as PerRepoPreferences;
}

/**
 * Validate and write a repo's preferences (atomic; creates the directory). Returns what was written.
 * Throws when `coc-server` owns the store; use {@link updateRepoPreferences}.
 */
export function writeRepoPreferences(
    dataDir: string,
    workspaceId: string,
    data: PerRepoPreferences,
    policy: PreferencesToolPolicy,
): PerRepoPreferences {
    return JSON.parse(loadNativePreferences().writeRepoPreferencesFile(
        repoFilePath(dataDir, workspaceId), toJson(data), toPolicy(policy),
    )) as PerRepoPreferences;
}
