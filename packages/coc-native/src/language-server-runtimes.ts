/**
 * Language-server runtime adapters, run natively
 * (`rust/core/src/language_servers/runtimes/`): which executable, arguments,
 * TypeScript library, Python interpreter and project root each built-in
 * preset starts with on this host, and the one-click installer's commands.
 * Was coc's `server/language-servers/{adapters,typescript-adapter,
 * python-adapter,rust-adapter,clangd-adapter,symbols-adapter,
 * toolchain-adapter,installer}.ts`; the answers and texts are the same.
 *
 * Every probe the TypeScript took as an injectable `deps` callback still is
 * one: a probe the caller passes is asked of the caller, the rest run
 * natively. `resolveBundled` (Node's `require.resolve`) and
 * `resolveSymbolsLspBinary` are always answered here. Host paths in a
 * result never belong in a browser payload; labels and notes are safe.
 */

import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LanguageServerDefinition, LanguageServerJsonValue as JsonValue } from './language-servers';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { symbolsLspStatus } from './symbols-lsp';

/** Every probe and host fact an adapter may take from its caller. */
export interface LanguageServerRuntimeDeps {
    /** Existence check, injectable so tests need no fixture tree on disk. */
    exists?: (candidate: string) => boolean;
    /** Reads and parses a JSON file, returning undefined when unusable. */
    readJson?: (file: string) => unknown;
    /** Reads a text file (a Cargo or npm manifest), undefined when unreadable. */
    readFile?: (file: string) => string | undefined;
    isExecutable?: (candidate: string) => boolean;
    realpath?: (candidate: string) => string | undefined;
    readDir?: (directory: string) => string[];
    /** Resolves a specifier against CoC's own installation. */
    resolveBundled?: (specifier: string) => string | undefined;
    /** Absolute path of the bundled `coc-symbols-lsp`, if present. */
    resolveSymbolsLspBinary?: () => string | undefined;
    resolveOnPath?: (command: string) => string | undefined;
    runRustupWhich?: (rootPath: string, timeoutMs: number) => string | undefined;
    isRustupProxy?: (candidate: string) => boolean;
    /** Effective environment, including workspace search paths. Defaults to `process.env`. */
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    pathApi?: path.PlatformPath;
    /** Node executable used to run a resolved JavaScript entry point. */
    nodePath?: string;
    homeDir?: string;
    /** CoC data dir: managed installs and the symbol index live beneath it. */
    dataDir?: string;
    /** Workspace whose symbol index a session serves. */
    workspaceId?: string;
}

/** The slice of the addon this capability needs. */
export interface NativeLanguageServerRuntimesAddon {
    languageServerRuntime: typeof Bindings.languageServerRuntime;
}

function isRuntimesAddon(addon: unknown): addon is NativeLanguageServerRuntimesAddon {
    return typeof (addon as Record<string, unknown> | null)?.languageServerRuntime === 'function';
}

let cached: NativeLanguageServerRuntimesAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeLanguageServerRuntimes(): NativeLanguageServerRuntimesAddon {
    if (cached) return cached;
    const addon = loadNativeAddon();
    if (isRuntimesAddon(addon)) return (cached = addon);
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the language server runtimes capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// `__filename`: this package compiles to CommonJS.
const bundledRequire = createRequire(__filename);

function defaultResolveBundled(specifier: string): string | undefined {
    try {
        return bundledRequire.resolve(specifier);
    } catch {
        return undefined;
    }
}

const PROBES = [
    'exists',
    'readJson',
    'readFile',
    'isExecutable',
    'realpath',
    'readDir',
    'resolveBundled',
    'resolveSymbolsLspBinary',
    'resolveOnPath',
    'runRustupWhich',
    'isRustupProxy',
] as const;

type Probe = (typeof PROBES)[number];
type ProbeFunctions = { [K in Probe]?: (...args: never[]) => unknown };

function context(deps: LanguageServerRuntimeDeps): Record<string, unknown> {
    const env = deps.env ?? process.env;
    return {
        cwd: process.cwd(),
        hostPlatform: process.platform,
        platform: deps.platform ?? process.platform,
        pathWin32: deps.pathApi === undefined ? null : deps.pathApi === path.win32,
        env: {
            path: env.PATH ?? env.Path ?? env.path,
            pathext: env.PATHEXT,
            appdata: env.APPDATA,
            programFiles: env.ProgramFiles,
            programFilesX86: env['ProgramFiles(x86)'],
            gobin: env.GOBIN,
            gopath: env.GOPATH,
            javaHome: env.JAVA_HOME,
        },
        spawnEnv: deps.env
            ? Object.keys(deps.env)
                  .filter((key) => deps.env![key] !== undefined)
                  .map((key) => [key, deps.env![key]])
            : null,
        nodePath: deps.nodePath ?? process.execPath,
        homeDir: deps.homeDir ?? os.homedir(),
        dataDir: deps.dataDir ?? null,
        workspaceId: deps.workspaceId ?? null,
    };
}

function answerProbe(fns: ProbeFunctions, name: Probe, args: string[]): unknown {
    const fn = fns[name] as ((...args: unknown[]) => unknown) | undefined;
    if (!fn) return undefined;
    switch (name) {
        case 'exists':
        case 'isExecutable':
        case 'isRustupProxy':
            return !!fn(args[0]);
        case 'readJson':
            return fn(args[0]);
        case 'readDir': {
            const entries = fn(args[0]);
            return Array.isArray(entries) ? entries.map(String) : entries;
        }
        case 'resolveSymbolsLspBinary':
            return asString(fn());
        case 'runRustupWhich':
            return asString(fn(args[0], Number(args[1])));
        default:
            return asString(fn(args[0]));
    }
}

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * One adapter question. Probes the caller passed are answered by the caller;
 * an exception from one propagates exactly where the TypeScript let it.
 */
function call<T>(op: string, request: Record<string, unknown>, deps: LanguageServerRuntimeDeps = {}): T {
    const fns: ProbeFunctions = {
        ...deps,
        resolveBundled: deps.resolveBundled ?? defaultResolveBundled,
        resolveSymbolsLspBinary: deps.resolveSymbolsLspBinary ?? (() => symbolsLspStatus().binaryPath),
    };
    const injected = PROBES.filter((name) => typeof fns[name] === 'function');
    let thrown: { error: unknown } | undefined;
    const host = (probe: string): string => {
        const [name, ...args] = JSON.parse(probe) as [Probe, ...string[]];
        try {
            return JSON.stringify({ value: answerProbe(fns, name, args) ?? null });
        } catch (error) {
            thrown = { error };
            return '{"thrown":true}';
        }
    };
    const reply = JSON.parse(
        loadNativeLanguageServerRuntimes().languageServerRuntime(
            op,
            JSON.stringify({ ctx: context(deps), ...request }),
            injected,
            host,
        ),
    ) as { value?: unknown; thrown?: true };
    if (reply.thrown) {
        throw thrown?.error;
    }
    return (reply.value ?? undefined) as T;
}

/** `null` and absent keys back to `undefined`, as the TypeScript returned them. */
const orUndefined = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

// ------------------------------------------------------------------ dispatch

/** What `prepareDefinitionForRoot` applies for a claimed definition. */
export interface PreparedLanguageServerRuntime {
    adapter: 'typescript' | 'rust' | 'python' | 'coc-symbols' | 'clangd' | 'toolchain';
    command: string;
    args: string[];
    initializationOptions?: JsonValue;
    settings?: JsonValue;
    /** The server reports diagnostics only when asked for them. */
    pullDiagnostics?: true;
    /** Variables set on top of the server's environment. */
    envAdd?: [string, string][];
    runtimeLabel: string;
    commandLabel: string;
    notes?: string[];
    recoveryCommand?: string;
}

/**
 * The runtime of the adapter that claims a definition: a built-in preset
 * still pointing at its own command. Undefined for anything else, which
 * starts exactly as configured.
 */
export function prepareLanguageServerRuntime(
    definition: LanguageServerDefinition,
    rootPath: string,
    deps: LanguageServerRuntimeDeps = {},
): PreparedLanguageServerRuntime | undefined {
    return orUndefined(call<PreparedLanguageServerRuntime | null>('prepare', { definition, rootPath }, deps));
}

/** The project root a definition's server starts in for one file. */
export function resolveLanguageServerDefinitionRoot(
    definition: LanguageServerDefinition,
    workspaceRoot: string,
    relativePath: string,
    deps: LanguageServerRuntimeDeps = {},
): string {
    return call<string>('resolveRoot', { definition, workspaceRoot, relativePath }, deps);
}

export type RustRuntimeOrigin = 'rustup' | 'path' | 'unavailable';

export interface RustRuntime {
    command: string;
    args: string[];
    origin: RustRuntimeOrigin;
    label: string;
    notes: string[];
    recoveryCommand?: string;
}

export type RustRuntimeDeps = Pick<
    LanguageServerRuntimeDeps,
    'runRustupWhich' | 'resolveOnPath' | 'isRustupProxy' | 'readFile' | 'env'
>;

/** rust-analyzer from `rustup which` in the project root, then PATH. */
export function resolveRustRuntime(
    definition: LanguageServerDefinition,
    rootPath: string,
    deps: RustRuntimeDeps = {},
): RustRuntime {
    return call<RustRuntime>('rust.resolve', { definition, rootPath }, deps);
}

// -------------------------------------------------------------------- Python

export type PythonRuntimeOrigin = 'project' | 'bundled' | 'path' | 'unavailable';

export interface PythonRuntime {
    command: string;
    args: string[];
    origin: PythonRuntimeOrigin;
    label: string;
}

export type PythonRuntimeDeps = Pick<
    LanguageServerRuntimeDeps,
    'exists' | 'isExecutable' | 'realpath' | 'resolveBundled' | 'resolveOnPath' | 'env' | 'nodePath' | 'pathApi' | 'platform'
>;

/** Pyright: the project's, CoC's, then PATH; run through Node, never a shim. */
export function resolvePythonRuntime(
    definition: LanguageServerDefinition,
    rootPath: string,
    deps: PythonRuntimeDeps = {},
): PythonRuntime {
    return call<PythonRuntime>('python.resolve', { definition, rootPath }, deps);
}

// -------------------------------------------------------------------- clangd

export type ClangdRuntimeOrigin = 'path' | 'well-known' | 'unavailable';

export interface ClangdRuntime {
    command: string;
    args: string[];
    origin: ClangdRuntimeOrigin;
    label: string;
    notes?: string[];
    recoveryCommand?: string;
}

export type ClangdRuntimeDeps = Pick<
    LanguageServerRuntimeDeps,
    'exists' | 'isExecutable' | 'readDir' | 'resolveOnPath' | 'platform' | 'env'
>;

/** clangd on PATH, then where LLVM installs it on this platform. */
export function resolveClangdRuntime(definition: LanguageServerDefinition, deps: ClangdRuntimeDeps = {}): ClangdRuntime {
    return call<ClangdRuntime>('clangd.resolve', { definition }, deps);
}

/** Where a workspace's symbol index lives: `<dataDir>/repos/<id>/symbol-index.sqlite`. */
export function symbolIndexDatabasePath(dataDir: string, workspaceId: string): string {
    return call<string>('symbols.databasePath', { dataDir }, { workspaceId });
}

export type InstallerDeps = Pick<LanguageServerRuntimeDeps, 'platform' | 'env' | 'resolveOnPath' | 'exists' | 'nodePath'>;

export interface InstallCommand {
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
}

interface NativeInstallCommand {
    command: string;
    args: string[];
    envAdd: [string, string][];
}

function withEnv(native: NativeInstallCommand, deps: InstallerDeps): InstallCommand {
    const env = deps.env ?? process.env;
    return {
        command: native.command,
        args: native.args,
        env: native.envAdd.length > 0 ? { ...env, ...Object.fromEntries(native.envAdd) } : env,
    };
}

/**
 * The process that installs `definitionId` into `root`, or undefined when
 * there is no installer or its package manager is missing.
 */
export function buildInstallCommand(definitionId: string, root: string, deps: InstallerDeps = {}): InstallCommand | undefined {
    const native = orUndefined(call<NativeInstallCommand | null>('installer.buildCommand', { definitionId, root }, deps));
    return native && withEnv(native, deps);
}

// ---------------------------------------------------- workspace configuration

/** Workspace language-server configuration, as `language-servers.json` holds it. */
export interface LanguageServerConfigShape {
    definitions: LanguageServerDefinition[];
    searchPaths?: string[];
    disabled?: string[];
}

export interface LanguageServerConfigIssue {
    filePath: string;
    kind: 'invalid-json' | 'invalid-shape' | 'invalid-definition' | 'invalid-search-path' | 'invalid-disabled';
    message: string;
}
