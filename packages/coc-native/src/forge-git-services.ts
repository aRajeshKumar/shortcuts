/**
 * `WorkingTreeService`, `GitRangeService` and the local patch loaders
 * (`loadRangePatch`, `loadWorkingTreePatch`, ...). Were forge's
 * `git/working-tree-service.ts`, `git/git-range-service.ts` and
 * `diff/{local-patch,remote-patch,diff-utils}.ts`.
 *
 * Every method is one call into `rust/core/src/forge_git/services.rs`, which
 * runs git on the host or, for a repository inside a WSL distro, through
 * `wsl.exe`, and processes patches in Rust. This wrapper keeps the old
 * shapes, turns an `AbortSignal` into a native cancellation, forwards the
 * lines an operation logged to the registered git logger, and keeps the
 * per-instance default-branch cache. Supplied (pull-request) patches stay
 * here because their bytes come from a JavaScript callback.
 */

import { logGitService } from './branch-service';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['forgeGitServices', 'ForgeGitCancellation'] as const;

type NativeGitServicesAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function loadNativeGitServices(): NativeGitServicesAddon {
    const addon = loadNativeAddon() as Partial<NativeGitServicesAddon> | null;
    if (addon && FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return addon as NativeGitServicesAddon;
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the git services capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// ── Types (were forge's git/types.ts and diff/types.ts) ─────────────────────

/** Git change status types matching git's porcelain output. */
export type GitChangeStatus = Bindings.GitCommitFile['status'];

/** A file entry in a patch (without its text). */
export interface DiffFileEntry {
    /** Relative path to the file within the repository. */
    path: string;
    /** Original path before rename/copy (only set for renames/copies). */
    originalPath?: string;
    status: GitChangeStatus;
    additions?: number;
    deletions?: number;
    isBinary?: boolean;
}

/** The diff content for one file or a whole patch. */
export type DiffContent = Bindings.PatchContent;

/** Aggregate statistics for a patch. */
export type DiffSummary = Bindings.PatchSummary;

export interface LocalPatchOptions {
    /** Truncate the content after this many lines (`DiffContent.truncated`). */
    maxLines?: number;
    /** Context lines around each hunk (git's `-U<n>`). */
    contextLines?: number;
    /** Cancels this read without revoking other requests sharing its Rust store. */
    signal?: AbortSignal;
}

/** A loaded local patch: files sorted by path, each file's text, and the whole patch. */
export interface LocalPatch {
    files: DiffFileEntry[];
    contentByPath: Map<string, DiffContent>;
    content: DiffContent;
    summary: DiffSummary;
}

// ── The crossing ────────────────────────────────────────────────────────────

interface Envelope<T> {
    result?: T;
    error?: string;
    logs: Array<{ message: string; error?: string }>;
}

async function call<T>(repoRoot: string, op: string, input: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const native = loadNativeGitServices();
    const cancellation = signal ? new native.ForgeGitCancellation() : undefined;
    const abort = () => cancellation?.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    let envelope: Envelope<T>;
    try {
        envelope = JSON.parse(await native.forgeGitServices(repoRoot, op, JSON.stringify(input), cancellation)) as Envelope<T>;
    } finally {
        signal?.removeEventListener('abort', abort);
    }
    for (const line of envelope.logs) {
        logGitService('Git', line.message, line.error === undefined ? undefined : new Error(line.error));
    }
    signal?.throwIfAborted();
    if (envelope.error !== undefined) throw new Error(envelope.error);
    return envelope.result as T;
}

type WirePatch = Omit<LocalPatch, 'contentByPath'> & { contentByPath: Array<[string, DiffContent]> };

function toLocalPatch(wire: WirePatch): LocalPatch {
    return { ...wire, contentByPath: new Map(wire.contentByPath) };
}

function patchInput(filePath: string | undefined, options: LocalPatchOptions | undefined): Record<string, unknown> {
    return { filePath, options: { contextLines: options?.contextLines, maxLines: options?.maxLines } };
}

/** `git show` of a commit (first-parent for merges). */
export async function loadCommitShowPatch(root: string, commit: string, filePath?: string, options?: LocalPatchOptions): Promise<LocalPatch> {
    return toLocalPatch(await call<WirePatch>(root, 'patch.loadCommitShowPatch', { commit, ...patchInput(filePath, options) }, options?.signal));
}
