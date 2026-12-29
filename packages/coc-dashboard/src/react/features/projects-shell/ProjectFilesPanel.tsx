/**
 * Context tab, Claude app style: the project's instructions card, its pinned
 * files and the shared project files folder (browse, upload, open, pin,
 * download, rename, delete), with the space it uses.
 *
 *   Instructions            [Edit]
 *   Pinned project files    in every chat's context
 *     design.md       Unpin
 *     [ Drag a file here to pin it ]
 *   Project files                      [+]
 *     Files / specs
 *     📁 drafts                      2h ago  ⋯
 *     📄 api.md   4.1 KB             1d ago  ⋯
 *     ☁ plan.docx  9 KB · OneDrive   5m ago  ⋯   a copy that follows its source
 *   Project storage  38 MB used · 10.7 GB free
 */
import { parseDocumentId, type FileStorage, type StorageProvider } from '@plusplusoneplusplus/coc-api';
import { timestampDate } from '@bufbuild/protobuf/wkt';
import { isUnsupportedWorkspacePreviewFile } from '@plusplusoneplusplus/coc-shared/coc';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { cn, Dialog } from '../../ui';
import { formatFileSize } from '../../types/attachments';
import { isSafeProjectFileRelativePath, projectFileTabInput } from '../../shared/project-files/projectFileLinks';
import { useUnifiedPanelHost } from '../repo-detail/unified-right-panel/unifiedPanelHost';
import { openUnifiedPanelTab } from '../repo-detail/unified-right-panel/unifiedPanelOpen';
import type { OpenUnifiedTabInput } from '../repo-detail/unified-right-panel/unifiedPanelTabsModel';
import { useHistoryStep } from '../../hooks/ui/useHistoryStep';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { useProjectInstructionsOpener } from '../chat/conversation/tool-calls/ProjectInstructionsLine';
import { RowMenuButton, type RowMenuItem } from './RowMenu';
import { artifactHash, timeAgo, type ShellProject } from './projectsModel';
import { ArtifactPicker, StorageFilePicker } from './AddFilePickers';
import { artifactIcon } from './ThreadList';
import {
    createProjectFolder,
    deleteProjectFile,
    getProjectFilesStorage,
    listFileProviders,
    listProjectFiles,
    moveProjectFile,
    pinProjectFile,
    projectFileUrl,
    refreshProjectFileCopies,
    uploadProjectFile,
    type ProjectFile,
    type ProjectFilesListing,
} from './projectFilesService';
import { startLiveRead } from '../../api/liveRead';
import { sharingUnavailable } from '../../api/shares';
import { tr } from '../../../i18n';

/** Drag payload type for a project file row (dropped on Pinned to pin it). */
export const PROJECT_FILE_DRAG_TYPE = 'application/x-coc-project-file';

/** How often an open Context tab picks up files agents saved. */
const REFRESH_MS = 15_000;
/** How often it has the copies of files kept elsewhere brought up to date. */
const REFRESH_COPIES_MS = 5 * 60_000;
const PreviewPane = lazy(() => import('../repo-detail/explorer/PreviewPane').then(module => ({ default: module.PreviewPane })));

const SECTION_TITLE = 'text-[12.5px] font-semibold';
const BUTTON = 'tap-target rounded-md border border-[#d4d4d4] px-2 py-0.5 text-[12px] hover:border-[#a0a0a0] disabled:opacity-40 dark:border-line-dark';
const icon = (path: string) => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>;
const CLOUD = icon('M4.5 12.5a3 3 0 0 1-.3-6A4 4 0 0 1 12 6.8a2.9 2.9 0 0 1-.5 5.7z');
const MUTED = 'text-[11.5px] text-ink-soft dark:text-ink-dark-soft';

function baseName(filePath: string): string {
    return filePath.slice(filePath.lastIndexOf('/') + 1);
}

function parentOf(filePath: string): string {
    const at = filePath.lastIndexOf('/');
    return at < 0 ? '' : filePath.slice(0, at);
}

export function ProjectFilesPanel({ project, instructions, canEdit, chatId = null, onOpenInPanel, onLinkFolder }: {
    project: ShellProject; instructions?: string; canEdit: boolean; chatId?: string | null; onOpenInPanel?: () => void;
    /** Choose a folder of this computer for the project's chats to work in. */
    onLinkFolder?: () => void;
}) {
    const groupId = project.workspaceId;
    const baseUrl = project.baseUrl;
    const openInstructions = useProjectInstructionsOpener();
    const host = useUnifiedPanelHost();
    const [preview, setPreview] = useState<OpenUnifiedTabInput | null>(null);
    const closePreview = useCallback(() => setPreview(null), []);
    useHistoryStep(preview !== null, closePreview);
    const [folder, setFolder] = useState('');
    const [listing, setListing] = useState<ProjectFilesListing | null>(null);
    const [listingError, setListingError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [providersError, setProvidersError] = useState<string | null>(null);
    const [copiesError, setCopiesError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
    const [newFolder, setNewFolder] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<'pinned' | 'files' | null>(null);
    const uploadInput = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);
    const [providers, setProviders] = useState<StorageProvider[]>([]);
    const [picking, setPicking] = useState<StorageProvider | 'artifact' | null>(null);
    const loadSeq = useRef(0);
    const storageSeq = useRef(0);
    const [storage, setStorage] = useState<FileStorage | undefined>(undefined);
    const [storageError, setStorageError] = useState<string | null>(null);

    const load = useCallback(async (target = folder) => {
        const seq = ++loadSeq.current;
        try {
            const next = await listProjectFiles(groupId, target, baseUrl);
            if (seq !== loadSeq.current) return;
            setListing(next);
            setListingError(null);
        } catch (err) {
            if (seq !== loadSeq.current) return;
            // A folder that went away (deleted or moved by an agent): back to the top.
            if (target) setFolder('');
            else setListingError(getSpaCocClientErrorMessage(err, tr('projects.couldNotLoadProjectFiles')));
        }
    }, [groupId, baseUrl, folder]);

    useEffect(() => { void load(folder); }, [load, folder]);
    useEffect(() => {
        const live = startLiveRead({ read: () => load(), everyMs: REFRESH_MS, readNow: false });
        window.addEventListener('focus', live.refresh);
        return () => { live.stop(); window.removeEventListener('focus', live.refresh); };
    }, [load]);

    useEffect(() => {
        let live = true;
        listFileProviders(baseUrl).then(next => { if (live) setProviders(next); },
            err => { if (live) setProvidersError(getSpaCocClientErrorMessage(err, tr('projects.couldNotLoadFiles'))); });
        return () => { live = false; };
    }, [baseUrl]);
    const loadStorage = useCallback(async () => {
        const seq = ++storageSeq.current;
        try {
            const next = await getProjectFilesStorage(groupId, baseUrl);
            if (seq !== storageSeq.current) return;
            setStorage(next);
            setStorageError(null);
        } catch (err) {
            if (seq !== storageSeq.current) return;
            setStorageError(getSpaCocClientErrorMessage(err, tr('projects.couldNotCalculateProjectStorage')));
        }
    }, [groupId, baseUrl]);
    useEffect(() => {
        setStorage(undefined);
        setStorageError(null);
        void loadStorage();
    }, [loadStorage]);
    const reload = useRef(load);
    reload.current = load;
    useEffect(() => {
        const read = () => refreshProjectFileCopies(groupId, '', baseUrl).then(() => {
            setCopiesError(null);
            return reload.current();
        }, err => { if (!sharingUnavailable(err)) setCopiesError(getSpaCocClientErrorMessage(err, tr('projects.couldNotUpdateTheCopies'))); });
        return startLiveRead({ read, everyMs: REFRESH_COPIES_MS }).stop;
    }, [groupId, baseUrl]);

    /** Run a change, then reload; errors show under the section. */
    const act = async (work: () => Promise<unknown>, failure: string | (() => string), formatFailure?: (message: string) => string) => {
        setBusy(true);
        setActionError(null);
        try {
            await work();
        } catch (err) {
            const message = getSpaCocClientErrorMessage(err, typeof failure === 'string' ? failure : failure());
            setActionError(formatFailure ? formatFailure(message) : message);
        } finally {
            setBusy(false);
            void reload.current();
            void loadStorage();
        }
    };

    const upload = (files: FileList | File[], into: string, pin = false, preservePaths = false) => {
        let currentFile = '';
        let pinning = false;
        return act(async () => {
            for (const file of Array.from(files)) {
                currentFile = preservePaths ? file.webkitRelativePath || file.name : file.name;
                const destination = preservePaths ? [into, parentOf(currentFile)].filter(Boolean).join('/') : into;
                pinning = false;
                const entry = await uploadProjectFile(groupId, destination, file, baseUrl);
                if (pin) {
                    pinning = true;
                    await pinProjectFile(groupId, entry.path, true, baseUrl);
                }
            }
        }, () => tr(pinning ? 'projects.couldNotPinTheFile' : 'projects.couldNotUpload'),
        message => pinning ? message : tr('projects.uploadFileFailed', { name: currentFile, error: message }));
    };

    const changeFolder = (next: string) => {
        if (next !== folder) setActionError(null);
        setFolder(next);
    };

    const addItems: RowMenuItem[] = [
        { id: 'upload', label: tr('projects.uploadFromDevice'), icon: icon('M8 10.5v-8m0 0-3 3m3-3 3 3M2.5 10v3.5h11V10'), items: [
            { id: 'upload-files', label: tr('projects.files') },
            { id: 'upload-folder', label: tr('projects.folder') },
        ] },
        ...providers.map(provider => ({ id: `storage-${provider.id}`, label: tr('projects.addANameFile', { name: provider.name }), icon: CLOUD })),
        { id: 'artifact', label: tr('projects.addAnArtifact'), icon: artifactIcon() },
        { id: 'new-folder', label: tr('projects.newFolder'), icon: icon('M1.8 12.5v-9h4l1.5 2h6.9v7zM8 7.5v3M6.5 9h3'), separatorBefore: true },
        ...(onLinkFolder ? [{ id: 'link-folder', label: tr('projects.linkLocalFolder'), icon: icon('M6.5 9.5l3-3M7 5l1.3-1.3a2.6 2.6 0 0 1 3.9 3.7L11 8.8M9 11l-1.3 1.3a2.6 2.6 0 0 1-3.9-3.7L5 7.2') }] : []),
    ];
    const onAdd = (id: string) => {
        if (id === 'upload-files') uploadInput.current?.click();
        else if (id === 'upload-folder') folderInput.current?.click();
        else if (id === 'artifact') setPicking('artifact');
        else if (id === 'new-folder') setNewFolder('');
        else if (id === 'link-folder') onLinkFolder?.();
        else setPicking(providers.find(provider => id === `storage-${provider.id}`) ?? null);
    };
    const picked = { project, folder, onClose: () => setPicking(null), onAdded: () => { setPicking(null); void load(); void loadStorage(); } };

    const providerName = (id: string) => providers.find(provider => provider.id === id)?.name ?? id;
    /** Where the person opens what `entry` is a copy of. */
    const openSource = (entry: ProjectFile) => {
        const artifact = parseDocumentId(entry.source!.documentId);
        if (artifact) window.location.hash = artifactHash(artifact.workspaceId, artifact.artifactId);
        else window.open(entry.source!.webUrl, '_blank', 'noopener');
    };
    const sourceLine = ({ source }: ProjectFile) => {
        if (!source) return '';
        const name = source.documentId ? tr('projects.artifact') : providerName(source.providerId);
        const checked = source.checkedAt ? timeAgo(timestampDate(source.checkedAt).toISOString()) : '';
        return ` · ${name} · ${checked === 'now' ? tr('projects.checkedJustNow') : tr('projects.checkedTimeAgo', { time: checked })}`;
    };

    const pinned = listing?.pinnedFiles ?? [];
    const isPinned = (p: string) => pinned.includes(p);
    const openInBrowser = (p: string) => window.open(projectFileUrl(groupId, p, baseUrl), '_blank', 'noopener');
    const openFile = (p: string) => {
        if (!listing?.root || isUnsupportedWorkspacePreviewFile(p)) { openInBrowser(p); return; }
        if (!isSafeProjectFileRelativePath(p)) { setActionError(tr('projects.invalidProjectFilePath')); return; }
        const root = listing.root.replace(/\\/g, '/').replace(/\/+$/, '');
        const input = projectFileTabInput({
            kind: 'project-file', relativePath: p, absolutePath: `${root}/${p}`,
            group: {
                id: groupId, rootPath: root.replace(/\/files$/, ''), selectionId: project.selectionId,
                remote: !!baseUrl, serverLabel: project.serverLabel,
            },
        }, host ? host.chatId : chatId);
        if (window.matchMedia?.('(min-width: 1024px)').matches) {
            openUnifiedPanelTab(host?.workspaceId ?? groupId, input);
            onOpenInPanel?.();
        } else {
            setPreview(input);
        }
    };
    const downloadFile = (p: string) => {
        const a = document.createElement('a');
        a.href = projectFileUrl(groupId, p, baseUrl, true);
        a.download = baseName(p);
        a.click();
    };

    const menuItems = (entry: ProjectFile): RowMenuItem[] => [
        ...(!entry.isDir ? [{ id: 'open', label: tr('common.open') }] : []),
        ...(entry.source ? [{ id: 'open-source', label: entry.source.documentId ? tr('projects.openArtifact') : tr('projects.openInName', { name: providerName(entry.source.providerId) }) }] : []),
        ...(!entry.isDir ? [{ id: 'open-browser', label: tr('projects.openInANewBrowserTab') }] : []),
        ...(!entry.isDir && canEdit ? [{ id: isPinned(entry.path) ? 'unpin' : 'pin', label: isPinned(entry.path) ? tr('projects.unpin') : tr('projects.pin') }] : []),
        ...(!entry.isDir ? [{ id: 'download', label: tr('common.download') }] : []),
        ...(entry.source && canEdit ? [{ id: 'refresh', label: tr('projects.updateNow') }] : []),
        ...(canEdit ? [{ id: 'rename', label: tr('common.rename') }, { id: 'delete', label: entry.source ? tr('projects.removeFromProject') : tr('common.delete'), danger: true, separatorBefore: true }] : []),
    ];
    const onMenu = (entry: ProjectFile, id: string) => {
        if (id === 'open') openFile(entry.path);
        else if (id === 'open-source') openSource(entry);
        else if (id === 'refresh') void act(() => refreshProjectFileCopies(groupId, entry.path, baseUrl), tr('projects.couldNotUpdateTheCopies'));
        else if (id === 'open-browser') openInBrowser(entry.path);
        else if (id === 'pin' || id === 'unpin') void act(() => pinProjectFile(groupId, entry.path, id === 'pin', baseUrl), tr('projects.couldNotChangeThePin'));
        else if (id === 'download') downloadFile(entry.path);
        else if (id === 'rename') setRenaming(entry.path);
        else if (id === 'delete') setConfirmDelete(entry.path);
    };

    const onDragOver = (zone: 'pinned' | 'files') => (event: DragEvent) => {
        if (!canEdit) return;
        const types = Array.from(event.dataTransfer.types);
        if (!types.includes('Files') && !(zone === 'pinned' && types.includes(PROJECT_FILE_DRAG_TYPE))) return;
        event.preventDefault();
        setDropTarget(zone);
    };
    const onDrop = (zone: 'pinned' | 'files') => (event: DragEvent) => {
        if (!canEdit) return;
        event.preventDefault();
        setDropTarget(null);
        const dragged = event.dataTransfer.getData(PROJECT_FILE_DRAG_TYPE);
        if (zone === 'pinned' && dragged) {
            void act(() => pinProjectFile(groupId, dragged, true, baseUrl), tr('projects.couldNotPinTheFile'));
        } else if (event.dataTransfer.files.length > 0) {
            // Files dropped on Pinned land at the top of the folder, pinned; on the list, in the open folder.
            void upload(event.dataTransfer.files, zone === 'pinned' ? '' : folder, zone === 'pinned');
        }
    };

    const crumbs = folder ? folder.split('/') : [];
    return (
        <div className="flex flex-col gap-4" data-testid="projects-files-panel">
            {preview && (
                <Dialog open title={preview.label} onClose={closePreview} trapFocus borderless
                    className="!h-[100dvh] !max-h-[100dvh] max-w-[100vw] !rounded-none"
                    renderHeader={() => <div className="flex items-center gap-2 border-b p-2">
                        <button type="button" onClick={closePreview} aria-label={tr('projects.backToProjectFiles')} data-testid="project-file-back" className={BUTTON}>{tr('projects.back')}</button>
                        <span className="min-w-0 truncate text-[13px]">{preview.label}</span>
                    </div>}>
                    <div className="h-full min-h-0" data-testid="project-file-full-width">
                        <Suspense fallback={<div>{tr('common.loading')}</div>}>
                            <PreviewPane repoId={preview.ownerWorkspaceId} routingRef={preview.ownerRoutingRef}
                                filePath={preview.resourceId} fileName={preview.label} markdownPreview onClose={closePreview} />
                        </Suspense>
                    </div>
                </Dialog>
            )}
            <section className="flex flex-col gap-1.5" data-testid="projects-instructions-card">
                <div className="flex items-center justify-between">
                    <div className={SECTION_TITLE}>{tr('projects.instructions')}</div>
                    {canEdit && openInstructions && (
                        <button type="button" className={BUTTON} onClick={() => openInstructions(groupId)} data-testid="projects-instructions-edit">{tr('common.edit')}</button>
                    )}
                </div>
                <div className={cn('rounded-lg border border-line bg-white px-3 py-2 text-[12px] dark:border-[#2b2b2b] dark:bg-panel-dark', !instructions && 'text-[#8a8a8a]')}>
                    <div className="line-clamp-3 whitespace-pre-wrap">
                        {instructions?.trim() || tr('projects.noInstructionsYetEveryChatIn')}
                    </div>
                </div>
            </section>

            <section className="flex flex-col gap-1.5" data-testid="projects-pinned">
                <div className="flex items-baseline justify-between">
                    <div className={SECTION_TITLE}>{tr('projects.pinnedProjectFiles')}</div>
                    <span className={MUTED}>{tr('projects.inEveryChatsContext')}</span>
                </div>
                {pinned.map(p => (
                    <div key={p} data-testid="projects-pinned-file" className="flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] dark:border-[#2b2b2b] dark:bg-panel-dark">
                        <button type="button" onClick={() => openFile(p)} className="min-w-0 flex-1 truncate text-left hover:underline" title={p}>{p}</button>
                        {canEdit && (
                            <button type="button" onClick={() => void act(() => pinProjectFile(groupId, p, false, baseUrl), tr('projects.couldNotUnpin'))}
                                data-testid="projects-unpin" className="text-[11.5px] text-accent hover:underline">{tr('projects.unpin')}</button>
                        )}
                    </div>
                ))}
                {canEdit && (
                    <div onDragOver={onDragOver('pinned')} onDragLeave={() => setDropTarget(null)} onDrop={onDrop('pinned')}
                        data-testid="projects-pin-drop"
                        className={cn('rounded-lg border border-dashed px-3 py-2 text-[12px] text-[#8a8a8a]',
                            dropTarget === 'pinned' ? 'border-accent bg-[#f2f1fd] dark:bg-[#0b2a4a]' : 'border-[#d4d4d4] dark:border-line-dark')}>
                        {tr('projects.dragAFileHereToPin')}
                    </div>
                )}
            </section>

            <section className="flex flex-col gap-1.5" data-testid="projects-files">
                <div className="flex items-center justify-between">
                    <div className={SECTION_TITLE}>{tr('projects.projectFiles')}</div>
                    {canEdit && (
                        <span>
                            <RowMenuButton items={addItems} onSelect={onAdd} name={tr('projects.projectFiles')} placement="header"
                                buttonTestId="projects-files-add" menuTestId="projects-files-add-menu" itemTestIdPrefix="projects-files-add-"
                                trigger={{ content: '+', label: tr('projects.addFiles'), className: cn(BUTTON, 'min-w-[28px] text-[14px] leading-[18px]') }} />
                            <input ref={uploadInput} type="file" multiple hidden data-testid="projects-files-input"
                                onChange={e => { if (e.target.files?.length) void upload(e.target.files, folder); e.target.value = ''; }} />
                            <input ref={folderInput} type="file" hidden data-testid="projects-files-folder-input" {...{ webkitdirectory: '' }}
                                onChange={e => { if (e.target.files?.length) void upload(e.target.files, folder, false, true); e.target.value = ''; }} />
                        </span>
                    )}
                </div>
                <p className={cn('m-0', MUTED)}>{tr('projects.sharedByEveryThreadAndKept')}</p>
                <nav aria-label={tr('projects.folder')} className="flex flex-wrap items-center gap-1 text-[12px]" data-testid="projects-files-crumbs">
                    <button type="button" onClick={() => changeFolder('')} className={cn('hover:underline', !folder && 'font-semibold')}>{tr('projects.files')}</button>
                    {crumbs.map((part, i) => (
                        <span key={i} className="flex items-center gap-1">
                            <span className="text-[#8a8a8a]">/</span>
                            <button type="button" onClick={() => changeFolder(crumbs.slice(0, i + 1).join('/'))}
                                className={cn('hover:underline', i === crumbs.length - 1 && 'font-semibold')}>{part}</button>
                        </span>
                    ))}
                </nav>
                <div onDragOver={onDragOver('files')} onDragLeave={() => setDropTarget(null)} onDrop={onDrop('files')}
                    data-testid="projects-files-list"
                    className={cn('flex flex-col rounded-lg border', dropTarget === 'files' ? 'border-accent bg-[#f2f1fd] dark:bg-[#0b2a4a]' : 'border-transparent')}>
                    {newFolder !== null && (
                        <NameInput initial="" placeholder={tr('projects.folderName')} testId="projects-files-folder-name"
                            onCancel={() => setNewFolder(null)}
                            onSubmit={name => { setNewFolder(null); void act(() => createProjectFolder(groupId, folder ? `${folder}/${name}` : name, baseUrl), tr('projects.couldNotCreateTheFolder')); }} />
                    )}
                    {listing === null && !listingError && <div className={cn('px-1 py-2', MUTED)}>{tr('common.loading')}</div>}
                    {listing && listing.entries.length === 0 && (
                        <div className={cn('rounded-lg border border-dashed border-[#d4d4d4] px-3 py-3 dark:border-line-dark', MUTED)} data-testid="projects-files-empty">
                            {folder ? tr('projects.thisFolderIsEmpty') : tr('projects.noFilesYetUploadOrDrop')}
                        </div>
                    )}
                    {listing?.entries.map(entry => renaming === entry.path ? (
                        <NameInput key={entry.path} initial={entry.name} placeholder={tr('projects.newName')} testId="projects-files-rename"
                            onCancel={() => setRenaming(null)}
                            onSubmit={name => {
                                setRenaming(null);
                                const parent = parentOf(entry.path);
                                if (name !== entry.name) void act(() => moveProjectFile(groupId, entry.path, parent ? `${parent}/${name}` : name, baseUrl), tr('projects.couldNotRename'));
                            }} />
                    ) : confirmDelete === entry.path ? (
                        <div key={entry.path} className="flex items-center gap-2 rounded-md bg-[#fef2f2] px-2 py-1.5 text-[12.5px] dark:bg-[#3a1d1d]" data-testid="projects-files-confirm-delete">
                            <span className="min-w-0 flex-1 truncate">{entry.isDir ? tr('projects.deleteNameAndEverythingInIt', { name: entry.name }) : entry.source ? tr('projects.removeNameTheOriginalStays', { name: entry.name }) : tr('projects.deleteName', { name: entry.name })}</span>
                            <button type="button" className="text-[12px] font-semibold text-[#dc2626]" data-testid="projects-files-delete-yes"
                                onClick={() => { setConfirmDelete(null); void act(() => deleteProjectFile(groupId, entry.path, baseUrl), tr('projects.couldNotDelete')); }}>{entry.source ? tr('common.remove') : tr('common.delete')}</button>
                            <button type="button" className="text-[12px]" onClick={() => setConfirmDelete(null)}>{tr('common.cancel')}</button>
                        </div>
                    ) : (
                        <div key={entry.path} data-testid="projects-file-row" data-path={entry.path}
                            draggable={!entry.isDir && canEdit}
                            onDragStart={e => { e.dataTransfer.setData(PROJECT_FILE_DRAG_TYPE, entry.path); e.dataTransfer.effectAllowed = 'copy'; }}
                            className="group flex items-center gap-2 border-b border-[#eeeeee] px-1 py-1.5 last:border-b-0 hover:bg-panel [@media(hover:none)]:relative [@media(hover:none)]:pr-12 [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:pr-12 dark:border-[#2b2b2b] dark:hover:bg-hover-dark-soft">
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                onClick={() => entry.isDir ? changeFolder(entry.path) : openFile(entry.path)}>
                                <span aria-hidden="true" className="flex w-4 flex-none justify-center">{entry.isDir ? '📁' : !entry.source ? '📄' : entry.source.documentId ? artifactIcon() : CLOUD}</span>
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-[12.5px]">
                                        {entry.name}
                                        {isPinned(entry.path) && <span className="ml-1.5 text-[11px] text-accent" data-testid="projects-file-pinned">{tr('projects.pinned')}</span>}
                                    </span>
                                    <span className={MUTED}>{entry.isDir ? tr('projects.folder') : `${formatFileSize(Number(entry.size))}${sourceLine(entry)}`}</span>
                                    {entry.source?.error && <span className="text-[11.5px] text-[#dc2626]" data-testid="projects-file-source-error">{entry.source.error}</span>}
                                </span>
                            </button>
                            <span className="flex-none text-[11px] text-[#8a8a8a]">{timeAgo(entry.updatedAt ? timestampDate(entry.updatedAt).toISOString() : undefined)}</span>
                            <RowMenuButton items={menuItems(entry)} onSelect={id => onMenu(entry, id)} name={entry.name}
                                buttonTestId="projects-file-menu" menuTestId="projects-file-menu-list" itemTestIdPrefix="projects-file-menu-" />
                        </div>
                    ))}
                </div>
                {listingError && <div role="alert" className="text-[12px] text-[#dc2626]">{listingError}</div>}
                {actionError && <div role="alert" className="text-[12px] text-[#dc2626]">{actionError}</div>}
                {providersError && <div role="alert" className="text-[12px] text-[#dc2626]">{providersError}</div>}
                {copiesError && <div role="alert" className="text-[12px] text-[#dc2626]">{copiesError}</div>}
                {picking === 'artifact' ? <ArtifactPicker {...picked} /> : picking && <StorageFilePicker provider={picking} {...picked} />}
            </section>

            <div className="flex items-center gap-2 border-t border-line pt-2 text-[12px] dark:border-[#2b2b2b]" data-testid="projects-files-storage">
                <span className="font-medium">{tr('projects.projectStorage')}</span>
                <span className={MUTED} role={storageError ? 'alert' : undefined}>
                    {storage
                        ? tr('projects.storageUsed', { usedBytes: formatStorageSize(Number(storage.usedBytes)), value: storage.freeBytes !== undefined ? ` ${tr('projects.freeBytesFree', { freeBytes: formatStorageSize(Number(storage.freeBytes)) })}` : '' })
                        : storageError ?? tr('projects.calculatingProjectStorage')}
                </span>
            </div>
        </div>
    );
}

function formatStorageSize(bytes: number): string {
    return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : formatFileSize(bytes);
}

/** An inline name field: Enter saves, Escape or blur with no change cancels. */
function NameInput({ initial, placeholder, testId, onSubmit, onCancel }: {
    initial: string; placeholder: string; testId: string; onSubmit: (name: string) => void; onCancel: () => void;
}) {
    const [value, setValue] = useState(initial);
    const submit = () => {
        const name = value.trim();
        if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') return onCancel();
        onSubmit(name);
    };
    return (
        <input autoFocus value={value} placeholder={placeholder} data-testid={testId} aria-label={placeholder}
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') submit(); else if (e.key === 'Escape') onCancel(); }}
            onBlur={submit}
            className="my-1 rounded-md border border-accent bg-white px-2 py-1 text-[12.5px] outline-none dark:bg-panel-dark" />
    );
}
