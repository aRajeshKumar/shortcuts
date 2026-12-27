/**
 * Workspace file previews, in Rust (`rust/core/src/task_files`): which files of a
 * workspace may be read, and what a preview of one shows. Pinned by
 * `rust/core/tests/fixtures/task_files/golden.json`.
 */

import * as os from 'os';
import * as url from 'url';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['previewFileTarget', 'previewWorkspaceFile', 'resolveWorkspaceFile', 'embeddableHtmlFile'] as const;

export type NativeTaskFilesAddon = Pick<typeof Bindings, (typeof FUNCTIONS)[number]>;

/** Load the task files capability, or throw a {@link NativeAddonLoadError}. */
export function loadNativeTaskFiles(): NativeTaskFilesAddon {
    const addon = loadNativeAddon() as Partial<NativeTaskFilesAddon> | null;
    if (FUNCTIONS.every(name => typeof addon?.[name] === 'function')) return addon as NativeTaskFilesAddon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the task files capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** Awaits native work, turning a refusal into the error `refused` makes of it. */
async function answer<T>(work: Promise<T>, refused: (message: string, status: number) => Error): Promise<T> {
    try {
        return await work;
    } catch (error) {
        const refusal = /^refused:(\d+)\n([\s\S]*)$/.exec(error instanceof Error ? error.message : '');
        throw refusal ? refused(refusal[2], Number(refusal[1])) : error;
    }
}

// ── File previews ───────────────────────────────────────────────────────────

/** A preview failure with the HTTP status to answer. */
export class FilePreviewError extends Error {
    constructor(readonly status: 400 | 403 | 404 | 413 | 415 | 500, message: string) {
        super(message);
        this.name = 'FilePreviewError';
    }
}

/** The workspace a preview is for, with what the caller looked up about it. */
export type PreviewRequest = Bindings.PreviewRequest;
/** A path a preview may read, as asked for and as it is on disk. */
export type PreviewTarget = Bindings.PreviewFileTarget;
/** What a path names, without reading it. */
export type ResolvedFile = Bindings.ResolvedWorkspaceFile;

export type FilePreview = { path: string; resolvedWorkspaceId: string; name: string } & (
    | { type: 'directory'; entries: Array<{ name: string; isDirectory: boolean }>; totalEntries: number; truncated: boolean }
    | { type: 'image'; mimeType: string; data: Buffer; size: number }
    | { type: 'image-too-large'; size: number }
    /** `content` is the whole text, when every line was asked for. */
    | { type: 'file'; lines: string[]; totalLines: number; truncated: boolean; language: string; mtime: number; content?: string }
);

const previewCall = <T>(work: Promise<T>) =>
    answer(work, (message, status) => new FilePreviewError(status as FilePreviewError['status'], message));

/**
 * File previews of one workspace. A path is relative to the workspace root
 * (for a project: its members; for a sandbox: its checkouts first) or
 * absolute under the workspace, a member, the data folder, the task folder or
 * a trusted folder. Failures throw {@link FilePreviewError}.
 */
export class WorkspacePreviews {
    private readonly native = loadNativeTaskFiles();

    constructor(private readonly workspace: PreviewRequest) {}

    /** Resolves and checks a path; 404 when it doesn't exist. */
    target(path: string): Promise<PreviewTarget> {
        return previewCall(this.native.previewFileTarget(this.workspace, path));
    }

    /** A file's first `lines` lines (default 20, 0 = all, at most 500), an image, or a folder's first entries. */
    preview(path: string, lines?: number): Promise<FilePreview> {
        return previewCall(this.native.previewWorkspaceFile(this.workspace, path, lines)) as Promise<FilePreview>;
    }

    resolve(path: string): Promise<ResolvedFile> {
        return previewCall(this.native.resolveWorkspaceFile(this.workspace, path));
    }

    /**
     * The real path of an HTML file (a path or `file://` URL) that may be
     * shown in a sandboxed frame: in the workspace, its outputs folder, a
     * trusted folder, or `~/.codex` and `~/.claude`.
     */
    async html(path: string): Promise<string> {
        let file = path;
        if (path.toLowerCase().startsWith('file://')) {
            try {
                file = url.fileURLToPath(path);
            } catch {
                throw new FilePreviewError(400, 'Invalid path');
            }
        }
        return previewCall(this.native.embeddableHtmlFile(this.workspace, file, os.homedir()));
    }
}
