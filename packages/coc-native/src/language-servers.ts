/**
 * Language-server definitions, run natively (`rust/core/src/language_servers/`):
 * the built-in presets and the environment a server starts with.
 *
 * Definitions cross the boundary as JSON text, so key order and free-form values
 * (`initializationOptions`, `settings`) come back as they went in.
 */

import * as os from 'node:os';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** JSON value accepted for initialization options and server settings. */
export type LanguageServerJsonValue =
    | string
    | number
    | boolean
    | null
    | LanguageServerJsonValue[]
    | { [key: string]: LanguageServerJsonValue };

/**
 * Language-neutral description of a standard LSP server. Language-specific
 * details (executable resolution, language-id mapping, settings) live in the
 * definition itself so shared editor and transport code stays generic.
 */
export interface LanguageServerDefinition {
    /** Stable identifier, unique within a workspace. */
    id: string;
    /** Human-readable name shown in settings and status. */
    displayName: string;
    /** LSP language ids this server serves, e.g. `['typescript', 'typescriptreact']`. */
    languageIds: string[];
    /** Glob patterns matched against the workspace-relative file path. */
    filePatterns: string[];
    /** Executable name or absolute path. Never a shell command line. */
    command: string;
    /** Structured argument vector. Passed to the process without a shell. */
    args: string[];
    /** File names that mark a project root, most specific first. */
    rootMarkers: string[];
    /** Maps a lowercase file extension (with dot) to an LSP language id. */
    extensionLanguageIds?: Record<string, string>;
    /** Sent in the LSP `initialize` request. */
    initializationOptions?: LanguageServerJsonValue;
    /** Sent in `workspace/didChangeConfiguration`. */
    settings?: LanguageServerJsonValue;
    /** Higher wins when several definitions match one document. Defaults to 0. */
    priority?: number;
    /** Process identity boundary. Defaults to one process per editing session and root. */
    sessionScope?: 'editing-session' | 'workspace';
    /** Maximum live processes for this definition in one workspace. */
    maxSessions?: number;
    /** Per-request timeout for this definition. */
    requestTimeoutMs?: number;
    /** Stop an unreferenced process after this idle interval. */
    idleTimeoutMs?: number;
    /**
     * Whether a workspace-wide symbol query (Go To All) starts this server.
     * Defaults to true. False for servers with no useful workspace symbols.
     */
    workspaceSymbols?: boolean;
    /** True for definitions shipped with CoC. Built-ins can be overridden, not deleted. */
    builtIn?: boolean;
}

/** A single field-level validation failure, addressed by dotted path. */
export interface LanguageServerDefinitionError {
    /** Dotted field path, e.g. `args.1` or `command`. */
    field: string;
    message: string;
}

/** The slice of the addon this capability needs. */
export interface NativeLanguageServersAddon {
    normalizeLanguageServerPath: typeof Bindings.normalizeLanguageServerPath;
    languageServerFileExtension: typeof Bindings.languageServerFileExtension;
    matchesLanguageServerPattern: typeof Bindings.matchesLanguageServerPattern;
    bestLanguageServerPattern: typeof Bindings.bestLanguageServerPattern;
    languageServerPatternSpecificity: typeof Bindings.languageServerPatternSpecificity;
    selectLanguageServersForFile: typeof Bindings.selectLanguageServersForFile;
    selectLanguageServersForWorkspace: typeof Bindings.selectLanguageServersForWorkspace;
    resolveLanguageServerLanguageId: typeof Bindings.resolveLanguageServerLanguageId;
    languageServerRootProbes: typeof Bindings.languageServerRootProbes;
    resolveLanguageServerRoot: typeof Bindings.resolveLanguageServerRoot;
    languageServerBuiltInDefinitions: typeof Bindings.languageServerBuiltInDefinitions;
    languageServerToolchainPresetIds: typeof Bindings.languageServerToolchainPresetIds;
    mergeLanguageServerDefinitions: typeof Bindings.mergeLanguageServerDefinitions;
    validateLanguageServerDefinitionJson: typeof Bindings.validateLanguageServerDefinitionJson;
    validateLanguageServerDefinitionsJson: typeof Bindings.validateLanguageServerDefinitionsJson;
    validateLanguageServerSearchPaths: typeof Bindings.validateLanguageServerSearchPaths;
    languageServerPathEntry: typeof Bindings.languageServerPathEntry;
    detectLanguageServerLanguages: typeof Bindings.detectLanguageServerLanguages;
    languageServerDetectionLimits: typeof Bindings.languageServerDetectionLimits;
}

const REQUIRED: readonly (keyof NativeLanguageServersAddon)[] = [
    'normalizeLanguageServerPath',
    'languageServerFileExtension',
    'matchesLanguageServerPattern',
    'bestLanguageServerPattern',
    'languageServerPatternSpecificity',
    'selectLanguageServersForFile',
    'selectLanguageServersForWorkspace',
    'resolveLanguageServerLanguageId',
    'languageServerRootProbes',
    'resolveLanguageServerRoot',
    'languageServerBuiltInDefinitions',
    'languageServerToolchainPresetIds',
    'mergeLanguageServerDefinitions',
    'validateLanguageServerDefinitionJson',
    'validateLanguageServerDefinitionsJson',
    'validateLanguageServerSearchPaths',
    'languageServerPathEntry',
    'detectLanguageServerLanguages',
    'languageServerDetectionLimits',
];

function isLanguageServersAddon(addon: unknown): addon is NativeLanguageServersAddon {
    const candidate = addon as Record<string, unknown> | null;
    return !!candidate && REQUIRED.every((name) => typeof candidate[name] === 'function');
}

let cached: NativeLanguageServersAddon | undefined;

/** Required language-server capability; a missing or stale addon is a hard error. */
export function loadNativeLanguageServers(): NativeLanguageServersAddon {
    if (cached) return cached;
    const addon = loadNativeAddon();
    if (isLanguageServersAddon(addon)) return (cached = addon);
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the language servers capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// ------------------------------------------------------------------- presets

let builtIns: LanguageServerDefinition[] | undefined;

function presets(): LanguageServerDefinition[] {
    builtIns ??= JSON.parse(loadNativeLanguageServers().languageServerBuiltInDefinitions()) as LanguageServerDefinition[];
    return builtIns;
}

/**
 * Definitions shipped with CoC, in preset order: TypeScript, Rust, Python,
 * clangd, the `coc-symbols` index, then the toolchain presets. Callers must
 * not mutate the returned objects.
 */
export function builtInLanguageServerDefinitions(): LanguageServerDefinition[] {
    return [...presets()];
}

/** The built-in preset with this id. Throws for an id CoC does not ship. */
export function languageServerPreset(id: string): LanguageServerDefinition {
    const preset = presets().find((definition) => definition.id === id);
    if (!preset) throw new Error(`Unknown language-server preset "${id}"`);
    return preset;
}

export interface SearchPathPlatform {
    platform?: NodeJS.Platform;
}

export interface LanguageServerEnvOptions extends SearchPathPlatform {
    /** Inherited environment. Defaults to `process.env`. */
    env?: NodeJS.ProcessEnv;
    /** Home folder used to expand `~`. Defaults to `os.homedir()`. */
    homeDir?: string;
}

/**
 * Environment for discovery and server processes. Returns `undefined` when
 * the workspace adds nothing, so callers inherit the environment unchanged.
 *
 * The PATH key keeps the inherited spelling (`Path` on Windows). Inherited
 * PATH entries follow the configured ones, and a missing inherited PATH yields
 * just the configured folders.
 */
export function buildLanguageServerEnv(
    searchPaths: readonly string[] | undefined,
    options: LanguageServerEnvOptions = {},
): NodeJS.ProcessEnv | undefined {
    if (!searchPaths || searchPaths.length === 0) {
        return undefined;
    }
    const baseEnv = options.env ?? process.env;
    const entry = loadNativeLanguageServers().languageServerPathEntry(
        [...searchPaths],
        (options.platform ?? process.platform) === 'win32',
        Object.keys(baseEnv).map((key) => ({ key, value: baseEnv[key] })),
        options.homeDir ?? os.homedir(),
    );
    return entry ? { ...baseEnv, [entry.key]: entry.value } : undefined;
}
