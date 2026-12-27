/**
 * The chat of "Resolve with AI" on comments (`rust/core/src/comments`).
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export type NativeCommentsAddon = Pick<typeof Bindings, 'commentResolutionTaskInputJson'>;

/** Required comments capability; a missing or stale addon is a hard error. */
export function loadNativeComments(): NativeCommentsAddon {
    const addon = loadNativeAddon() as Partial<NativeCommentsAddon> | null;
    if (typeof addon?.commentResolutionTaskInputJson === 'function') return addon as NativeCommentsAddon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the comments capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

export interface CommentResolutionRun {
    workspaceId: string;
    /** The workspace checkout; the chat runs there. */
    rootPath: string;
    prompt: string;
    /** `ask` revises one document; `autopilot` edits code. */
    mode: 'ask' | 'autopilot';
    /** Files to attach, relative to `rootPath`. */
    files?: string[];
    /** The resolve-comments tool's binding (`resolveComments` or `resolveDiffCommentsMulti`). */
    binding: Record<string, unknown>;
    skills?: string[];
    displayName: string;
}

/**
 * The queue input of a resolve chat with the `resolve-comments` tool.
 * `platform` picks the `path` flavour attached files resolve with.
 */
export function buildCommentResolutionTask(run: CommentResolutionRun, platform: NodeJS.Platform = process.platform, cwd = process.cwd()): Record<string, unknown> {
    return JSON.parse(loadNativeComments().commentResolutionTaskInputJson(JSON.stringify(run), platform === 'win32', cwd));
}

/** What {@link enqueueCommentResolution} needs of coc's queue router. */
export interface CommentResolutionQueues<T> {
    getOrCreateBridge(rootPath: string): unknown;
    registry: { getQueueForRepo(rootPath: string): { enqueue(input: T): string } };
}

/** Enqueue a resolve chat with the `resolve-comments` tool; returns the task id. */
export function enqueueCommentResolution<T>(queues: CommentResolutionQueues<T>, run: CommentResolutionRun): string {
    queues.getOrCreateBridge(run.rootPath);
    return queues.registry.getQueueForRepo(run.rootPath).enqueue(buildCommentResolutionTask(run) as T);
}
