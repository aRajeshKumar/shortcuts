/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildRepoGroupChatFeedModel } from '../../../src/react/repos/repoGroupChatFeed';
import { RepoGroupChatList } from '../../../src/react/repos/RepoGroupChatList';
import { serverFeed, type FeedChat } from './server-feed';

const api = vi.hoisted(() => ({ client: vi.fn(), pins: vi.fn(), groups: vi.fn() }));
vi.mock('../../../src/react/api/cocClient', async original => ({
    ...await original<typeof import('../../../src/react/api/cocClient')>(),
    getCocClientFor: api.client,
}));

describe('hierarchy of running chats in the feed', () => {
    let chats: FeedChat[];

    beforeEach(() => {
        vi.clearAllMocks();
        api.pins.mockResolvedValue({ pins: [] });
        api.groups.mockResolvedValue([]);
        api.client.mockReturnValue({
            processes: { listGroupPins: api.pins }, taskGroups: { list: api.groups },
        });
        chats = [];
    });

    afterEach(cleanup);

    function running(id: string, owner: string, row?: Record<string, unknown>) {
        chats.push({ id, owner, status: 'running', at: Date.parse('2026-01-01T00:00:00Z'), row });
    }

    const getFeed = () => serverFeed('group-ai', ['a', 'b'], chats);

    function renderFeed(feed: ReturnType<typeof getFeed>) {
        const model = buildRepoGroupChatFeedModel(feed, 'server-one');
        const onSelect = vi.fn();
        render(<RepoGroupChatList feed={{ model, status: 'ready', loadingMore: false, loadMore: vi.fn() }}
            serverLabel="Server" selectedKey={null} onSelect={onSelect}
            baseUrl="https://owner.example" groupSelectionId="remote:server-one:group-ai" />);
        return { model, onSelect };
    }

    it('renders running descendants as an owner-local tree and cross-owner delegation as a link', async () => {
        // The server names the parent's owner on every child.
        const under = (parentProcessId: string) => ({ parentProcessId, parentOwnerWorkspaceId: 'a', groupWorkspaceId: 'group-ai' });
        running('root', 'a');
        running('child', 'a', under('root'));
        running('grandchild', 'a', under('child'));
        running('delegated', 'b', under('root'));
        running('root', 'b');
        const { model, onSelect } = renderFeed(getFeed());
        await waitFor(() => expect(api.pins).toHaveBeenCalledTimes(3));
        const tree = screen.getByTestId('spawned-tree-row');
        expect(within(tree).getAllByTestId('spawned-tree-node').map(node => node.getAttribute('data-depth'))).toEqual(['0', '1', '2']);
        const children = within(tree).getAllByTestId('repo-group-chat-row');
        expect(children.map(row => row.getAttribute('data-owner'))).toEqual(['a', 'a', 'a']);
        fireEvent.click(children[1]);
        expect(onSelect).toHaveBeenCalledWith(model.running.find(row => row.canonicalId === 'child'));
        const delegated = screen.getAllByTestId('repo-group-chat-row')
            .find(row => row.getAttribute('data-chat-key') === 'server-one|b|delegated')!;
        expect(within(delegated).getByRole('link', { name: 'Delegated from' }).getAttribute('href'))
            .toBe('#repos/remote%3Aserver-one%3Agroup-ai/chats/member/a/root');
        expect(within(tree).queryByRole('link', { name: 'Delegated from' })).toBeNull();
        expect(screen.getAllByTestId('repo-group-chat-row')).toHaveLength(5);
        expect(model.running.every(row => row.queueTaskId === `${row.canonicalId}-task`)).toBe(true);
    });

    it.each([
        { field: 'ralph', context: { sessionId: 'same', phase: 'executing' }, prefix: 'ralph-session' },
        { field: 'taskGroup', context: { groupId: 'same', groupType: 'custom', role: 'item', workspaceId: 'a' }, prefix: 'task-group-run' },
    ])('renders persisted $field without nesting across owners', async ({ field, context, prefix }) => {
        for (const owner of ['a', 'b']) {
            running(`${owner}-child`, owner, { [field]: { ...context, workspaceId: owner } });
        }
        const { model } = renderFeed(getFeed());
        await waitFor(() => expect(api.pins).toHaveBeenCalledTimes(3));
        const parents = screen.getAllByTestId(`${prefix}-row`);
        expect(parents).toHaveLength(2);
        for (const parent of parents) fireEvent.click(within(parent).getByTestId(`${prefix}-chevron`));
        expect(parents.map(parent => within(parent).getAllByTestId('repo-group-chat-row').map(row => row.getAttribute('data-owner'))))
            .toEqual([['a'], ['b']]);
        expect(model.running.map(row => row.queueTaskId)).toEqual(['a-child-task', 'b-child-task']);
    });
});
