/**
 * ProjectActivityFeed — reports a project's status from its chat feed and context list: chats running, queued or
 * waiting on the user, latest activity, and every repo or folder shown in the Context tab.
 */

import { useEffect, useMemo, useState } from 'react';
import { useRepoGroupChatFeed } from '../../repos/useRepoGroupChatFeed';
import { parseRemoteCloneKey } from '../../repos/cloneIdentity';
import { getCocClientFor } from '../../api/cocClient';
import { changeConcerns, subscribeServerChanges, subscribeServerConnected } from '../../api/serverChanges';
import type { ShellProject } from './projectsModel';
import { listProjectContext } from './projectContextService';
import { feedProjectStatus, type ProjectStatus } from './projectStatus';

export function ProjectActivityFeed({ project, onChange }: { project: ShellProject; onChange: (selectionId: string, status: ProjectStatus | undefined) => void }) {
    const feed = useRepoGroupChatFeed({
        groupId: project.workspaceId,
        serverKey: parseRemoteCloneKey(project.selectionId)?.serverId ?? 'local',
        baseUrl: project.baseUrl,
        ownerAvailable: !project.offline,
        enabled: project.kind === 'group' && !project.offline,
        pageSize: 1,
    });
    const [repoCount, setRepoCount] = useState<number>();
    useEffect(() => {
        if (project.kind !== 'group' || project.offline) return;
        let live = true;
        const read = () => {
            void listProjectContext(project.workspaceId, project.baseUrl)
                .then(items => { if (live) setRepoCount(items.length); })
                .catch(error => console.warn('Could not refresh project context count', error));
        };
        read();
        const client = getCocClientFor(project.baseUrl);
        const stops = [
            subscribeServerChanges(client, 'repos', workspaceIds => {
                if (changeConcerns(workspaceIds, project.workspaceId)) read();
            }),
            subscribeServerConnected(client, reconnect => { if (reconnect) read(); }),
        ];
        return () => {
            live = false;
            for (const stop of stops) stop();
        };
    }, [project.kind, project.offline, project.workspaceId, project.baseUrl]);
    const status = useMemo(() => {
        const activity = feed.model ? feedProjectStatus(feed.model) : null;
        if (!activity && repoCount === undefined) return null;
        return {
            ...(activity ?? { working: 0, needsYou: 0, queued: 0 }),
            ...(repoCount !== undefined ? { repoCount } : {}),
        };
    }, [feed.model, repoCount]);
    const key = status ? JSON.stringify(status) : null;
    // Only a read updates the report (keyed by content, so an unchanged refresh is a no-op): an offline project keeps its last one.
    useEffect(() => { if (status && !project.offline) {onChange(project.selectionId, status);} }, [project.selectionId, project.offline, key, onChange]);
    useEffect(() => () => onChange(project.selectionId, undefined), [project.selectionId, onChange]);
    return null;
}
