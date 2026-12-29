/**
 * Tests for the Context tab's instructions card, pinned files and project files browser.
 */

import { timestampNow } from '@bufbuild/protobuf/wkt';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const service = vi.hoisted(() => ({
    listProjectFiles: vi.fn(),
    getProjectFilesStorage: vi.fn(),
    uploadProjectFile: vi.fn(),
    createProjectFolder: vi.fn(),
    moveProjectFile: vi.fn(),
    pinProjectFile: vi.fn(),
    deleteProjectFile: vi.fn(),
    listFileProviders: vi.fn(),
    refreshProjectFileCopies: vi.fn(),
    addProjectFileCopy: vi.fn(),
    projectFileUrl: vi.fn((groupId: string, p: string, _base?: string, download?: boolean) => `/files/${groupId}/${p}${download ? '?download=1' : ''}`),
}));
const shares = vi.hoisted(() => ({ listStorageAccounts: vi.fn(), listStorageFiles: vi.fn() }));
const loadAllArtifacts = vi.hoisted(() => vi.fn());
const openTab = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/react/features/repo-detail/unified-right-panel/unifiedPanelOpen', () => ({ openUnifiedPanelTab: openTab }));
vi.mock('../../../../src/react/features/repo-detail/explorer/PreviewPane', () => ({
    PreviewPane: (props: { repoId: string; routingRef?: string | null; filePath: string; markdownPreview?: boolean }) => (
        <div data-testid="file-preview" data-owner={props.repoId} data-route={props.routingRef} data-path={props.filePath} data-markdown={props.markdownPreview} />
    ),
}));
vi.mock('../../../../src/react/features/projects-shell/projectFilesService', () => service);
vi.mock('../../../../src/react/api/shares', () => ({ sharesRpc: () => shares, sharingUnavailable: () => false }));
vi.mock('../../../../src/react/features/projects-shell/ArtifactsView', async original => ({ ...await original<object>(), loadAllArtifacts }));
vi.mock('../../../../src/react/api/cocClient', async original => ({
    ...await original<object>(),
    getSpaCocClientErrorMessage: (err: unknown, fallback: string) => err instanceof Error ? err.message : fallback,
}));

import { ProjectFilesPanel, PROJECT_FILE_DRAG_TYPE } from '../../../../src/react/features/projects-shell/ProjectFilesPanel';
import { ProjectInstructionsOpenerProvider } from '../../../../src/react/features/chat/conversation/tool-calls/ProjectInstructionsLine';
import { buildProjectSections } from '../../../../src/react/features/projects-shell/projectsModel';
import { UnifiedPanelHostProvider } from '../../../../src/react/features/repo-detail/unified-right-panel/unifiedPanelHost';

const project = buildProjectSections([{ id: 'group-a', name: 'A', virtual: true }])[0].projects[0];
const now = timestampNow();
const remoteProject = { ...project, selectionId: 'remote:box:group-a', baseUrl: 'https://remote.test', serverId: 'box', serverLabel: 'Box' };

function viewport(width: number) {
    window.matchMedia = vi.fn((query: string) => ({
        matches: query.includes('min-width: 1024') ? width >= 1024
            : query.includes('max-width: 767') ? width < 768 : width >= 768 && width < 1024,
        media: query, addEventListener() {}, removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
}

function listing(overrides: Record<string, unknown> = {}) {
    return {
        root: '/data/repos/group-a/files',
        path: '',
        entries: [
            { path: 'specs', name: 'specs', isDir: true, size: 0n, updatedAt: now },
            { path: 'design.md', name: 'design.md', isDir: false, size: 2048n, updatedAt: now },
        ],
        pinnedFiles: ['design.md'],
        ...overrides,
    };
}

function rowFor(path: string): HTMLElement {
    return screen.getAllByTestId('projects-file-row').find(r => r.getAttribute('data-path') === path)!;
}

function openMenu(path: string, item: string) {
    fireEvent.click(within(rowFor(path)).getByTestId('projects-file-menu'));
    fireEvent.click(screen.getByTestId(`projects-file-menu-${item}`));
}

function add(item: string) {
    fireEvent.click(screen.getByTestId('projects-files-add'));
    fireEvent.click(screen.getByTestId(`projects-files-add-${item}`));
}

describe('ProjectFilesPanel', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        viewport(1440);
        openTab.mockClear();
        Object.values(service).forEach(fn => fn.mockClear());
        service.listProjectFiles.mockReset().mockResolvedValue(listing());
        service.getProjectFilesStorage.mockReset().mockResolvedValue({ usedBytes: 2048n, freeBytes: 5n * 1024n ** 3n });
        service.pinProjectFile.mockReset().mockResolvedValue({ pinnedFiles: [] });
        service.moveProjectFile.mockReset().mockResolvedValue({});
        service.deleteProjectFile.mockReset().mockResolvedValue({});
        service.createProjectFolder.mockReset().mockResolvedValue({});
        service.listFileProviders.mockReset().mockResolvedValue([{ id: 'onedrive', name: 'OneDrive' }]);
        service.refreshProjectFileCopies.mockReset().mockResolvedValue(undefined);
        service.addProjectFileCopy.mockReset().mockResolvedValue(undefined);
        service.uploadProjectFile.mockReset().mockImplementation(async (_g: string, folder: string, file: File) => ({ path: folder ? `${folder}/${file.name}` : file.name }));
    });

    it.each([project, remoteProject])('opens rows and pins in the chat panel on $selectionId', async target => {
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        render(<UnifiedPanelHostProvider host={{ workspaceId: 'group-a', chatId: 'chat-current' }}>
            <ProjectFilesPanel project={target} canEdit={false} />
        </UnifiedPanelHostProvider>);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(within(rowFor('design.md')).getByText('design.md'));
        fireEvent.click(within(screen.getByTestId('projects-pinned-file')).getByRole('button', { name: 'design.md' }));
        expect(openTab).toHaveBeenCalledTimes(2);
        expect(openTab).toHaveBeenLastCalledWith('group-a', {
            kind: 'file', ownerWorkspaceId: 'group-a', ownerRoutingRef: target.baseUrl ? target.selectionId : null,
            chatId: 'chat-current', resourceId: '__workspace_preview__:/data/repos/group-a/files/design.md', label: 'design.md',
            ...(target.baseUrl ? { repoLabel: 'Box' } : {}),
        });
        expect(browser).not.toHaveBeenCalled();
        expect(service.listProjectFiles).toHaveBeenCalledWith('group-a', '', target.baseUrl);
    });

    it('opens from Environment without a host and reveals the panel', async () => {
        const reveal = vi.fn();
        render(<ProjectFilesPanel project={remoteProject} chatId="orchestrator" canEdit={false} onOpenInPanel={reveal} />);
        await screen.findAllByTestId('projects-file-row');
        openMenu('design.md', 'open');
        expect(openTab).toHaveBeenCalledWith('group-a', expect.objectContaining({ chatId: 'orchestrator', ownerRoutingRef: remoteProject.selectionId }));
        expect(reveal).toHaveBeenCalledOnce();
    });

    it.each([375, 900, 1023])('shows a full-width remote preview at %ipx and returns to the list', async width => {
        viewport(width);
        const reveal = vi.fn();
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        render(<ProjectFilesPanel project={remoteProject} canEdit={false} onOpenInPanel={reveal} />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(within(screen.getByTestId('projects-pinned-file')).getByRole('button', { name: 'design.md' }));
        const preview = await screen.findByTestId('file-preview');
        expect(preview.getAttribute('data-route')).toBe(remoteProject.selectionId);
        expect(preview.getAttribute('data-path')).toBe('__workspace_preview__:/data/repos/group-a/files/design.md');
        expect(preview.getAttribute('data-markdown')).toBe('true');
        expect(openTab).not.toHaveBeenCalled();
        expect(browser).not.toHaveBeenCalled();
        expect(reveal).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId('project-file-back'));
        expect(screen.queryByTestId('project-file-full-width')).toBeNull();
        expect(rowFor('design.md')).toBeTruthy();
    });

    it('uses the panel at exactly 1024px', async () => {
        viewport(1024);
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        openMenu('design.md', 'open');
        expect(openTab).toHaveBeenCalledOnce();
        expect(screen.queryByTestId('project-file-full-width')).toBeNull();
    });

    it.each(['README', 'package.lock', 'view.mdx', 'picture.png'])('previews supported file %s using the server format policy', async path => {
        service.listProjectFiles.mockResolvedValue(listing({ entries: [{ path, name: path, isDir: false, size: 20n, updatedAt: now }] }));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(within(rowFor(path)).getByText(path));
        expect(openTab).toHaveBeenCalledWith('group-a', expect.objectContaining({ label: path }));
    });

    it('returns from a narrow local preview with Escape', async () => {
        viewport(375);
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        openMenu('design.md', 'open');
        await screen.findByTestId('file-preview');
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByTestId('project-file-full-width')).toBeNull());
        expect(rowFor('design.md')).toBeTruthy();
    });

    it.each([375, 1440])('keeps unsupported files and explicit browser menu actions on their server at %ipx', async width => {
        viewport(width);
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        service.listProjectFiles.mockResolvedValue(listing({ entries: [
            { path: 'manual.pdf', name: 'manual.pdf', isDir: false, size: 20n, updatedAt: now },
            { path: 'design.md', name: 'design.md', isDir: false, size: 20n, updatedAt: now },
        ] }));
        render(<ProjectFilesPanel project={remoteProject} canEdit={false} />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(within(rowFor('manual.pdf')).getByText('manual.pdf'));
        openMenu('design.md', 'open-browser');
        expect(browser).toHaveBeenCalledTimes(2);
        expect(service.projectFileUrl).toHaveBeenCalledWith('group-a', 'manual.pdf', remoteProject.baseUrl);
        expect(service.projectFileUrl).toHaveBeenCalledWith('group-a', 'design.md', remoteProject.baseUrl);
        expect(browser).toHaveBeenLastCalledWith('/files/group-a/design.md', '_blank', 'noopener');
        expect(openTab).not.toHaveBeenCalled();
    });

    it('keeps download separate from opening and omits file actions on folders', async () => {
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<ProjectFilesPanel project={remoteProject} canEdit={false} />);
        await screen.findAllByTestId('projects-file-row');
        openMenu('design.md', 'download');
        expect(service.projectFileUrl).toHaveBeenCalledWith('group-a', 'design.md', remoteProject.baseUrl, true);
        expect(openTab).not.toHaveBeenCalled();
        fireEvent.click(within(rowFor('specs')).getByTestId('projects-file-menu'));
        expect(screen.queryByTestId('projects-file-menu-open')).toBeNull();
        expect(screen.queryByTestId('projects-file-menu-open-browser')).toBeNull();
    });

    it('shows instructions, pinned files, the listing and storage', async () => {
        service.getProjectFilesStorage.mockResolvedValue({
            usedBytes: 64116n * 1024n ** 2n / 10n,
            freeBytes: 5n * 1024n ** 3n,
        });
        render(<ProjectFilesPanel project={project} instructions="Always open a PR." canEdit />);
        await screen.findAllByTestId('projects-file-row');
        expect(screen.getByTestId('projects-instructions-card').textContent).toContain('Always open a PR.');
        expect(screen.getAllByTestId('projects-pinned-file').map(r => r.textContent)).toEqual(['design.mdUnpin']);
        expect(screen.getAllByTestId('projects-file-row').map(r => r.getAttribute('data-path'))).toEqual(['specs', 'design.md']);
        expect(within(rowFor('design.md')).getByTestId('projects-file-pinned')).toBeTruthy();
        await waitFor(() => expect(screen.getByTestId('projects-files-storage').textContent).toContain('6.3 GB used · 5.0 GB free'));
        expect(service.listProjectFiles).toHaveBeenCalledWith('group-a', '', undefined);
        expect(service.getProjectFilesStorage).toHaveBeenCalledWith('group-a', undefined);
    });

    it('shows files before storage is measured and does not remeasure when opening a folder', async () => {
        let resolveStorage!: (value: { usedBytes: bigint; freeBytes: bigint }) => void;
        service.getProjectFilesStorage.mockReturnValue(new Promise(resolve => { resolveStorage = resolve; }));
        render(<ProjectFilesPanel project={project} canEdit />);

        await screen.findAllByTestId('projects-file-row');
        expect(screen.getByTestId('projects-files-storage').textContent).toContain('Calculating…');
        expect(service.getProjectFilesStorage).toHaveBeenCalledTimes(1);

        service.listProjectFiles.mockResolvedValueOnce(listing({ path: 'specs', entries: [] }));
        fireEvent.click(within(rowFor('specs')).getByText('specs'));
        await screen.findByTestId('projects-files-empty');
        expect(service.getProjectFilesStorage).toHaveBeenCalledTimes(1);

        resolveStorage({ usedBytes: 6411n * 1024n ** 2n, freeBytes: 5n * 1024n ** 3n });
        await waitFor(() => expect(screen.getByTestId('projects-files-storage').textContent).toContain('6.3 GB used'));
    });

    it.each([
        { instructions: 'One\nTwo\nThree\nFour', text: 'One\nTwo\nThree\nFour' },
        { instructions: undefined, text: 'No instructions yet' },
    ])('clamps the instructions preview without padding', async ({ instructions, text }) => {
        render(<ProjectFilesPanel project={project} instructions={instructions} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        const preview = screen.getByTestId('projects-instructions-card').querySelector('.line-clamp-3')!;
        expect(preview.textContent).toContain(text);
        expect(preview.classList.contains('whitespace-pre-wrap')).toBe(true);
        expect([...preview.classList].some(name => /^!?p[trblxyse]?-/.test(name))).toBe(false);
        expect(preview.parentElement?.classList.contains('py-2')).toBe(true);
    });

    it('opens the instructions editor through the opener', async () => {
        const open = vi.fn();
        render(
            <ProjectInstructionsOpenerProvider value={open}>
                <ProjectFilesPanel project={project} canEdit />
            </ProjectInstructionsOpenerProvider>,
        );
        expect(screen.getByTestId('projects-instructions-card').textContent).toContain('No instructions yet');
        fireEvent.click(screen.getByTestId('projects-instructions-edit'));
        expect(open).toHaveBeenCalledWith('group-a');
    });

    it('opens folders and goes back with the breadcrumbs', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        service.listProjectFiles.mockResolvedValueOnce(listing({ path: 'specs', entries: [] }));
        fireEvent.click(within(rowFor('specs')).getByText('specs'));
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', 'specs', undefined));
        expect((await screen.findByTestId('projects-files-empty')).textContent).toContain('This folder is empty.');
        fireEvent.click(within(screen.getByTestId('projects-files-crumbs')).getByText('Files'));
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', '', undefined));
    });

    it('pins, unpins, renames and deletes from the row menu', async () => {
        service.listProjectFiles.mockResolvedValue(listing({
            entries: [{ path: 'notes.md', name: 'notes.md', isDir: false, size: 10n, updatedAt: now }],
            pinnedFiles: [],
        }));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');

        openMenu('notes.md', 'pin');
        await waitFor(() => expect(service.pinProjectFile).toHaveBeenCalledWith('group-a', 'notes.md', true, undefined));

        openMenu('notes.md', 'rename');
        const input = screen.getByTestId('projects-files-rename');
        fireEvent.change(input, { target: { value: 'plan.md' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(service.moveProjectFile).toHaveBeenCalledWith('group-a', 'notes.md', 'plan.md', undefined));

        await screen.findAllByTestId('projects-file-row');
        openMenu('notes.md', 'delete');
        fireEvent.click(screen.getByTestId('projects-files-delete-yes'));
        await waitFor(() => expect(service.deleteProjectFile).toHaveBeenCalledWith('group-a', 'notes.md', undefined));
    });

    it('unpins from the Pinned list', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        fireEvent.click(await screen.findByTestId('projects-unpin'));
        await waitFor(() => expect(service.pinProjectFile).toHaveBeenCalledWith('group-a', 'design.md', false, undefined));
    });

    it('rejects folder names with slashes and creates valid ones in the open folder', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        add('new-folder');
        let input = screen.getByTestId('projects-files-folder-name');
        fireEvent.change(input, { target: { value: 'a/b' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(service.createProjectFolder).not.toHaveBeenCalled();
        add('new-folder');
        input = screen.getByTestId('projects-files-folder-name');
        fireEvent.change(input, { target: { value: 'drafts' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(service.createProjectFolder).toHaveBeenCalledWith('group-a', 'drafts', undefined));
    });

    it('keeps an action error through reloads until the next action', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            service.createProjectFolder.mockRejectedValueOnce(new Error('reports already exists'));
            render(<ProjectFilesPanel project={project} canEdit />);
            await screen.findAllByTestId('projects-file-row');
            add('new-folder');
            const input = screen.getByTestId('projects-files-folder-name');
            fireEvent.change(input, { target: { value: 'reports' } });
            const before = service.listProjectFiles.mock.calls.length;
            fireEvent.keyDown(input, { key: 'Enter' });
            expect((await screen.findByRole('alert')).textContent).toBe('reports already exists');
            await waitFor(() => expect(service.listProjectFiles.mock.calls.length).toBeGreaterThan(before));
            expect(screen.getByRole('alert').textContent).toBe('reports already exists');

            const calls = service.listProjectFiles.mock.calls.length;
            await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
            expect(service.listProjectFiles.mock.calls.length).toBeGreaterThan(calls);
            expect(screen.getByRole('alert').textContent).toBe('reports already exists');
            await act(async () => { fireEvent.focus(window); });
            expect(screen.getByRole('alert').textContent).toBe('reports already exists');
            service.refreshProjectFileCopies.mockRejectedValueOnce(undefined);
            await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
            expect(screen.getByText('reports already exists')).toBeTruthy();
            expect(screen.getByText('Could not update the copies.')).toBeTruthy();
            await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
            expect(screen.queryByText('Could not update the copies.')).toBeNull();
            expect(screen.getByText('reports already exists')).toBeTruthy();

            add('new-folder');
            const next = screen.getByTestId('projects-files-folder-name');
            fireEvent.change(next, { target: { value: 'drafts' } });
            fireEvent.keyDown(next, { key: 'Enter' });
            await waitFor(() => expect(service.createProjectFolder).toHaveBeenCalledTimes(2));
            await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        } finally {
            vi.useRealTimers();
        }
    });

    it('clears an action error when opening another folder', async () => {
        service.createProjectFolder.mockRejectedValueOnce(new Error('reports already exists'));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        add('new-folder');
        const input = screen.getByTestId('projects-files-folder-name');
        fireEvent.change(input, { target: { value: 'reports' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await screen.findByRole('alert');
        fireEvent.click(within(rowFor('specs')).getByText('specs'));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows an upload failure after navigating to another folder', async () => {
        let rejectUpload!: (error: Error) => void;
        service.uploadProjectFile.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectUpload = reject; }));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        const file = new File(['x'], 'report.txt');
        fireEvent.change(screen.getByTestId('projects-files-input'), { target: { files: [file] } });
        service.listProjectFiles.mockResolvedValue(listing({ path: 'specs', entries: [] }));
        fireEvent.click(within(rowFor('specs')).getByText('specs'));
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', 'specs', undefined));
        await act(async () => { rejectUpload(new Error('disk full')); });
        expect(screen.getByRole('alert').textContent).toBe('Could not upload report.txt: disk full');
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', 'specs', undefined));
    });

    it('keeps an action error when a missing folder returns to the top', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(within(rowFor('specs')).getByText('specs'));
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', 'specs', undefined));
        service.createProjectFolder.mockRejectedValueOnce(new Error('folder missing'));
        service.listProjectFiles.mockImplementation(async (_group: string, folder: string) => {
            if (folder === 'specs') throw new Error('folder missing');
            return listing();
        });
        add('new-folder');
        const input = screen.getByTestId('projects-files-folder-name');
        fireEvent.change(input, { target: { value: 'reports' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(service.listProjectFiles).toHaveBeenLastCalledWith('group-a', '', undefined));
        expect(screen.getByRole('alert').textContent).toBe('folder missing');
    });

    it.each([false, true])('names the failed file and stops uploading (folder: %s)', async folderUpload => {
        const files = ['first.txt', 'second.txt', 'third.txt'].map(name => new File(['x'], name));
        if (folderUpload) {
            for (const file of files) Object.defineProperty(file, 'webkitRelativePath', { value: `docs/${file.name}` });
        }
        service.uploadProjectFile.mockReset().mockResolvedValueOnce({ path: 'first.txt' }).mockRejectedValueOnce(new Error('disk full'));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.change(screen.getByTestId(folderUpload ? 'projects-files-folder-input' : 'projects-files-input'), { target: { files } });
        expect((await screen.findByRole('alert')).textContent).toBe(`Could not upload ${folderUpload ? 'docs/' : ''}second.txt: disk full`);
        expect(service.uploadProjectFile).toHaveBeenCalledTimes(2);
    });

    it('uploads picked files, and pins files dropped on the pin zone', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        const file = new File(['hi'], 'brief.txt', { type: 'text/plain' });
        fireEvent.change(screen.getByTestId('projects-files-input'), { target: { files: [file] } });
        await waitFor(() => expect(service.uploadProjectFile).toHaveBeenCalledWith('group-a', '', file, undefined));
        expect(service.pinProjectFile).not.toHaveBeenCalled();

        const dropped = new File(['x'], 'ref.md');
        fireEvent.drop(screen.getByTestId('projects-pin-drop'), { dataTransfer: { files: [dropped], types: ['Files'], getData: () => '' } });
        await waitFor(() => expect(service.pinProjectFile).toHaveBeenCalledWith('group-a', 'ref.md', true, undefined));
    });

    it('does not report an upload failure when pinning an uploaded file fails', async () => {
        service.pinProjectFile.mockRejectedValueOnce(undefined);
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        const file = new File(['x'], 'ref.md');
        fireEvent.drop(screen.getByTestId('projects-pin-drop'), { dataTransfer: { files: [file], types: ['Files'], getData: () => '' } });
        expect((await screen.findByRole('alert')).textContent).toBe('Could not pin the file.');
    });

    it('pins a project file row dragged onto the pin zone', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.drop(screen.getByTestId('projects-pin-drop'), {
            dataTransfer: { files: [], types: [PROJECT_FILE_DRAG_TYPE], getData: (t: string) => (t === PROJECT_FILE_DRAG_TYPE ? 'specs/api.md' : '') },
        });
        await waitFor(() => expect(service.pinProjectFile).toHaveBeenCalledWith('group-a', 'specs/api.md', true, undefined));
    });

    it('is read-only without edit rights and shows load errors', async () => {
        render(<ProjectFilesPanel project={project} canEdit={false} />);
        await screen.findAllByTestId('projects-file-row');
        expect(screen.queryByTestId('projects-files-add')).toBeNull();
        expect(screen.queryByTestId('projects-pin-drop')).toBeNull();
        expect(screen.queryByTestId('projects-unpin')).toBeNull();
        fireEvent.click(within(rowFor('design.md')).getByTestId('projects-file-menu'));
        expect(screen.queryByTestId('projects-file-menu-delete')).toBeNull();
        expect(screen.getByTestId('projects-file-menu-download')).toBeTruthy();
    });

    it('shows an error when the listing fails', async () => {
        service.listProjectFiles.mockReset().mockRejectedValue(undefined);
        render(<ProjectFilesPanel project={project} canEdit />);
        expect((await screen.findByRole('alert')).textContent).toBe('Could not load project files.');
        service.listProjectFiles.mockResolvedValue(listing());
        fireEvent.focus(window);
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        expect(await screen.findAllByTestId('projects-file-row')).toHaveLength(2);
    });

    it('shows loading alongside a non-listing error', async () => {
        service.listProjectFiles.mockReturnValue(new Promise(() => {}));
        service.listFileProviders.mockRejectedValue(undefined);
        render(<ProjectFilesPanel project={project} canEdit />);
        expect((await screen.findByRole('alert')).textContent).toBe('Could not load the files.');
        expect(screen.getByText('Loading…')).toBeTruthy();
    });

    it.each([
        ['providers', 'Could not load the files.'],
        ['copies', 'Could not update the copies.'],
    ])('keeps a %s error after a successful listing refresh', async (source, message) => {
        if (source === 'providers') service.listFileProviders.mockRejectedValue(undefined);
        else service.refreshProjectFileCopies.mockRejectedValue(undefined);
        render(<ProjectFilesPanel project={project} canEdit />);
        expect((await screen.findByRole('alert')).textContent).toBe(message);
        await screen.findAllByTestId('projects-file-row');
        const calls = service.listProjectFiles.mock.calls.length;
        fireEvent.focus(window);
        await waitFor(() => expect(service.listProjectFiles.mock.calls.length).toBeGreaterThan(calls));
        expect(screen.getByRole('alert').textContent).toBe(message);
    });

    it('uploads a folder with the folders in it, from the menu beside "Upload from device"', async () => {
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        const input = screen.getByTestId('projects-files-folder-input') as HTMLInputElement;
        const click = vi.spyOn(input, 'click').mockImplementation(() => {});
        add('upload');
        fireEvent.click(screen.getByTestId('projects-files-add-upload-folder'));
        expect(click).toHaveBeenCalled();
        const file = Object.assign(new File(['x'], 'a.md'), {});
        Object.defineProperty(file, 'webkitRelativePath', { value: 'docs/in/a.md' });
        fireEvent.change(input, { target: { files: [file] } });
        await waitFor(() => expect(service.uploadProjectFile).toHaveBeenCalledWith('group-a', 'docs/in', file, undefined));
    });

    it('links a local folder where the tab can', async () => {
        const link = vi.fn();
        const { rerender } = render(<ProjectFilesPanel project={project} canEdit onLinkFolder={link} />);
        await screen.findAllByTestId('projects-file-row');
        add('link-folder');
        expect(link).toHaveBeenCalled();
        rerender(<ProjectFilesPanel project={project} canEdit />);
        fireEvent.click(screen.getByTestId('projects-files-add'));
        expect(screen.queryByTestId('projects-files-add-link-folder')).toBeNull();
    });

    it('offers no storage file where the server has none', async () => {
        service.listFileProviders.mockResolvedValue([]);
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        fireEvent.click(screen.getByTestId('projects-files-add'));
        expect(screen.getByTestId('projects-files-add-menu').textContent).not.toContain('OneDrive');
    });

    describe('with a connected OneDrive', () => {
        beforeEach(() => {
            shares.listStorageAccounts.mockReset().mockResolvedValue({ accounts: [{ id: 'me', login: 'pat@example.com', providerId: 'onedrive' }, { id: 's3.x', login: 'x', providerId: 's3' }] });
            shares.listStorageFiles.mockReset().mockImplementation(async (asked: { folderId?: string; query?: string }) => ({
                truncated: false,
                files: asked.folderId || asked.query
                    ? [{ id: 'f1', name: 'Brief.docx', isDir: false, size: 9n }, { id: 'f2', name: 'Plan.md', isDir: false, size: 3n }]
                    : [{ id: 'd1', name: 'Launch', isDir: true, size: 0n }],
            }));
        });
        const open = async () => {
            render(<ProjectFilesPanel project={project} canEdit />);
            await screen.findAllByTestId('projects-file-row');
            await waitFor(() => expect(service.listFileProviders).toHaveBeenCalled());
            add('storage-onedrive');
        };

        it('adds the files picked in a folder to the open project folder', async () => {
            await open();
            fireEvent.click(await screen.findByTestId('projects-storage-folder'));
            const boxes = (await screen.findAllByTestId('projects-storage-file')).map(row => within(row).getByRole('checkbox'));
            expect(shares.listStorageFiles).toHaveBeenLastCalledWith({ accountId: 'me', folderId: 'd1' });
            expect(screen.getByTestId('projects-storage-crumbs').textContent).toContain('Launch');
            const submit = screen.getByTestId('projects-storage-picker-submit') as HTMLButtonElement;
            expect(submit.disabled).toBe(true);
            boxes.forEach(box => fireEvent.click(box));
            expect(submit.textContent).toBe('Add 2 files');
            fireEvent.click(submit);
            await waitFor(() => expect(screen.queryByTestId('projects-storage-files')).toBeNull());
            expect(service.addProjectFileCopy.mock.calls).toEqual(['f1', 'f2'].map(storageFileId => ['group-a', '', { accountId: 'me', storageFileId }, undefined]));
        });

        it('keeps what could not be added picked, and says why', async () => {
            service.addProjectFileCopy.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('taken'));
            await open();
            fireEvent.change(screen.getByTestId('projects-storage-search'), { target: { value: 'an' } });
            const rows = await screen.findAllByTestId('projects-storage-file');
            expect(shares.listStorageFiles).toHaveBeenLastCalledWith({ accountId: 'me', query: 'an' });
            rows.forEach(row => fireEvent.click(within(row).getByRole('checkbox')));
            fireEvent.click(screen.getByTestId('projects-storage-picker-submit'));
            expect((await screen.findByRole('alert')).textContent).toBe('taken');
            expect(screen.getAllByRole('checkbox').map(box => (box as HTMLInputElement).checked)).toEqual([false, true]);
        });

        it('leads to the settings when no account is connected', async () => {
            shares.listStorageAccounts.mockResolvedValue({ accounts: [] });
            await open();
            expect((await screen.findByTestId('projects-storage-connect')).getAttribute('href')).toBe('#admin/settings/providers');
            expect(shares.listStorageFiles).not.toHaveBeenCalled();
        });
    });

    it('adds artifacts of the project, but none that another server has', async () => {
        const entry = (path: string, name: string, baseUrl?: string) => ({ artifact: { path, name, document: { format: 'markdown' } }, source: { workspaceId: 'group-a', selectionId: 'group-a', name: 'A', baseUrl } });
        loadAllArtifacts.mockResolvedValue({ items: [entry('doc-1', 'Plan'), entry('doc-2', 'Elsewhere', 'https://box.test')] });
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        add('artifact');
        const option = await screen.findByTestId('projects-artifact-option');
        expect(option.textContent).toContain('Plan');
        fireEvent.click(within(option).getByRole('checkbox'));
        fireEvent.click(screen.getByTestId('projects-artifact-picker-submit'));
        await waitFor(() => expect(service.addProjectFileCopy).toHaveBeenCalledWith('group-a', '', { documentId: 'doc-1' }, undefined));
    });

    it('brings copies up to date when it opens, and shows where they come from', async () => {
        const source = { providerId: 'onedrive', webUrl: 'https://files.test/brief', checkedAt: now, documentId: '', error: 'OneDrive no longer has the file' };
        service.listProjectFiles.mockResolvedValue(listing({ entries: [{ path: 'Brief.docx', name: 'Brief.docx', isDir: false, size: 2048n, updatedAt: now, source }] }));
        render(<ProjectFilesPanel project={project} canEdit />);
        await screen.findAllByTestId('projects-file-row');
        expect(service.refreshProjectFileCopies).toHaveBeenCalledWith('group-a', '', undefined);
        await waitFor(() => expect(rowFor('Brief.docx').textContent).toContain('OneDrive · checked just now'));
        expect(screen.getByTestId('projects-file-source-error').textContent).toBe(source.error);
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        openMenu('Brief.docx', 'open-source');
        expect(browser).toHaveBeenCalledWith(source.webUrl, '_blank', 'noopener');
        openMenu('Brief.docx', 'refresh');
        await waitFor(() => expect(service.refreshProjectFileCopies).toHaveBeenCalledWith('group-a', 'Brief.docx', undefined));
        openMenu('Brief.docx', 'delete');
        expect(screen.getByTestId('projects-files-confirm-delete').textContent).toContain('The original stays.');
    });
});
