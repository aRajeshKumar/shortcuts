/**
 * Tests for the sidebar's pinned chats and the pin time each Threads row carries.
 */

import { describe, it, expect } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { SandboxChatSchema } from '@plusplusoneplusplus/coc-api';
import { sandboxThread as thread, ts } from '../../../helpers/sandbox-rpc';
import { buildPinnedThreads, type PinnedChatRow } from '../../../../src/react/features/projects-shell/usePinnedThreads';
import { panelThreads, withPinOverrides } from '../../../../src/react/features/projects-shell/ProjectView';
import { buildChats, buildProjectSections } from '../../../../src/react/features/projects-shell/projectsModel';
import type { ThreadItem } from '../../../../src/react/features/projects-shell/ThreadList';

const sections = buildProjectSections(
    [{ id: 'group-p', name: 'Payments', virtual: true }],
    [{ id: 'group-r', name: 'Remote', virtual: true, baseUrl: 'http://devbox', remote: { serverId: 'd', serverLabel: 'devbox' } }],
);
const projects = sections.flatMap(s => s.projects);
const local = projects.find(p => p.workspaceId === 'group-p')!;
const chat = (id: string, fields: Partial<PinnedChatRow['summary']>, projectId = ''): PinnedChatRow => ({
    projectId, summary: { id, title: id, status: 'completed', startTime: '2026-12-01T00:00:00Z', ...fields },
});

describe('buildPinnedThreads', () => {
    it('shows only pinned, unarchived chats outside projects, newest first', () => {
        const list = buildPinnedThreads([
            chat('global', { workspaceId: 'global-workspace-00', pinnedAt: '2026-12-12T10:00:00Z' }),
            chat('repo', { workspaceId: 'repo-a', pinnedAt: '2026-12-12T11:00:00Z' }),
            chat('project', { workspaceId: 'group-p', pinnedAt: '2026-12-12T12:00:00Z' }, 'group-p'),
            chat('project-repo', { workspaceId: 'repo-a', pinnedAt: '2026-12-12T12:00:00Z' }, 'group-gone'),
            chat('unpinned', {}),
            chat('archived', { pinnedAt: '2026-12-12T08:00:00Z', archived: true }),
        ]);
        expect(list.map(t => [t.threadId, t.href])).toEqual([
            ['repo', '#repos/repo-a/chats/repo'],
            ['global', '#repos/global-workspace-00/chats/global'],
        ]);
    });
});

describe('Threads rows and pins', () => {
    const chats = buildChats([
        { id: 'c1', title: 'Add retry', status: 'completed', startTime: '2026-12-10T10:00:00Z', pinnedAt: '2026-12-11T10:00:00Z' },
        { id: 't1', title: 'Write tests', status: 'completed', parentProcessId: 'c1', startTime: '2026-12-10T10:05:00Z' },
    ]);

    it('carries each row’s pin time: local chats from their summary, sandbox rows from the listing', () => {
        const link = thread({
            id: 'l1', projectId: 'group-p', title: 'Sandbox job', pinnedAt: ts('2026-12-12T09:00:00Z'),
            sandboxChats: [create(SandboxChatSchema, { chatId: 'x1', title: 'Child', status: 'completed', pinnedAt: ts('2026-12-12T10:00:00Z') })],
        });
        const items = panelThreads(chats, { kind: 'project', project: local }, null, { sandbox: [link] });
        expect(items.map(i => [i.id, i.pinnedAt ?? null])).toEqual([
            ['c1', '2026-12-11T10:00:00Z'],
            ['t1', null],
            ['sandbox:l1', '2026-12-12T09:00:00.000Z'],
            ['sandbox:l1:x1', '2026-12-12T10:00:00.000Z'],
        ]);
    });

    it('shows pins and unpins made here before the listing catches up', () => {
        const items: ThreadItem[] = [
            { id: 'a', title: 'A', subtitle: '', state: 'done' },
            { id: 'b', title: 'B', subtitle: '', state: 'done', pinnedAt: '2026-12-01T00:00:00Z' },
            { id: 'c', title: 'C', subtitle: '', state: 'done', pinnedAt: '2026-12-02T00:00:00Z' },
        ];
        const next = withPinOverrides(items, { a: '2026-12-12T00:00:00Z', b: null, c: '2026-12-12T00:00:00Z' });
        expect(next.map(i => [i.id, i.pinnedAt ?? null])).toEqual([
            ['a', '2026-12-12T00:00:00Z'],
            ['b', null],
            // Already pinned: keeps its first pin time.
            ['c', '2026-12-02T00:00:00Z'],
        ]);
        expect('pinnedAt' in next[1]).toBe(false);
    });
});
