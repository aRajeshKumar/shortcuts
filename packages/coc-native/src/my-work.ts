/**
 * My Work, run natively (`rust/core/src/workspaces/my_work.rs`): the
 * markdown-backed "Today view" and the virtual workspaces that need no repo.
 *
 * The markdown files stay the single source of truth (no task database).
 * Checkbox lines are parsed from `Action Items.md` (flat list plus an optional
 * `## Archive` section) and `Follow Ups.md` (person = `##`/`###` heading), and
 * every change is a minimal line rewrite that preserves the other lines byte
 * for byte. Was coc `server/workspaces/my-work-tasks.ts`, `my-work-ops.ts`,
 * `my-work-workspace.ts` and `global-workspace.ts`.
 */

import * as path from 'node:path';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import type { RepoGroupWorkspace } from './repo-groups';
import { readAnswer } from './workspace-answer';

/** The slice of the addon this capability needs. */
export interface NativeMyWorkAddon {
    myWorkTextRun: typeof Bindings.myWorkTextRun;
    myWorkNotesRun: typeof Bindings.myWorkNotesRun;
    workspaceEnsureRoot: typeof Bindings.workspaceEnsureRoot;
}

const ADDON_FUNCTIONS: readonly (keyof NativeMyWorkAddon)[] = ['myWorkTextRun', 'myWorkNotesRun', 'workspaceEnsureRoot'];

let cached: NativeMyWorkAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeMyWork(): NativeMyWorkAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeMyWorkAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the My Work capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// ---------------------------------------------------------------- workspaces

export const MY_WORK_WORKSPACE_ID = 'my_work';
export const MY_WORK_WORKSPACE_NAME = 'My Work';

export const GLOBAL_WORKSPACE_ID = 'global-workspace-00';
export const GLOBAL_WORKSPACE_NAME = 'Global';

type Registry = { registerWorkspace(workspace: RepoGroupWorkspace): Promise<unknown> };

function ensureRoot(root: string, seedMyWork: boolean): boolean {
    return readAnswer(loadNativeMyWork().workspaceEnsureRoot(root, seedMyWork));
}

/**
 * Seed the My Work default notes (and the `Weekly` folder), but only while
 * `notes/` does not exist, so deleting an individual note never brings it
 * back. Returns whether it seeded.
 */
export function seedMyWorkDefaultNotes(rootPath: string): boolean {
    return ensureRoot(rootPath, true);
}

/**
 * Ensure the My Work folder exists and is registered in the store. Idempotent.
 * Notes are seeded only when `enabled` (see {@link seedMyWorkDefaultNotes});
 * registering never creates `notes/`, whose absence marks the first run.
 */
export async function ensureMyWorkWorkspace(dataDir: string, store: Registry, enabled = false): Promise<RepoGroupWorkspace> {
    const rootPath = path.join(dataDir, 'repos', MY_WORK_WORKSPACE_ID);
    ensureRoot(rootPath, enabled);
    const workspace = { id: MY_WORK_WORKSPACE_ID, name: MY_WORK_WORKSPACE_NAME, rootPath, virtual: true };
    await store.registerWorkspace(workspace);
    return workspace;
}

/**
 * Ensure the global workspace, the default queue for tasks not tied to any
 * repo, has its folder and is registered in the store. Idempotent.
 */
export async function ensureGlobalWorkspace(dataDir: string, store: Registry): Promise<RepoGroupWorkspace> {
    const rootPath = path.join(dataDir, 'global-workspace');
    ensureRoot(rootPath, false);
    const workspace = { id: GLOBAL_WORKSPACE_ID, name: GLOBAL_WORKSPACE_NAME, rootPath, virtual: true };
    await store.registerWorkspace(workspace);
    return workspace;
}
