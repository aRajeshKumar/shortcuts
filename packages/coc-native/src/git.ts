/**
 * The `git` capability of the addon: git reads on a libuv worker, for
 * `scripts/bench-git.mjs`.
 *
 * These shapes alias `native-bindings.ts`, generated from the `#[napi]` items
 * in `rust/napi/src/git.rs`.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/**
 * Every function the capability is made of.
 *
 * Checking all of them, rather than one as a marker, is what makes a binary
 * built before a later slice fail at load with a rebuild instruction instead of
 * at the first call with `undefined is not a function`.
 */
const GIT_EXPORTS = [
    'openGitPatchStore',
    'execGit',
    'gitStatusEntries',
    'gitLogCommits',
    'gitCommitFiles',
    'gitRangeResolveBaseRef',
    'gitRangeMergeBase',
    'gitRangeCountAhead',
    'gitRepositoryStatus',
    'gitBranchStatus',
    'gitCurrentBranchName',
    'gitUpstreamConfig',
    'gitListBranches',
    'gitDetectRemoteUrl',
    'gitDiscoverRepoRoot',
    'gitResolvedGitDir',
    'gitDiffNoIndex',
] as const;

/** Runtime capability admission and compile-time signatures share one export list. */
export type NativeGitAddon = { [K in typeof GIT_EXPORTS[number]]: typeof Bindings[K] };

/** Whether the loaded module actually exposes the git capability. */
function isGitAddon(addon: unknown): addon is NativeGitAddon {
    const candidate = addon as Record<string, unknown> | null;
    return GIT_EXPORTS.every(name => typeof candidate?.[name] === 'function');
}

/**
 * Load the required git capability.
 *
 * Throws {@link NativeAddonLoadError} for a missing, unloadable, or
 * capability-stale binary.
 */
export function loadNativeGit(): NativeGitAddon {
    const addon = loadNativeAddon();
    if (isGitAddon(addon)) return addon;
    const { binaryPath } = nativeAddonStatus();
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${binaryPath} loaded but does not export the git capability.\n` +
            'The binary predates the git capability, or a part of it — rebuild it with ' +
            '`npm run build:native -w packages/coc-native`.',
    );
}
