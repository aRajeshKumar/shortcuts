/**
 * A project's chat list as the server answers it (`ListChats` with `project_feed`), built from rows
 * that the test holds: newest first, active chats always on the first page, and with a search all
 * chats in one order on every page. The server's own rules are tested in
 * coc-native (`project_activity`) and by `rust-front-project-feed`.
 */
import type { RepoGroupChatFeedQuery, RepoGroupChatFeedResponse, RepoGroupChatStatus } from '@plusplusoneplusplus/coc-shared/coc';

export interface FeedChat {
    id: string;
    owner: string;
    status: RepoGroupChatStatus;
    /** Milliseconds of the last activity. */
    at: number;
    seenAt?: number;
    /** More fields of its row. */
    row?: Record<string, unknown>;
}

const isActive = (chat: FeedChat) => chat.status === 'running' || chat.status === 'queued';

function toRow(chat: FeedChat): Record<string, unknown> & { ownerWorkspaceId: string } {
    const shared = { ownerWorkspaceId: chat.owner, status: chat.status, type: 'chat', lastActivityAt: chat.at, ...chat.row };
    return isActive(chat)
        ? { ...shared, id: `${chat.id}-task`, processId: chat.id, queueTaskId: `${chat.id}-task`, repoId: chat.owner, priority: 'normal', createdAt: chat.at, payload: { prompt: chat.id }, displayName: chat.id }
        : { ...shared, id: chat.id, title: chat.id, promptPreview: chat.id, startTime: chat.at };
}

export function serverFeed(groupId: string, owners: string[], chats: FeedChat[], query: RepoGroupChatFeedQuery = {}): RepoGroupChatFeedResponse {
    const limit = query.limit ?? 50;
    const from = query.cursor ? Number(query.cursor.split(':')[0]) : 0;
    const listed = chats
        .filter(chat => !query.statuses || query.statuses.includes(chat.status))
        .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    const search = !!query.q?.trim();
    const paged = search ? listed : listed.filter(chat => !isActive(chat));
    const page = paged.slice(from, from + limit);
    const shown = search || from > 0 ? page : [...listed.filter(isActive), ...page];
    const rows = (wanted: (chat: FeedChat) => boolean) => shown.filter(wanted).map(toRow);
    const hasMore = from + limit < paged.length;
    const history = rows(chat => !isActive(chat));
    return {
        groupId,
        membershipKey: owners.join(),
        sources: [groupId, ...owners].map((workspaceId, i) => ({ workspaceId, role: i ? 'member' : 'group', name: workspaceId, available: true })),
        running: rows(chat => chat.status === 'running'),
        queued: rows(chat => chat.status === 'queued'),
        history,
        hasMore,
        // Names the last chat of the page too, as a real cursor does.
        ...(hasMore ? { nextCursor: `${from + limit}:${page.at(-1)?.id}` } : {}),
        counts: {
            total: listed.length,
            running: listed.filter(chat => chat.status === 'running').length,
            queued: listed.filter(chat => chat.status === 'queued').length,
            history: listed.filter(chat => !isActive(chat)).length,
            unread: listed.filter(chat => ['completed', 'failed'].includes(chat.status) && (chat.seenAt ?? 0) < chat.at).length,
            byOwner: Object.fromEntries(owners.map(owner => [owner, listed.filter(chat => chat.owner === owner).length])),
            partial: false,
        },
    };
}
