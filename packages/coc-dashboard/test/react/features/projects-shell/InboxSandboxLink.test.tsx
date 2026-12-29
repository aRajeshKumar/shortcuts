/**
 * Inbox rows for chats in any connected computer's sandboxes open as sandbox threads
 * of the project whose links name the sandbox (no sandbox hosting needed).
 * Unlinked sandbox chats navigate to their own address for lookup by the shell.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const mockResolve = vi.fn();
vi.mock('../../../../src/react/api/chatUpdates', () => ({
    chatTargetForClient: vi.fn(),
    setChatResolved: (...args: unknown[]) => mockResolve(...args),
}));
vi.mock('../../../../src/react/api/cocClient', () => ({
    getCocClientFor: () => ({}),
    getSpaCocClient: () => ({}),
}));
const mockListSandboxThreads = vi.fn();
vi.mock('../../../../src/react/repos/repoGroupService', () => ({
    listSandboxThreads: (...args: unknown[]) => mockListSandboxThreads(...args),
}));

import { InboxView, resolveSandboxInboxHref } from '../../../../src/react/features/projects-shell/InboxView';
import type { ShellProject } from '../../../../src/react/features/projects-shell/projectsModel';

const coc = { workspaceId: 'group-coc', selectionId: 'group-coc', name: 'CoC', kind: 'group' } as unknown as ShellProject;
const other = { workspaceId: 'group-x', selectionId: 'group-x', name: 'X', kind: 'group' } as unknown as ShellProject;
const remote = { workspaceId: 'group-r', selectionId: 'remote:s:group-r', name: 'R', kind: 'group', baseUrl: 'http://r', serverLabel: 's' } as unknown as ShellProject;
const summary = (id: string, workspaceId: string) => ({ id, workspaceId, title: `Chat ${id}` }) as never;

beforeEach(() => {
    mockResolve.mockReset();
    mockResolve.mockResolvedValue({ resolution: { resolved: true } });
    mockListSandboxThreads.mockReset();
    window.location.hash = '';
});

describe('resolveSandboxInboxHref', () => {
    it('finds the local project whose link names the sandbox', async () => {
        mockListSandboxThreads.mockImplementation(async (id: string) => id === 'group-coc'
            ? [{ id: 'link1', sandboxId: 'sb1', workspaceId: 'sandbox-sb1', chatId: 'queue_1' }]
            : [{ id: 'linkX', sandboxId: 'sb9', workspaceId: 'sandbox-sb9', chatId: 'queue_9' }]);
        expect(await resolveSandboxInboxHref(summary('queue_1', 'sandbox-sb1'), [other, coc, remote])).toBe('#repos/group-coc/remote-chats/link1');
        expect(await resolveSandboxInboxHref(summary('queue_2', 'sandbox-sb1'), [other, coc])).toBe('#repos/group-coc/remote-chats/link1/queue_2');
        expect(mockListSandboxThreads).toHaveBeenCalledWith('group-r', 'http://r');
    });

    it('returns null only when no project links the sandbox', async () => {
        expect(await resolveSandboxInboxHref(summary('queue_1', 'ws-one'), [coc])).toBeNull();
        mockListSandboxThreads.mockResolvedValueOnce([]);
        expect(await resolveSandboxInboxHref(summary('queue_1', 'sandbox-gone'), [coc])).toBeNull();
        mockListSandboxThreads.mockRejectedValueOnce(new Error('boom'));
        await expect(resolveSandboxInboxHref(summary('queue_1', 'sandbox-gone'), [coc])).rejects.toThrow('boom');
    });

    it('keeps a found link even if another project fails', async () => {
        mockListSandboxThreads.mockImplementation(async (id: string) => {
            if (id === 'group-x') throw new Error('boom');
            return [{ id: 'link1', sandboxId: 'sb1', workspaceId: 'sandbox-sb1', chatId: 'queue_1' }];
        });
        expect(await resolveSandboxInboxHref(summary('queue_1', 'sandbox-sb1'), [other, coc])).toBe('#repos/group-coc/remote-chats/link1');
    });
});

describe('InboxView', () => {
    const items = [{ key: 'queue_1', title: 'Chat queue_1', summary: summary('queue_1', 'sandbox-gone'), state: 'failed' as const }];

    it('keeps the time in the thread link and reveals Resolve without hover or on keyboard focus', () => {
        render(<InboxView items={[{ ...items[0], activityAt: new Date().toISOString() }]} projects={[coc]} />);
        const time = screen.getByTestId('projects-inbox-time');
        const button = screen.getByTestId('projects-inbox-resolve');
        expect(time.closest('a')).toBe(screen.getByTestId('projects-inbox-item'));
        expect(button).toHaveClass('[@media(hover:none)]:static', '[@media(pointer:coarse)]:static', '[@media(hover:none)]:min-h-9', '[@media(pointer:coarse)]:min-h-9');
        expect(button).toHaveClass('[@media(hover:hover)_and_(pointer:fine)]:pointer-events-none', '[@media(hover:hover)_and_(pointer:fine)]:opacity-0', 'group-hover:pointer-events-auto', 'focus:pointer-events-auto', 'focus:opacity-100');
        expect(mockResolve).not.toHaveBeenCalled();
    });

    it('links sandbox chats to the shell lookup', () => {
        render(<InboxView items={items} projects={[coc]} />);
        expect(screen.getByTestId('projects-inbox-item')).toHaveAttribute('href', '#repos/sandbox-gone/chats/queue_1');
    });

    it('refreshes after Resolve', async () => {
        const retry = vi.fn();
        render(<InboxView items={items} projects={[coc]} read={{ status: 'ready', retry }} />);
        await act(async () => { fireEvent.click(screen.getByTestId('projects-inbox-resolve')); });
        expect(mockResolve).toHaveBeenCalledWith('queue_1', true, undefined);
        expect(retry).toHaveBeenCalled();
    });
});
