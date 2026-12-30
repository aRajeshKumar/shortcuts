/**
 * ArtifactPopup — an artifact over the whole window, on desktop widths: the artifacts of its chat as thumbnails and the
 * open one on the left, the chat that made it on the right. Phones keep the artifact alone, full screen.
 */

import { useMemo, type ReactNode, type Ref } from 'react';
import type { SandboxThread, Repo } from '@plusplusoneplusplus/coc-api';
import { cn, Dialog } from '../../ui';
import { tr } from '../../../i18n';
import { SandboxFileLinkOriginProvider } from '../../shared/file-path/SandboxFileLinkOrigin';
import { WorkspaceOwnerContext } from '../../repos/workspaceOwnerContext';
import { buildRemoteCloneKey } from '../../repos/cloneIdentity';
import { CanvasPanel } from '../canvas/CanvasPanel';
import { useUnifiedCanvasEvent, useWorkspaceCanvasChanges } from '../repo-detail/unified-right-panel/unifiedCanvasEvents';
import { thumbnailArtifactOf, useArtifacts } from './ArtifactStrip';
import { ArtifactThumbnail } from './ArtifactThumbnail';
import { sandboxChatRoute } from './RemoteProjectChats';
import { ThreadArtifactGallery } from './ThreadArtifactGallery';
import { sandboxFileLinkOrigin } from './threadArtifacts';
import { ThreadStageDot } from './ThreadStateDot';
import type { ShellProject, ThreadStage } from './projectsModel';
import type { ThreadArtifact } from './ThreadList';

/** An artifact with the workspace (and server) it is read from. */
export type OpenArtifact = ThreadArtifact & { source: NonNullable<ThreadArtifact['source']> };

/** The artifact a chat's card or link names, on the server the chat runs on; null when its workspace is not one of these. */
export function chatArtifact(ref: { artifactId: string; title: string; kind?: string }, workspaceId: string, from: {
    project: ShellProject | null;
    sandboxLinks: readonly SandboxThread[];
    /** The workspaces of the project's server: the project's own and the chat's. */
    workspaceIds: readonly string[];
    baseUrl?: string;
    members: readonly Pick<Repo, 'id' | 'name'>[];
}): OpenArtifact | null {
    const link = from.sandboxLinks.find(l => l.workspaceId === workspaceId);
    const route = link && from.project ? sandboxChatRoute(from.project, link)
        : from.workspaceIds.includes(workspaceId)
            ? (from.baseUrl ? { baseUrl: from.baseUrl, selectionId: buildRemoteCloneKey(from.project?.serverId ?? from.baseUrl, workspaceId) } : {})
            : null;
    if (!route) return null;
    const fileLinkOrigin = link ? sandboxFileLinkOrigin(link, from.members, from.project ?? undefined) : undefined;
    return {
        id: ref.artifactId, title: ref.title, ...(ref.kind ? { kind: ref.kind } : {}),
        source: { workspaceId, ...route },
        ...(fileLinkOrigin ? { fileLinkOrigin } : {}),
    };
}

/** Another artifact of the same chat: what its row does not say, it shares with the open one. */
export function siblingArtifact(artifact: ThreadArtifact, open: OpenArtifact): OpenArtifact {
    return { ...artifact, source: artifact.source ?? open.source, fileLinkOrigin: artifact.fileLinkOrigin ?? open.fileLinkOrigin };
}

/** One artifact, with steps to the chat's others. */
export function ChatArtifactView({ artifact, artifacts, onSelect, leading }: {
    artifact: OpenArtifact; artifacts: ThreadArtifact[]; onSelect: (artifact: OpenArtifact) => void; leading?: ReactNode;
}) {
    const { workspaceId, baseUrl, selectionId } = artifact.source;
    const liveEvent = useUnifiedCanvasEvent(workspaceId, artifact.id);
    const panel = (
        <ThreadArtifactGallery artifacts={artifacts} currentId={artifact.id} onSelect={next => onSelect(siblingArtifact(next, artifact))}>
            {navigation => (
                <SandboxFileLinkOriginProvider origin={artifact.fileLinkOrigin ?? null}>
                    <CanvasPanel key={`${baseUrl ?? ''}|${workspaceId}|${artifact.id}`} workspaceId={workspaceId}
                        routingRef={baseUrl ? undefined : null} canvasId={artifact.id} liveEvent={liveEvent}
                        titleFallback={artifact.title || tr('projects.untitled')}
                        headerLeading={<>{leading}{navigation}</>} />
                </SandboxFileLinkOriginProvider>
            )}
        </ThreadArtifactGallery>
    );
    return baseUrl
        ? <WorkspaceOwnerContext.Provider value={{ workspaceId, baseUrl, selectionId: selectionId ?? workspaceId }}>{panel}</WorkspaceOwnerContext.Provider>
        : panel;
}

export interface ArtifactPopupProps {
    artifact: OpenArtifact;
    /** The chat's artifacts, when its thread row lists them; without them they are read from the chat's server. */
    artifacts?: ThreadArtifact[];
    onSelect: (artifact: OpenArtifact) => void;
    onClose: () => void;
    /** The chat that made it; absent for an artifact with no thread in the list. */
    chat?: {
        id: string | null;
        title: string;
        stage?: ThreadStage;
        failed?: boolean;
        /** Where a chat already in the page moves to (`MovableChat`). */
        slotRef?: Ref<HTMLDivElement>;
        /** A chat that is nowhere else in the page. */
        content?: ReactNode;
        actionsRef?: Ref<HTMLDivElement>;
    };
}

function CloseButton({ onClose }: { onClose: () => void }) {
    return (
        <button type="button" onClick={onClose} aria-label={tr('common.close')} title={tr('common.close')} data-testid="projects-artifact-popup-close"
            className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-ink-soft hover:bg-hover hover:text-ink dark:text-ink-dark-soft dark:hover:bg-hover-dark dark:hover:text-ink-dark">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
            </svg>
        </button>
    );
}

export function ArtifactPopup({ artifact: open, artifacts: listed, onSelect, onClose, chat }: ArtifactPopupProps) {
    const { workspaceId, baseUrl } = open.source;
    const changes = useWorkspaceCanvasChanges(workspaceId);
    const read = useArtifacts(!listed && chat?.id ? workspaceId : null, chat?.id ?? undefined, String(changes), baseUrl);
    const artifacts = useMemo(() => listed ?? (read ?? []).map(file => thumbnailArtifactOf(file, open.source)),
        [listed, read, open.source]);
    return (
        <Dialog open onClose={onClose} title={open.title || tr('projects.untitled')} borderless hostsViews renderHeader={() => null}
            className="h-[92vh] max-w-[min(94vw,1760px)]">
            <div className="flex h-full min-h-0" data-testid="projects-artifact-popup">
                {artifacts.length > 1 && (
                    <nav aria-label={tr('projects.artifacts')} data-testid="projects-artifact-popup-rail"
                        className="flex w-[124px] flex-none flex-col gap-2 overflow-y-auto border-r border-line bg-panel p-2 max-lg:hidden dark:border-line-dark dark:bg-panel-dark">
                        {artifacts.map(artifact => {
                            const current = artifact.id === open.id;
                            return (
                                <button key={artifact.id} type="button" onClick={() => onSelect(siblingArtifact(artifact, open))} aria-current={current ? 'true' : undefined} title={artifact.title}
                                    data-testid="projects-artifact-popup-item"
                                    className={cn('flex flex-none flex-col gap-1 rounded-lg p-1 text-left hover:bg-hover dark:hover:bg-hover-dark',
                                        current ? 'text-ink ring-2 ring-accent dark:text-ink-dark' : 'text-ink-soft dark:text-ink-dark-soft')}>
                                    <ArtifactThumbnail artifact={artifact} workspaceId={workspaceId} width={98} height={66} fallback={null} />
                                    <span className={cn('w-full truncate text-[11px]', current && 'font-semibold')}>{artifact.title}</span>
                                </button>
                            );
                        })}
                    </nav>
                )}
                <div className="flex min-w-0 flex-1 flex-col"><ChatArtifactView artifact={open} artifacts={artifacts} onSelect={onSelect} /></div>
                <aside className={cn('flex flex-none flex-col border-l border-line dark:border-line-dark', chat ? 'w-[clamp(340px,32%,480px)]' : 'items-center p-1')}
                    data-testid="projects-artifact-popup-chat">
                    {chat ? <>
                        <div className="flex h-10 flex-none items-center gap-1.5 border-b border-line pl-3 pr-1.5 dark:border-line-dark" data-sandbox-actions-row>
                            {chat.stage && <ThreadStageDot stage={chat.stage} failed={!!chat.failed} />}
                            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink dark:text-ink-dark" title={chat.title}>{chat.title}</span>
                            {chat.actionsRef && <div ref={chat.actionsRef} className="flex flex-none items-center gap-1 empty:hidden" />}
                            <CloseButton onClose={onClose} />
                        </div>
                        <div ref={chat.slotRef} className="flex min-h-0 flex-1 flex-col">{chat.content}</div>
                    </> : <CloseButton onClose={onClose} />}
                </aside>
            </div>
        </Dialog>
    );
}
