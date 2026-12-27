/**
 * Notes roots and task roots of a workspace, computed in Rust
 * (`rust/core/src/notes_roots`).
 *
 * - Task roots: the managed `<dataDir>/repos/<id>/tasks` folder, the legacy
 *   `<repo>/.vscode/tasks` folder and the folders task settings add.
 * - Notes roots: the default managed root (`<dataDir>/repos/<id>/notes`),
 *   protected collections derived from the existing task roots (opaque
 *   `task:<sha256>` ids), and repository folders added as roots (the
 *   `additionalNotesRoots` preference), served by {@link createNotesRootOps}.
 *
 * Every rule, error string and path comparison (case-insensitive keys on
 * Windows) lives in Rust; pinned by
 * `rust/core/tests/fixtures/notes_roots/golden.json`. Path functions follow
 * this host's `path` flavour; the optional `platform` argument picks another,
 * for tests. There is no JavaScript fallback.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

export type NativeNotesRootsAddon = Pick<
    typeof Bindings,
    | 'resolveTaskRoot'
    | 'resolveAllTaskRoots'
    | 'taskRootPathComparisonKey'
    | 'canonicalizeExistingNotesDirectory'
    | 'resolveNotesRoot'
    | 'validateNotesRootPath'
    | 'encodeRootPath'
    | 'maxAdditionalNotesRoots'
    | 'removeNotesRoot'
>;

/** Load the notes roots capability, or throw a {@link NativeAddonLoadError}. */
export function loadNativeNotesRoots(): NativeNotesRootsAddon {
    const addon = loadNativeAddon() as Partial<NativeNotesRootsAddon> | null;
    if (typeof addon?.resolveNotesRoot === 'function' && typeof addon.removeNotesRoot === 'function') {
        return addon as NativeNotesRootsAddon;
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the notes roots capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

function flavour(platform: NodeJS.Platform | undefined): boolean | undefined {
    return platform === undefined ? undefined : platform === 'win32';
}

// ── Task roots ──────────────────────────────────────────────────────────────

export interface TaskRootInfo {
    /** Absolute path to the tasks directory, e.g. `<dataDir>/repos/ws-kss6a7/tasks`. */
    absolutePath: string;
    /** Workspace ID used as the repo identifier, e.g. "ws-kss6a7". */
    repoId: string;
    /** Value to pass as TasksViewerSettings.folderPath (same as absolutePath; task scans take absolute paths). */
    relativeFolderPath: string;
}

export interface TaskRootOptions {
    /** CoC data directory, typically ~/.coc */
    dataDir: string;
    /** Repository root path */
    rootPath: string;
    /** Workspace ID, e.g. "ws-kss6a7" */
    workspaceId: string;
}

export type ExistingTaskRootSource = 'primary' | 'legacy' | 'configured';

function taskRootOptions(options: TaskRootOptions): Bindings.NativeTaskRootOptions {
    return { dataDir: options.dataDir, rootPath: options.rootPath, workspaceId: options.workspaceId };
}

/** The repo-scoped task root `<dataDir>/repos/<workspaceId>/tasks`. Performs no file I/O. */
export function resolveTaskRoot(options: TaskRootOptions, platform?: NodeJS.Platform): TaskRootInfo {
    return loadNativeNotesRoots().resolveTaskRoot(taskRootOptions(options), flavour(platform));
}

/**
 * All task roots: the primary repo-scoped root plus every additional path
 * (absolute, or relative to the repository root), labelled `parent/basename`.
 */
export function resolveAllTaskRoots(
    options: TaskRootOptions,
    additionalPaths: string[],
    platform?: NodeJS.Platform,
): { absolutePath: string; label: string }[] {
    return loadNativeNotesRoots().resolveAllTaskRoots(taskRootOptions(options), additionalPaths, flavour(platform));
}

/**
 * The comparison key of a canonical path: `path.normalize`, lowercased when
 * `platform` is win32 (Windows paths compare case-insensitively).
 */
export function taskRootPathComparisonKey(
    canonicalPath: string,
    platform: NodeJS.Platform = process.platform,
): string {
    return loadNativeNotesRoots().taskRootPathComparisonKey(canonicalPath, platform === 'win32');
}

// ── Notes roots ─────────────────────────────────────────────────────────────

/** Maximum number of additional notes roots per workspace. */
export const MAX_ADDITIONAL_NOTES_ROOTS = 10;

export interface ResolvedNotesRoot {
    /** Absolute path to the notes root directory. */
    absolutePath: string;
    /** Whether this is the default managed root (under ~/.coc). */
    isDefault: boolean;
    /** Whether this root is a protected collection derived from task settings. */
    isTaskDerived?: boolean;
    /** The root identifier: 'default' for the managed root, or the relative path for repo-folder roots. */
    rootId: string;
}

export interface NotesRootResolveError {
    error: string;
    statusCode: number;
}

/** The canonical path of an existing directory, or undefined. */
export function canonicalizeExistingNotesDirectory(directoryPath: string): string | undefined {
    return loadNativeNotesRoots().canonicalizeExistingNotesDirectory(directoryPath) ?? undefined;
}

/**
 * Resolve the notes root for a workspace.
 *
 * @param dataDir - The CoC data directory (~/.coc)
 * @param workspaceRoot - Absolute path to the workspace git root
 * @param rootParam - The `root` query parameter value (undefined or 'default' = default root)
 * @param additionalRoots - The configured additional roots from preferences
 * @returns The resolved root info, or an error with its HTTP status (400 / 403)
 */
export function resolveNotesRoot(
    dataDir: string,
    workspaceId: string,
    workspaceRoot: string | undefined,
    rootParam: string | undefined,
    additionalRoots: string[] | undefined,
    platform?: NodeJS.Platform,
): ResolvedNotesRoot | NotesRootResolveError {
    const r = loadNativeNotesRoots().resolveNotesRoot(
        dataDir, workspaceId, workspaceRoot, rootParam, additionalRoots, flavour(platform),
    );
    if (r.error !== undefined && r.error !== null) return { error: r.error, statusCode: r.statusCode ?? 400 };
    return {
        absolutePath: r.absolutePath!,
        isDefault: r.isDefault!,
        isTaskDerived: r.isTaskDerived!,
        rootId: r.rootId!,
    };
}

/** Why a candidate notes root path cannot be added to preferences, or undefined. */
export function validateNotesRootPath(rootPath: string): string | undefined {
    if (!rootPath || typeof rootPath !== 'string') return 'Root path must be a non-empty string.';
    return loadNativeNotesRoots().validateNotesRootPath(rootPath) ?? undefined;
}

/** A filesystem-safe directory name: the sanitized path plus a short sha256 prefix. */
export function encodeRootPath(rootPath: string): string {
    return loadNativeNotesRoots().encodeRootPath(rootPath);
}
