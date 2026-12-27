/**
 * The Git tab's reads (`rust/core/src/server_git/git_reads.rs`) keep commits,
 * ranges and file contents per workspace until {@link forgetGitReads}.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['serverGitForgetReads'] as const;

type NativeGitReadsAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function addon(): NativeGitReadsAddon {
    const loaded = loadNativeAddon() as Partial<NativeGitReadsAddon> | null;
    if (loaded && FUNCTIONS.every(name => typeof loaded[name] === 'function')) {return loaded as NativeGitReadsAddon;}
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the git reads capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** Forgets what was read of one workspace, or of all of them. */
export function forgetGitReads(workspaceId?: string): void {
    addon().serverGitForgetReads(workspaceId);
}
