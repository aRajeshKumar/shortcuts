/**
 * Running git for one repository, on the host or inside a WSL distro.
 *
 * Every call goes to `rust/core/src/forge_git/repo.rs`, which picks the route
 * itself (`wsl.exe ... -- [env K=V] git -C <linux path>` for a distro,
 * `git -C <repo>` on the host). Failures read `git <args> failed: <stderr>` on
 * both routes.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['forgeGitExec', 'ForgeGitCancellation'] as const;

export type NativeForgeGitRepoAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

/** Throws {@link NativeAddonLoadError} for a missing, unloadable or capability-stale binary. */
export function loadNativeForgeGitRepo(): NativeForgeGitRepoAddon {
    const addon = loadNativeAddon() as Partial<NativeForgeGitRepoAddon> | null;
    if (addon && FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return addon as NativeForgeGitRepoAddon;
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the forge git repository capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// ── Running git ─────────────────────────────────────────────────────────────

export interface ExecGitOptions {
    /** Maximum buffer size for stdout/stderr in bytes (default: 50 MB). */
    maxBuffer?: number;
    /** Timeout in milliseconds (default: 30 000). */
    timeout?: number;
    /** Working directory override (rarely needed; `-C` is preferred). */
    cwd?: string;
    /** Environment overrides inherited by the Git process on host and WSL. */
    env?: Record<string, string>;
    /** Cancellation; supported for WSL repositories only, as before. */
    signal?: AbortSignal;
}

/** {@link runRepoGit}'s extra switches. */
export interface RepoGitOptions extends ExecGitOptions {
    /** Add the repository's `safe.directory` entry first. Default true. */
    safeDirectory?: boolean;
    /**
     * Translate path-shaped arguments into a WSL distro's namespace (for
     * callers that pass absolute host file paths). Default false. Leaving
     * `maxBuffer` out with this set keeps Node's 1 MiB cap on WSL.
     */
    translateArgs?: boolean;
}

const DEFAULT_MAX_BUFFER = 50 * 1024 * 1024;
const DEFAULT_TIMEOUT = 30_000;

/**
 * Coerce an option to the unsigned 32-bit integer the native boundary takes:
 * Node accepted a float or a value past 2^32 and behaved oddly; N-API rejects
 * it, so clamping keeps a sloppy caller working.
 */
function toUint32(value: number, fallback: number): number {
    if (!Number.isFinite(value) || value < 0) return fallback;
    return Math.min(Math.floor(value), 0xffffffff);
}

/** Run `git <args>` for `repoRoot` with explicit switches; see {@link execGitAsync}. */
export async function runRepoGit(args: string[], repoRoot: string, options: RepoGitOptions = {}): Promise<string> {
    const native = loadNativeForgeGitRepo();
    const signal = options.signal;
    const cancellation = signal ? new native.ForgeGitCancellation() : undefined;
    const abort = () => cancellation?.cancel();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
        return await native.forgeGitExec(repoRoot, args, {
            timeout: toUint32(options.timeout ?? DEFAULT_TIMEOUT, DEFAULT_TIMEOUT),
            maxBuffer: options.maxBuffer === undefined && options.translateArgs
                ? undefined
                : toUint32(options.maxBuffer ?? DEFAULT_MAX_BUFFER, DEFAULT_MAX_BUFFER),
            cwd: options.cwd,
            env: options.env ? Object.entries(options.env) : undefined,
            safeDirectory: options.safeDirectory ?? true,
            translateArgs: options.translateArgs ?? false,
        }, cancellation);
    } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw error;
    } finally {
        signal?.removeEventListener('abort', abort);
    }
}

/**
 * Execute `git <args>` in `repoRoot` and resolve with stdout, one trailing
 * line ending removed. Adds the `safe.directory` entry first; rejects with
 * `git <args> failed: <stderr>`. A WSL repository runs
 * `git -C <linux path> <args>` in its distro with `args` untouched.
 */
export function execGitAsync(args: string[], repoRoot: string, options?: ExecGitOptions): Promise<string> {
    return runRepoGit(args, repoRoot, {
        ...options,
        maxBuffer: options?.maxBuffer ?? DEFAULT_MAX_BUFFER,
        safeDirectory: true,
        translateArgs: false,
    });
}
