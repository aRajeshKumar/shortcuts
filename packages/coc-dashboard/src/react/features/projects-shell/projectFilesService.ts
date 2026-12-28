/**
 * Client for a project's shared files (FileService's PROJECT_FILES root; raw bytes from
 * `/api/raw?root=project-files`): the project's `files/` folder that every chat can read and write, and the files
 * pinned into every chat's context.
 */
import { FileService, RootKind, ShareService, type File as ProjectFile, type FileStorage, type StorageProvider } from '@plusplusoneplusplus/coc-api';
import { rawFilePath } from '@plusplusoneplusplus/coc-shared/coc';
import { createRpcClient, rpcTargetForBaseUrl } from '../../api/rpc';
import { sharingUnavailable } from '../../api/shares';
import { getApiBase } from '../../utils/config';
import { tr } from '../../../i18n';

export type { ProjectFile };

export interface ProjectFilesListing {
    /** The folder on the project's server (shown, never opened by the browser). */
    root: string;
    /** The listed folder, relative; '' is the top. */
    path: string;
    entries: ProjectFile[];
    pinnedFiles: string[];
    storage?: FileStorage;
}

const filesOf = (baseUrl?: string) => createRpcClient(FileService, rpcTargetForBaseUrl(baseUrl));
const rootOf = (groupId: string) => ({ kind: RootKind.PROJECT_FILES, id: groupId });

/** Every pinned file in the project (pins live anywhere under the files folder). */
async function pinnedFilesOf(groupId: string, baseUrl?: string): Promise<string[]> {
    const res = await filesOf(baseUrl).listFiles({ root: rootOf(groupId), recursive: true });
    return res.files.filter(f => f.pinned).map(f => f.path);
}

/** One folder: entries, pins (every pin in the project), the folder on the server and its storage. */
export async function listProjectFiles(groupId: string, folder: string, baseUrl?: string): Promise<ProjectFilesListing> {
    const [here, pinnedFiles] = await Promise.all([
        filesOf(baseUrl).listFiles({ root: rootOf(groupId), path: folder }),
        pinnedFilesOf(groupId, baseUrl),
    ]);
    return { root: here.rootPath, path: folder, entries: here.files, pinnedFiles, storage: here.storage };
}

/** Upload one file into `folder` (keeps its name; replaces a file already there). */
export async function uploadProjectFile(groupId: string, folder: string, file: Blob & { name: string }, baseUrl?: string): Promise<ProjectFile> {
    const content = await readBase64(file);
    const path = folder ? `${folder}/${file.name}` : file.name;
    const rpc = filesOf(baseUrl);
    const root = rootOf(groupId);
    const exists = await rpc.getFile({ root, path }).then(() => true, () => false);
    const res = exists
        ? await rpc.updateFile({ root, path, content, binary: true, updateMask: { paths: ['content'] } })
        : await rpc.createFile({ root, path, content, binary: true });
    return res.file!;
}

/** What a project file is a copy of: a file in a connected storage account, or an artifact. */
export type ProjectFileOrigin = { accountId: string; storageFileId: string } | { documentId: string };

/** Add a copy of `source` to `folder`; the server keeps it up to date. */
export async function addProjectFileCopy(groupId: string, folder: string, source: ProjectFileOrigin, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).createFile({ root: rootOf(groupId), path: folder, source });
}

/** Bring the copy at `path` ('' = every copy) up to date with its source. */
export async function refreshProjectFileCopies(groupId: string, path: string, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).refreshFiles({ root: rootOf(groupId), path });
}

/** The cloud storage that the project's server can add files from. */
export async function listFileProviders(baseUrl?: string): Promise<StorageProvider[]> {
    try {
        const known = await createRpcClient(ShareService, rpcTargetForBaseUrl(baseUrl)).listStorageAccounts({});
        return known.providers.filter(provider => provider.hasFiles);
    } catch (err) {
        if (sharingUnavailable(err)) return [];
        throw err;
    }
}

export async function createProjectFolder(groupId: string, folder: string, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).createFile({ root: rootOf(groupId), path: folder, isDir: true });
}

export async function moveProjectFile(groupId: string, from: string, to: string, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).updateFile({ root: rootOf(groupId), path: from, file: { path: to }, updateMask: { paths: ['path'] } });
}

export async function pinProjectFile(groupId: string, filePath: string, pinned: boolean, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).updateFile({ root: rootOf(groupId), path: filePath, file: { pinned }, updateMask: { paths: ['pinned'] } });
}

export async function deleteProjectFile(groupId: string, filePath: string, baseUrl?: string): Promise<void> {
    await filesOf(baseUrl).deleteFile({ root: rootOf(groupId), path: filePath });
}

/** Where the browser opens (or, with `download`, saves) a project file. */
export function projectFileUrl(groupId: string, filePath: string, baseUrl?: string, download = false): string {
    const api = baseUrl ? `${baseUrl.replace(/\/+$/, '')}/api` : getApiBase();
    return `${api}${rawFilePath({ root: 'project-files', id: groupId, download, path: filePath })}`;
}

function readBase64(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = String(reader.result ?? '');
            resolve(result.slice(result.indexOf(',') + 1));
        };
        reader.onerror = () => reject(reader.error ?? new Error(tr('projects.couldNotReadTheFile')));
        reader.readAsDataURL(file);
    });
}
