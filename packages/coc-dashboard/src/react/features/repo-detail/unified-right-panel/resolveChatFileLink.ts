import { getRemoteCloneKey, parseRemoteCloneKey } from '../../../repos/cloneIdentity';
import { isAbsolutePath } from '../../../utils/path-resolution';
import { WORKSPACE_PREVIEW_PREFIX, workspacePreviewClient } from '../../../shared/file-viewer/workspacePreview';
import { fetchFilePreview } from '../../../shared/file-viewer/fetchFilePreview';
import { FileView, PreviewKind } from '@plusplusoneplusplus/coc-api';
import { getSourceCanvasWorkspaceRelativePath, isSourceCanvasResolveError, resolveSourceCanvasTarget } from '../../chat/source-canvas/resolve';
import { sourceLinkTabInput, sourceLinkWorkspaces, type SourceLinkTabInputArgs } from './unifiedSourceLinks';
import { noteTabInput } from './unifiedNoteTabs';
import { routingRefForPanelOwner } from './unifiedPanelOwnerRouting';
import type { OpenUnifiedTabInput } from './unifiedPanelTabsModel';
import { tr } from '../../../../i18n';
import { isSafeProjectFileRelativePath } from '../../../shared/project-files/projectFileLinks';
import { isImageFile } from '../../../shared/file-path-utils';
import type { SandboxFileLinkOrigin, SandboxFileLinkTarget } from '../../../shared/file-path/SandboxFileLinkOrigin';

export const OPEN_PANEL_DIRECTORY_EVENT = 'coc-open-panel-directory';
/** Shows the Explorer of the panel scoped to `detail.workspaceId`, full width when the panel is narrow. */
export const SHOW_PANEL_EXPLORER_EVENT = 'coc-show-panel-explorer';
export interface ShowPanelExplorerDetail {
    workspaceId: string;
    toggle?: boolean;
    handled?: boolean;
}

export interface OpenPanelDirectoryDetail {
    scopeWorkspaceId: string;
    chatId: string | null;
    ownerWorkspaceId: string;
    ownerRoutingRef?: string | null;
    path: string;
    handled?: boolean;
}

function sandboxRepoRelativePath(path: string, origin: SandboxFileLinkOrigin): string | null {
    if (!origin.sandboxId || !isAbsolutePath(path)) return null;
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    const sandboxId = origin.sandboxId.toLowerCase();
    for (let index = 0; index < parts.length - 2; index++) {
        if (parts[index].toLowerCase() !== sandboxId) continue;
        const repo = origin.repos.find(item => item.name.toLowerCase() === parts[index + 1].toLowerCase());
        if (!repo) continue;
        const relative = parts.slice(index + 2).join('/');
        return isSafeProjectFileRelativePath(relative) ? relative : null;
    }
    return null;
}

function resolveRelativeSandboxPath(path: string, base: readonly string[]): string | null {
    const segments = [...base];
    for (const segment of path.replace(/\\/g, '/').split('/')) {
        if (!segment || segment === '.') continue;
        if (segment === '..') {
            if (segments.length === 0) return null;
            segments.pop();
        } else {
            segments.push(segment);
        }
    }
    const relative = segments.join('/');
    return isSafeProjectFileRelativePath(relative) ? relative : null;
}

/** Return a sandbox file's path relative to its repo, or null for links that must keep their normal routing. */
export function sandboxFileLinkRelativePath(
    fileRef: SourceLinkTabInputArgs['fileRef'],
    origin: SandboxFileLinkOrigin,
): string | null {
    if (fileRef.kind && fileRef.kind !== 'code') return null;
    const path = fileRef.fullPath.replace(/\\/g, '/');
    const extension = path.split(/[?#]/)[0].split('/').pop()?.split('.').pop()?.toLowerCase();
    if (extension === 'pdf' || isImageFile(path)) {
        return null;
    }
    if (isAbsolutePath(path)) return sandboxRepoRelativePath(path, origin);
    if (path.startsWith('~') || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
    const sourcePath = fileRef.sourceFilePath?.replace(/\\/g, '/');
    const sourceRelative = sourcePath
        ? isAbsolutePath(sourcePath) ? sandboxRepoRelativePath(sourcePath, origin) : resolveRelativeSandboxPath(sourcePath, [])
        : null;
    const base = sourceRelative ? sourceRelative.split('/').slice(0, -1) : [];
    return resolveRelativeSandboxPath(path, base);
}

export type ChatFileLinkTarget =
    | { type: 'tab'; input: OpenUnifiedTabInput }
    | { type: 'directory'; detail: OpenPanelDirectoryDetail };

/** Probe group ownership without reading bytes or granting a group write route. */
export async function resolveChatFileLink(
    args: SourceLinkTabInputArgs, signal: AbortSignal,
): Promise<ChatFileLinkTarget> {
    const candidates = sourceLinkWorkspaces(args.workspaces, args.sourceSelectionId);
    let ref = args.fileRef;
    let forceSourceViewer = args.forceSourceViewer === true;
    const resolved = resolveSourceCanvasTarget(ref, candidates);
    if (isSourceCanvasResolveError(resolved)) throw new Error(resolved.error);
    const group = resolved.wsId.startsWith('group-');
    let directory = ref.kind === 'dir';
    if (group || directory) {
        const owner = candidates.find(ws => ws.id === resolved.wsId);
        const route = getRemoteCloneKey(owner)
            ?? routingRefForPanelOwner(args.sourceSelectionId ?? null, resolved.wsId);
        const metadata = await fetchFilePreview(workspacePreviewClient(resolved.wsId, route), resolved.wsId, resolved.path, { view: FileView.STAT, signal });
        if (!isAbsolutePath(metadata.path) || !metadata.resolvedRepoId
            || (metadata.kind !== PreviewKind.FILE && metadata.kind !== PreviewKind.DIRECTORY)) {
            throw new Error(tr('repoDetail.theFileOwnerCouldNotBe'));
        }
        ref = { ...ref, fullPath: metadata.path, wsId: metadata.resolvedRepoId, sourceFilePath: undefined };
        directory = metadata.kind === PreviewKind.DIRECTORY;
        // Group Markdown remains read-only, even when its member is now known.
        forceSourceViewer ||= group;
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    if (directory) {
        const sourceRemote = parseRemoteCloneKey(args.sourceSelectionId);
        const owner = candidates.find(ws => ws.id === ref.wsId);
        const path = getSourceCanvasWorkspaceRelativePath(ref.fullPath, owner?.rootPath);
        if (!owner || isAbsolutePath(path)) throw new Error(tr('repoDetail.thisFolderIsOutsideTheWorkspace'));
        return {
            type: 'directory',
            detail: {
                scopeWorkspaceId: args.scopeWorkspaceId,
                chatId: args.chatId,
                ownerWorkspaceId: owner.id,
                ownerRoutingRef: getRemoteCloneKey(owner)
                    ?? routingRefForPanelOwner(sourceRemote ? args.sourceSelectionId : null, owner.id),
                path,
            },
        };
    }
    const input = ref.kind === 'note' && !forceSourceViewer
        ? noteTabInput({ ...args, fileRef: ref, workspaces: candidates })
        : sourceLinkTabInput({ ...args, fileRef: { ...ref, kind: 'code' }, workspaces: candidates, forceSourceViewer });
    if (!input) throw new Error(tr('repoDetail.noWorkspaceCanOpenThisFile'));
    return { type: 'tab', input };
}

/** Find same-relative-path files in project repos on this machine or the sandbox's server. */
export async function resolveSandboxFileLinkTargets(
    args: SourceLinkTabInputArgs,
    origin: SandboxFileLinkOrigin,
    signal: AbortSignal,
): Promise<SandboxFileLinkTarget[]> {
    if (args.fileRef.kind && args.fileRef.kind !== 'code') {
        return [];
    }
    const projectRepos = new Map(origin.repos.map(repo => [repo.id, repo.name]));
    const sourceServerId = origin.serverId;
    const candidates = args.workspaces.filter(workspace => {
        if (!workspace.rootPath || !projectRepos.has(workspace.id)) {
            return false;
        }
        const remote = parseRemoteCloneKey(getRemoteCloneKey(workspace));
        return remote ? origin.status !== 'offline' && remote.serverId === sourceServerId : true;
    });
    const found = await Promise.allSettled(candidates.map(async workspace => {
        if (signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
        }
        const ownerRoutingRef = getRemoteCloneKey(workspace);
        const target = sourceLinkTabInput({
            ...args,
            fileRef: { ...args.fileRef, wsId: workspace.id, ...(isAbsolutePath(args.fileRef.sourceFilePath ?? '') ? { sourceFilePath: undefined } : {}) },
            workspaces: [workspace],
            sourceSelectionId: ownerRoutingRef ?? workspace.id,
            forceSourceViewer: true,
        });
        if (!target || target.kind !== 'file' || !target.resourceId.startsWith(WORKSPACE_PREVIEW_PREFIX)) {
            return null;
        }
        const path = target.resourceId.slice(WORKSPACE_PREVIEW_PREFIX.length);
        const relative = getSourceCanvasWorkspaceRelativePath(path, workspace.rootPath);
        if (!isSafeProjectFileRelativePath(relative)) {
            return null;
        }
        let preview;
        try {
            preview = await fetchFilePreview(workspacePreviewClient(workspace.id, ownerRoutingRef), workspace.id, path, { view: FileView.STAT, signal });
        } catch (error) {
            if (signal.aborted) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            if (/not found|does not exist|no such file|ENOENT/i.test(message)) {
                return null;
            }
            throw error;
        }
        if (preview.kind !== PreviewKind.FILE) {
            return null;
        }
        return {
            repoId: workspace.id,
            repoName: projectRepos.get(workspace.id) || workspace.name || workspace.id,
            placeName: workspace.remote?.serverLabel || (ownerRoutingRef
                ? parseRemoteCloneKey(ownerRoutingRef)?.serverId ?? ownerRoutingRef
                : tr('repoDetail.thisDevice')),
            input: target,
        };
    }));
    if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
    }
    const targets = found.filter(result => result.status === 'fulfilled').map(result => result.value).filter((target): target is SandboxFileLinkTarget => target !== null);
    if (targets.length > 0) {
        return targets;
    }
    const failure = found.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) {
        throw failure.reason;
    }
    return [];
}
