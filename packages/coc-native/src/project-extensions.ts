/**
 * A project's own MCP servers and skills on their way to its sandbox threads
 * (`rust/core/src/repo_groups/extensions.rs`): packing the skills for another
 * server, keeping what another server sent in the sandbox workspace's data
 * folder (which a purge deletes), and adding the project's servers to a
 * chat's. coc's `project-extensions.ts` reads a local project's live.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { runRepoGroupOp } from './repo-groups';
import { readAnswer } from './workspace-answer';

/** The slice of the addon this capability needs. */
export interface NativeProjectExtensionsAddon {
    projectExtensionsRun: typeof Bindings.projectExtensionsRun;
}

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeProjectExtensions(): NativeProjectExtensionsAddon {
    const addon = loadNativeAddon() as Partial<NativeProjectExtensionsAddon> | null;
    if (typeof addon?.projectExtensionsRun === 'function') return addon as NativeProjectExtensionsAddon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the project extensions capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

export interface ProjectExtensionSet<Server = unknown> {
    /** The project's own MCP server definitions (its root's `.vscode/mcp.json`). */
    mcpServers: Record<string, Server>;
    /** MCP server names the project turned off. */
    mcpOff: string[];
    /** Skill names the project turned off. */
    skillsOff: string[];
    /** The folder holding the project's own skills, when it exists. */
    skillsDir?: string;
}

/** What another server's sandbox gets: file contents are base64. */
export interface PackedProjectExtensions {
    mcpServers?: Record<string, unknown>;
    mcpOff?: string[];
    skillsOff?: string[];
    skills?: Array<{ name: string; files: Array<{ path: string; content: string }> }>;
}

async function run<T>(dataDir: string, op: object): Promise<T> {
    return readAnswer<T>(await loadNativeProjectExtensions().projectExtensionsRun(dataDir, JSON.stringify(op)));
}

/**
 * Keep what another server sent for a sandbox it made: off lists and servers
 * in one file, skills as folders. Replaces an earlier copy; unsafe names and
 * paths are skipped.
 */
export function saveSandboxProjectExtensions(dataDir: string, workspaceId: string, extensions: PackedProjectExtensions): Promise<void> {
    return run(dataDir, { op: 'save', workspaceId, extensions });
}

/** What {@link saveSandboxProjectExtensions} kept for a sandbox, if anything. */
export function readSavedProjectExtensions<Server>(dataDir: string, workspaceId: string): ProjectExtensionSet<Server> | undefined {
    return runRepoGroupOp(dataDir, { op: 'readExtensions', workspaceId });
}
