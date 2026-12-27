/**
 * The notes sync engine's native kernels: the mirror copy's decisions and the
 * reconcile's union merge, the commit messages, and every git command the
 * mirror runs ({@link runSyncGit}).
 *
 * Pinned by the `sync_mirror`, `sync_reconcile` and `sync_run` fixtures in
 * `rust/core/tests/fixtures`. These shapes alias `native-bindings.ts`,
 * generated from the `#[napi]` items in `rust/napi/src/notes_sync.rs`.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

export type NativeSyncMirrorPlanInput = Bindings.SyncMirrorPlanInput;
export type NativeSyncTreeFile = Bindings.SyncTreeFile;

/** One mirror step; paths are root-relative, `/`-separated, `''` for the root. */
export type NativeSyncMirrorOp =
    | { kind: 'mkdir'; path: string }
    | { kind: 'remove'; path: string; recursive: boolean }
    | { kind: 'copy'; path: string; src: string; compare: boolean };

export type NativeSyncMergeOutcome =
    | 'identical'
    | 'addedFromLocal'
    | 'keptFromRemote'
    | 'combined'
    | 'keptBothBinary';

export interface NativeSyncMergeEntry {
    path: string;
    outcome: NativeSyncMergeOutcome;
    localVariantPath?: string;
}

export interface NativeSyncMergePlan {
    entries: NativeSyncMergeEntry[];
    counts: Record<NativeSyncMergeOutcome, number>;
    combined: string[];
    flagged: string[];
}

const FUNCTIONS = [
    'planSyncMirror', 'planSyncUnionMerge', 'syncReconcileCommitMessage', 'syncResolutionCommitMessage',
    'syncResolutionStrategyLabel', 'syncGitRun',
] as const;

/** The exact addon slice the notes sync capability requires. */
export type NativeNotesSyncAddon = { [K in (typeof FUNCTIONS)[number]]: (typeof Bindings)[K] };

function isNotesSyncAddon(addon: unknown): addon is NativeNotesSyncAddon {
    const candidate = addon as NativeNotesSyncAddon | null;
    return !!candidate && FUNCTIONS.every(name => typeof candidate[name] === 'function');
}

/**
 * Load the notes sync capability.
 *
 * Throws {@link NativeAddonLoadError} for a missing, unloadable, or
 * capability-stale binary.
 */
export function loadNativeNotesSync(): NativeNotesSyncAddon {
    const addon = loadNativeAddon();
    if (isNotesSyncAddon(addon)) return addon;
    const { binaryPath } = nativeAddonStatus();
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${binaryPath} loaded but does not export the notes sync capability.\n` +
            'The binary predates it — rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** Plan a mirror copy of one tree snapshot over another. */
export function planSyncMirror(input: NativeSyncMirrorPlanInput): NativeSyncMirrorOp[] {
    return loadNativeNotesSync().planSyncMirror(input) as NativeSyncMirrorOp[];
}

/** Plan the reconcile's union merge of two trees keyed by POSIX path. */
export function planSyncUnionMerge(
    local: ReadonlyMap<string, Buffer>,
    remote: ReadonlyMap<string, Buffer>,
): NativeSyncMergePlan {
    const files = (tree: ReadonlyMap<string, Buffer>): NativeSyncTreeFile[] =>
        [...tree].map(([path, bytes]) => ({ path, bytes }));
    const plan = loadNativeNotesSync().planSyncUnionMerge(files(local), files(remote));
    return {
        entries: plan.entries.map(e => {
            const entry: NativeSyncMergeEntry = { path: e.path, outcome: e.outcome as NativeSyncMergeOutcome };
            if (e.localVariantPath !== undefined && e.localVariantPath !== null) {
                entry.localVariantPath = e.localVariantPath;
            }
            return entry;
        }),
        counts: { ...plan.counts },
        combined: plan.combined,
        flagged: plan.flagged,
    };
}

/** How a conflicted note was resolved in a steady-state tick. */
export type NativeSyncResolutionStrategy = 'ai' | 'simple' | 'keptRemoteFallback';

export interface NativeSyncResolvedFile {
    path: string;
    strategy: NativeSyncResolutionStrategy;
}

/** The message for the reconcile's single squashed commit. */
export function syncReconcileCommitMessage(opts: {
    localCount: number;
    remoteCount: number;
    plan: NativeSyncMergePlan;
}): string {
    return loadNativeNotesSync().syncReconcileCommitMessage(opts.localCount, opts.remoteCount, opts.plan);
}

/** How a strategy reads in the commit body and the UI. */
export function syncResolutionStrategyLabel(strategy: NativeSyncResolutionStrategy): string {
    return loadNativeNotesSync().syncResolutionStrategyLabel(strategy);
}

/** The message for a steady-state resolution commit. */
export function syncResolutionCommitMessage(files: readonly NativeSyncResolvedFile[]): string {
    return loadNativeNotesSync().syncResolutionCommitMessage([...files]);
}

// ── Git ─────────────────────────────────────────────────────────────────────

export type NativeSyncGitOp = Bindings.SyncGitOp;
export type NativeSyncGitAnswer = Bindings.SyncGitAnswer;

/**
 * Run one git operation in the sync mirror at `dir`: the commands the old
 * `SyncGitRepository` method ran, on the repository's `execGitAsync` route
 * (120 s and 10 MiB per command), with its rules for reading git's answer.
 * Rejects with `git <args> failed: <stderr>`.
 */
export function runSyncGit(dir: string, op: NativeSyncGitOp): Promise<NativeSyncGitAnswer> {
    return loadNativeNotesSync().syncGitRun(dir, op);
}
