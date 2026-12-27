/**
 * The per-repo `auto-pull-state.json` file, written natively
 * (`rust/core/src/server_git/`).
 */

import * as path from 'node:path';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['serverGitWriteAutoPullState'] as const;

type NativeServerGitAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function addon(): NativeServerGitAddon {
    const loaded = loadNativeAddon() as Partial<NativeServerGitAddon> | null;
    if (loaded && FUNCTIONS.every(name => typeof loaded[name] === 'function')) return loaded as NativeServerGitAddon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the server git capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/**
 * Lone surrogates cannot cross as JSON text the native parser accepts, so
 * strings are made well-formed (U+FFFD) on the way in.
 */
function wellFormed(_key: string, value: unknown): unknown {
    return typeof value === 'string' ? (value as string & { toWellFormed(): string }).toWellFormed() : value;
}

function json(value: unknown): string {
    return JSON.stringify(value, wellFormed) ?? 'null';
}

// ── auto-pull state ─────────────────────────────────────────────────────────

/** File name under `<dataDir>/repos/<workspaceId>/` holding the run state. */
export const AUTO_PULL_STATE_FILE_NAME = 'auto-pull-state.json';

/** Terminal outcome of one auto-pull tick. */
export type AutoPullOutcome =
    | 'success'
    | 'failed'
    | 'failed-conflict'
    | 'skipped-dirty'
    | 'skipped-precheck-error'
    | 'skipped-in-flight'
    | 'skipped-in-progress';

/** One repo's last auto-pull result, as persisted and as served to the client. */
export interface AutoPullRunState {
    /** ISO timestamp of the tick that produced `outcome`. */
    lastRunAt: string;
    outcome: AutoPullOutcome;
    /** Detail for skips and failures. Absent on plain success. */
    message?: string;
}

function autoPullStatePath(dataDir: string, workspaceId: string): string {
    return path.join(dataDir, 'repos', workspaceId, AUTO_PULL_STATE_FILE_NAME);
}

/** Writes a repo's run state atomically (write-then-rename). Best-effort. */
export function writeAutoPullState(dataDir: string, workspaceId: string, state: AutoPullRunState): void {
    addon().serverGitWriteAutoPullState(autoPullStatePath(dataDir, workspaceId), json(state));
}
