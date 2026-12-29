import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSkillInstallController } from '../../../src/react/features/skills/useSkillInstallController';

// The install calls, answered by the fake on the client each was made through.
vi.mock('../../../src/react/features/skills/skillExtensions', () => ({
    listBundledSkills: (c: any, repoId: string) => c.skills.listBundledSkills(repoId),
    scanSkills: (c: any, repoId: string, url: string) => c.skills.scanSkills(repoId, url),
    installSkills: (c: any, repoId: string, req: unknown) => c.skills.installSkills(repoId, req),
}));

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise; });
    return { promise, resolve };
}

function createClient() {
    return {
        skills: {
            listBundledSkills: vi.fn().mockResolvedValue([]),
            scanSkills: vi.fn(),
            installSkills: vi.fn().mockResolvedValue({ installed: 1, skipped: 0, failed: 0, details: [{ name: 'one', success: true, action: 'installed' }] }),
        },
        preferences: {},
    };
}

describe('useSkillInstallController', () => {
    it('ignores a bundled-skills response from a previous workspace', async () => {
        const client = createClient();
        const oldBundled = deferred<any[]>();
        client.skills.listBundledSkills.mockImplementation((workspaceId: string) => (
            workspaceId === 'old' ? oldBundled.promise : Promise.resolve([{ name: 'new-bundle', path: '/new' }])
        ));
        const resolveClient = () => client as any;
        const { result, rerender } = renderHook(
            ({ workspaceId }) => useSkillInstallController({ workspaceId, resolveClient, onInstalled: vi.fn() }),
            { initialProps: { workspaceId: 'old' } },
        );

        rerender({ workspaceId: 'new' });
        await waitFor(() => expect(result.current.bundledSkills.map(skill => skill.name)).toEqual(['new-bundle']));
        await act(async () => {
            oldBundled.resolve([{ name: 'old-bundle', path: '/old' }]);
            await oldBundled.promise;
        });

        expect(result.current.bundledSkills.map(skill => skill.name)).toEqual(['new-bundle']);
    });

    it('drops a scan response after the install source changes', async () => {
        const client = createClient();
        const scan = deferred<any>();
        client.skills.scanSkills.mockReturnValue(scan.promise);
        const { result } = renderHook(() => useSkillInstallController({
            workspaceId: 'ws',
            resolveClient: () => client as any,
            onInstalled: vi.fn(),
        }));
        act(() => {
            result.current.selectSource('github');
            result.current.setGithubUrl('https://github.com/org/skills');
        });
        act(() => { void result.current.scan(); });
        await waitFor(() => expect(result.current.scanning).toBe(true));

        act(() => result.current.selectSource('bundled'));
        await act(async () => {
            scan.resolve({ success: true, skills: [{ name: 'late', path: '/late' }] });
            await scan.promise;
        });

        expect(result.current.scanResult).toBeNull();
        expect(result.current.selectedGithub.size).toBe(0);
        expect(result.current.scanning).toBe(false);
    });

    it('builds a typed GitHub install payload from the selected scan results', async () => {
        const client = createClient();
        const onInstalled = vi.fn();
        const notify = vi.fn();
        client.skills.scanSkills.mockResolvedValue({
            success: true,
            skills: [
                { name: 'one', path: '/one' },
                { name: 'two', path: '/two', alreadyExists: true },
            ],
        });
        const { result } = renderHook(() => useSkillInstallController({
            workspaceId: 'ws',
            resolveClient: () => client as any,
            onInstalled,
            notify,
        }));
        act(() => {
            result.current.selectSource('github');
            result.current.setGithubUrl('https://github.com/org/skills');
        });
        await act(async () => { await result.current.scan(); });
        act(() => result.current.toggleGithub('two', false));

        await act(async () => { await result.current.install(); });

        expect(client.skills.installSkills).toHaveBeenCalledWith('ws', {
            url: 'https://github.com/org/skills',
            skillsToInstall: [{ name: 'one', path: '/one' }],
            replace: false,
        });
        expect(notify).toHaveBeenCalledWith('1 skill(s) installed successfully', 'success');
        expect(onInstalled).toHaveBeenCalledTimes(1);
    });

    it('asks before replacing and keeps failed or declined skills selected', async () => {
        const client = createClient();
        const onInstalled = vi.fn();
        const onChanged = vi.fn();
        client.skills.listBundledSkills.mockResolvedValue([
            { name: 'old', path: '/old', alreadyExists: true },
            { name: 'new', path: '/new' },
        ]);
        client.skills.installSkills.mockResolvedValue({
            details: [{ name: 'new', success: false, action: 'skipped', reason: 'changed on disk' }],
        });
        const { result } = renderHook(() => useSkillInstallController({
            workspaceId: 'ws', resolveClient: () => client as any, onInstalled, onChanged,
        }));
        await waitFor(() => expect(result.current.selectedBundled.has('new')).toBe(true));
        act(() => result.current.toggleBundled('old', true));
        act(() => { void result.current.install(); });
        expect(result.current.pendingSkills?.map(skill => skill.name)).toEqual(['old', 'new']);
        expect(client.skills.installSkills).not.toHaveBeenCalled();
        act(() => result.current.answerReplace(false));
        await waitFor(() => expect(result.current.installError).toContain('new: changed on disk'));
        expect(client.skills.installSkills).toHaveBeenCalledWith('ws', { source: 'bundled', skills: ['new'], replace: false });
        expect(result.current.selectedBundled.size).toBe(2);
        expect(onInstalled).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
    });

    it('replaces only the confirmed repo skills and reports partial failures', async () => {
        const client = createClient();
        const onInstalled = vi.fn();
        const onChanged = vi.fn();
        client.skills.scanSkills.mockResolvedValue({ success: true, skills: [
            { name: 'old', path: '/old', alreadyExists: true },
            { name: 'new', path: '/new' },
        ] });
        client.skills.installSkills
            .mockResolvedValueOnce({ details: [{ name: 'new', success: true, action: 'installed' }] })
            .mockResolvedValueOnce({ details: [{ name: 'old', success: false, action: 'failed', reason: 'read-only' }] });
        const { result } = renderHook(() => useSkillInstallController({
            workspaceId: 'ws', resolveClient: () => client as any, onInstalled, onChanged,
        }));
        act(() => { result.current.selectSource('github'); result.current.setGithubUrl('source'); });
        await act(async () => { await result.current.scan(); });
        act(() => { void result.current.install(); });
        act(() => result.current.answerReplace(true));
        await waitFor(() => expect(result.current.installError).toContain('old: read-only'));
        expect(client.skills.installSkills).toHaveBeenNthCalledWith(1, 'ws', {
            url: 'source', skillsToInstall: [{ name: 'new', path: '/new' }], replace: false,
        });
        expect(client.skills.installSkills).toHaveBeenNthCalledWith(2, 'ws', {
            url: 'source', skillsToInstall: [{ name: 'old', path: '/old', alreadyExists: true }], replace: true,
        });
        expect([...result.current.selectedGithub]).toEqual(['old']);
        expect(result.current.githubUrl).toBe('source');
        expect(onInstalled).not.toHaveBeenCalled();
        expect(onChanged).toHaveBeenCalledOnce();
    });
});
