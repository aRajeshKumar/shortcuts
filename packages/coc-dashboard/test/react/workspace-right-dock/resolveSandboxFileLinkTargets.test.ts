import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewKind } from '@plusplusoneplusplus/coc-api';
import { resolveSandboxFileLinkTargets, sandboxFileLinkRelativePath } from '../../../src/react/features/repo-detail/unified-right-panel/resolveChatFileLink';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), client: vi.fn() }));
vi.mock('../../../src/react/shared/file-viewer/fetchFilePreview', () => ({ fetchFilePreview: mocks.fetch }));
vi.mock('../../../src/react/shared/file-viewer/workspacePreview', () => ({
    WORKSPACE_PREVIEW_PREFIX: '__workspace_preview__:',
    workspacePreviewClient: mocks.client,
}));

const args = {
    fileRef: { fullPath: 'src/local_files.rs', wsId: 'sandbox-old', line: 223 },
    workspaces: [
        { id: 'shortcuts', name: 'shortcuts', rootPath: '/work/shortcuts' },
        { id: 'shortcuts', name: 'shortcuts', rootPath: '/arm/shortcuts', remote: { serverId: 'arm', cloneKey: 'remote:arm:shortcuts' } },
        { id: 'shortcuts', name: 'shortcuts', rootPath: '/other/shortcuts', remote: { serverId: 'other', cloneKey: 'remote:other:shortcuts' } },
        { id: 'other-repo', name: 'other-repo', rootPath: '/work/other' },
    ],
    sourceSelectionId: 'remote:arm:sandbox-old',
    scopeWorkspaceId: 'group-project',
    chatId: 'chat',
};
const origin = { status: 'closed' as const, serverId: 'arm', sandboxId: 'sb1', repos: [{ id: 'shortcuts', name: 'shortcuts' }] };

describe('closed sandbox file targets', () => {
    beforeEach(() => {
        mocks.fetch.mockReset().mockResolvedValue({ kind: PreviewKind.FILE });
        mocks.client.mockReset().mockReturnValue({});
    });

    it('offers verified local and same-server checkouts with the original line', async () => {
        const targets = await resolveSandboxFileLinkTargets(args, origin, new AbortController().signal);
        expect(targets).toHaveLength(2);
        expect(targets.map(target => target.input)).toEqual(expect.arrayContaining([
            expect.objectContaining({ ownerWorkspaceId: 'shortcuts', ownerRoutingRef: null, line: 223, endLine: 223 }),
            expect.objectContaining({ ownerWorkspaceId: 'shortcuts', ownerRoutingRef: 'remote:arm:shortcuts', line: 223, endLine: 223 }),
        ]));
        expect(mocks.fetch).toHaveBeenCalledTimes(2);
        expect(mocks.fetch.mock.calls.map(([client]) => client)).toEqual([{}, {}]);
    });

    it('maps a sandbox absolute file path to its checked-out repo-relative path', async () => {
        const fileRef = {
            ...args.fileRef,
            fullPath: 'C:\\Users\\person\\.coc\\sandboxes\\sb1\\shortcuts\\packages\\coc\\local_files.rs',
        };
        const relative = sandboxFileLinkRelativePath(fileRef, origin);
        expect(relative).toBe('packages/coc/local_files.rs');
        const targets = await resolveSandboxFileLinkTargets({
            ...args, fileRef: { ...fileRef, fullPath: relative! },
        }, origin, new AbortController().signal);
        expect(targets).toHaveLength(2);
        expect(targets[0].input).toMatchObject({ line: 223, endLine: 223 });
        expect(mocks.fetch.mock.calls.map(([, , path]) => path)).toEqual([
            '/work/shortcuts/packages/coc/local_files.rs',
            '/arm/shortcuts/packages/coc/local_files.rs',
        ]);
    });

    it('does not probe remote checkouts while the sandbox server is offline', async () => {
        await resolveSandboxFileLinkTargets(args, { ...origin, status: 'offline' }, new AbortController().signal);
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
        expect(mocks.client).toHaveBeenCalledWith('shortcuts', null);
    });

    it('offers no target for missing files or paths outside a project repo', async () => {
        mocks.fetch.mockRejectedValue(new Error('File not found'));
        expect(await resolveSandboxFileLinkTargets(args, origin, new AbortController().signal)).toEqual([]);
        mocks.fetch.mockReset();
        expect(await resolveSandboxFileLinkTargets({
            ...args, fileRef: { fullPath: '../outside.rs', wsId: 'sandbox-old' },
        }, origin, new AbortController().signal)).toEqual([]);
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
});
