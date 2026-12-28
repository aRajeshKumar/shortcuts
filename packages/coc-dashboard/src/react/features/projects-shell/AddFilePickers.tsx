/**
 * The dialogs behind the project files' "+" menu that choose what to add a copy of: files in a connected cloud storage
 * account (OneDrive), or artifacts of the project's chats. The server keeps the copies up to date.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { timestampDate } from '@bufbuild/protobuf/wkt';
import type { StorageAccount, StorageFile, StorageProvider } from '@plusplusoneplusplus/coc-api';
import { Button, cn, Dialog } from '../../ui';
import { getCocClientFor, getSpaCocClientErrorMessage } from '../../api/cocClient';
import { sharesRpc } from '../../api/shares';
import { formatFileSize } from '../../types/attachments';
import { artifactKindLabel, artifactKindOf } from './ArtifactStrip';
import { filterArtifacts, loadAllArtifacts, projectSources, type ListedArtifact } from './ArtifactsView';
import { addProjectFileCopy, type ProjectFileOrigin } from './projectFilesService';
import { timeAgo, type ShellProject } from './projectsModel';
import { artifactIcon } from './ThreadList';
import { tr } from '../../../i18n';

const MUTED = 'text-[11.5px] text-ink-soft dark:text-ink-dark-soft';
const FIELD = 'min-w-0 rounded-md border border-[#d4d4d4] bg-white px-2 py-1.5 text-[13px] dark:border-line-dark dark:bg-page-dark';
const ROW = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-panel dark:hover:bg-hover-dark';

interface PickerProps {
    project: ShellProject;
    /** The project folder that the copies go to; '' is the top. */
    folder: string;
    onClose: () => void;
    onAdded: () => void;
}

/** The picked sources, by id, and adding them to the project one after another. */
function usePicked({ project, folder, onAdded }: PickerProps) {
    const [picked, setPicked] = useState<ReadonlyMap<string, ProjectFileOrigin>>(new Map());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const toggle = (id: string, origin: ProjectFileOrigin) => setPicked(before => {
        const next = new Map(before);
        if (!next.delete(id)) next.set(id, origin);
        return next;
    });
    const add = async () => {
        setBusy(true);
        setError(null);
        try {
            for (const [id, origin] of picked) {
                await addProjectFileCopy(project.workspaceId, folder, origin, project.baseUrl);
                // What is added stays added when a later one fails.
                setPicked(before => new Map([...before].filter(([other]) => other !== id)));
            }
            onAdded();
        } catch (err) {
            setError(getSpaCocClientErrorMessage(err, tr('projects.couldNotAdd')));
            setBusy(false);
        }
    };
    return { picked, toggle, busy, error, add };
}

function PickerDialog({ title, id, onClose, choice, error, children }: {
    title: string; id: string; onClose: () => void; choice: ReturnType<typeof usePicked>; error?: string | null; children: ReactNode;
}) {
    const { picked, busy, add } = choice;
    const shownError = choice.error ?? error;
    return (
        <Dialog open onClose={onClose} title={title} id={id}
            footer={<>
                <Button variant="secondary" onClick={onClose}>{tr('common.cancel')}</Button>
                <Button variant="primary" onClick={() => void add()} disabled={busy || picked.size === 0} data-testid={`${id}-submit`}>
                    {busy ? tr('projects.adding') : picked.size ? tr('projects.addCountFiles', { count: picked.size }) : tr('common.add')}
                </Button>
            </>}>
            <div className="flex flex-col gap-2 text-[13px]">
                {children}
                {shownError && <div role="alert" className="text-[12px] text-[#dc2626]">{shownError}</div>}
                <p className={cn('m-0', MUTED)}>{tr('projects.copiesStayUpToDate')}</p>
            </div>
        </Dialog>
    );
}

function PickerList({ children, testId }: { children: ReactNode; testId: string }) {
    return <div className="h-72 overflow-y-auto rounded-md border border-line p-1 dark:border-line-dark" data-testid={testId}>{children}</div>;
}

interface Crumb { id: string; name: string }

export function StorageFilePicker({ provider, ...props }: PickerProps & { provider: StorageProvider }) {
    const { project, onClose } = props;
    const rpc = useMemo(() => sharesRpc(getCocClientFor(project.baseUrl)), [project.baseUrl]);
    const choice = usePicked(props);
    const [accounts, setAccounts] = useState<StorageAccount[] | null>(null);
    const [accountId, setAccountId] = useState('');
    const [path, setPath] = useState<Crumb[]>([]);
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState('');
    const [found, setFound] = useState<{ files: StorageFile[]; truncated: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        rpc.listStorageAccounts({}).then(known => {
            if (!live) return;
            const own = known.accounts.filter(account => account.providerId === provider.id);
            setAccounts(own);
            setAccountId(own[0]?.id ?? '');
        }, err => { if (live) setError(getSpaCocClientErrorMessage(err, tr('projects.couldNotLoadFiles'))); });
        return () => { live = false; };
    }, [rpc, provider.id]);

    useEffect(() => {
        const timer = setTimeout(() => setSearch(query.trim()), 300);
        return () => clearTimeout(timer);
    }, [query]);

    const folderId = path.at(-1)?.id ?? '';
    useEffect(() => {
        if (!accountId) return;
        let live = true;
        setFound(null);
        setError(null);
        rpc.listStorageFiles(search ? { accountId, query: search } : { accountId, folderId }).then(
            answer => { if (live) setFound(answer); },
            err => { if (live) setError(getSpaCocClientErrorMessage(err, tr('projects.couldNotLoadFiles'))); },
        );
        return () => { live = false; };
    }, [rpc, accountId, folderId, search]);

    const open = (file: StorageFile) => {
        // A folder that a search found is shown on its own: where it is, is not known.
        setPath(before => [...(search ? [] : before), { id: file.id, name: file.name }]);
        setQuery('');
        setSearch('');
    };
    const title = tr('projects.addFilesFromName', { name: provider.name });

    if (accounts?.length === 0) {
        return (
            <Dialog open onClose={onClose} title={title} id="projects-storage-picker"
                footer={<Button variant="secondary" onClick={onClose}>{tr('common.cancel')}</Button>}>
                <div className="flex flex-col items-start gap-3 text-[13px]">
                    <span>{tr('projects.connectNameToChooseFiles', { name: provider.name })}</span>
                    <a href="#admin/settings/providers" onClick={onClose} data-testid="projects-storage-connect"
                        className="rounded bg-accent px-2.5 py-1 text-[12.5px] text-white no-underline hover:bg-accent-strong">{tr('canvas.shareConnect')}</a>
                </div>
            </Dialog>
        );
    }
    return (
        <PickerDialog title={title} id="projects-storage-picker" onClose={onClose} choice={choice} error={error}>
            <div className="flex gap-2">
                <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('projects.searchName', { name: provider.name })}
                    aria-label={tr('projects.searchName', { name: provider.name })} className={cn(FIELD, 'flex-1')} data-testid="projects-storage-search" />
                {accounts && accounts.length > 1 && (
                    <select value={accountId} onChange={e => { setAccountId(e.target.value); setPath([]); }} aria-label={tr('projects.accountOfName', { name: provider.name })}
                        className={cn(FIELD, 'max-w-[45%]')} data-testid="projects-storage-account">
                        {accounts.map(account => <option key={account.id} value={account.id}>{account.login}</option>)}
                    </select>
                )}
            </div>
            {!search && (
                <nav aria-label={tr('projects.folder')} className="flex flex-wrap items-center gap-1 text-[12px]" data-testid="projects-storage-crumbs">
                    {[{ id: '', name: accounts?.length === 1 ? `${provider.name} · ${accounts[0].login}` : provider.name }, ...path].map((crumb, i) => (
                        <span key={crumb.id} className="flex items-center gap-1">
                            {i > 0 && <span className="text-[#8a8a8a]">/</span>}
                            <button type="button" onClick={() => setPath(path.slice(0, i))} className={cn('hover:underline', i === path.length && 'font-semibold')}>{crumb.name}</button>
                        </span>
                    ))}
                </nav>
            )}
            <PickerList testId="projects-storage-files">
                {!found && !error && <div className={cn('px-2 py-1', MUTED)}>{tr('common.loading')}</div>}
                {found?.files.length === 0 && <div className={cn('px-2 py-1', MUTED)}>{search ? tr('projects.noFilesMatch') : tr('projects.thisFolderIsEmpty')}</div>}
                {found?.files.map(file => file.isDir ? (
                    <button key={file.id} type="button" className={ROW} onClick={() => open(file)} data-testid="projects-storage-folder">
                        <span aria-hidden="true" className="w-4 flex-none text-center">📁</span>
                        <span className="min-w-0 flex-1 truncate">{file.name}</span>
                        <span aria-hidden="true" className={MUTED}>›</span>
                    </button>
                ) : (
                    <label key={file.id} className={ROW} data-testid="projects-storage-file">
                        <input type="checkbox" className="w-4 flex-none" checked={choice.picked.has(`${accountId}/${file.id}`)} disabled={choice.busy}
                            onChange={() => choice.toggle(`${accountId}/${file.id}`, { accountId, storageFileId: file.id })} />
                        <span className="min-w-0 flex-1 truncate">{file.name}</span>
                        <span className={cn('flex-none', MUTED)}>{formatFileSize(Number(file.size))}</span>
                        <span className={cn('w-8 flex-none text-right', MUTED)}>{file.updatedAt && timeAgo(timestampDate(file.updatedAt).toISOString())}</span>
                    </label>
                ))}
                {found?.truncated && <div className={cn('px-2 py-1', MUTED)}>{tr('projects.moreFilesNotShown')}</div>}
            </PickerList>
        </PickerDialog>
    );
}

export function ArtifactPicker(props: PickerProps) {
    const { project, onClose } = props;
    const choice = usePicked(props);
    const [artifacts, setArtifacts] = useState<ListedArtifact[] | null>(null);
    const [query, setQuery] = useState('');

    useEffect(() => {
        let live = true;
        // The project's server only reads its own artifacts, so those of threads on other servers can't be added.
        const show = (items: ListedArtifact[]) => { if (live) setArtifacts(items.filter(({ source }) => source.baseUrl === project.baseUrl)); };
        void loadAllArtifacts(projectSources([project])).then(reads => show(reads.items));
        return () => { live = false; };
    }, [project]);
    const shown = useMemo(() => filterArtifacts(artifacts ?? [], query), [artifacts, query]);

    return (
        <PickerDialog title={tr('projects.addAnArtifact')} id="projects-artifact-picker" onClose={onClose} choice={choice}>
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('projects.searchArtifacts')} aria-label={tr('projects.searchArtifacts')} className={FIELD} />
            <PickerList testId="projects-artifact-list">
                {artifacts === null && <div className={cn('px-2 py-1', MUTED)}>{tr('common.loading')}</div>}
                {artifacts && shown.length === 0 && <div className={cn('px-2 py-1', MUTED)}>{artifacts.length ? tr('projects.noArtifactsMatch') : tr('projects.noArtifactsYetAskAChat')}</div>}
                {shown.map(({ artifact, thread }) => (
                    <label key={artifact.path} className={ROW} data-testid="projects-artifact-option">
                        <input type="checkbox" className="w-4 flex-none" checked={choice.picked.has(artifact.path)} disabled={choice.busy}
                            onChange={() => choice.toggle(artifact.path, { documentId: artifact.path })} />
                        <span className="flex-none">{artifactIcon(artifactKindOf(artifact))}</span>
                        <span className="min-w-0 flex-1 truncate">{artifact.name || tr('projects.untitled')}</span>
                        <span className={cn('max-w-[45%] flex-none truncate', MUTED)}>{thread?.title || artifactKindLabel(artifact)}</span>
                    </label>
                ))}
            </PickerList>
        </PickerDialog>
    );
}
