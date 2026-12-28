import { useEffect, useState } from 'react';
import { getRepoGroup } from '../../repos/repoGroupService';
import { tr } from '../../../i18n';
import type { ProjectListState } from './ProjectListStatus';
import { projectHash, type ProjectSection, type ShellProject } from './projectsModel';

interface Owner { key: string; project: ShellProject | null; error: string | null }

/**
 * What an empty repo says under the sidebar's Repos. A repo's chats are kept in its project when it is in exactly one
 * project and that project doesn't keep member chats in repos (the server's rule); then link there instead of saying
 * there are none. Membership is read from the repo's own server.
 */
export function RepoNoChats({ repo, sections, archived, projectsState, className }: {
    repo: ShellProject; sections: ProjectSection[]; archived: ShellProject[]; projectsState: ProjectListState; className: string;
}) {
    const groups = [...sections.flatMap(section => section.projects), ...archived]
        .filter(project => project.kind === 'group' && project.serverId === repo.serverId);
    const listError = sections.find(section => section.serverId === repo.serverId && section.error)?.error?.message;
    const key = groups.map(group => group.selectionId).join('\n');
    const [owner, setOwner] = useState<Owner | null>(null);
    useEffect(() => {
        if (!key) {return undefined;}
        let cancelled = false;
        Promise.all(groups.map(async group => ({ group, project: await getRepoGroup(group.workspaceId, group.baseUrl) }))).then(read => {
            if (cancelled) {return;}
            const holding = read.filter(({ project }) => project.repos.some(member => member.id === repo.workspaceId));
            const only = holding.length === 1 && !holding[0].project.memberChatsInRepos ? holding[0].group : null;
            setOwner({ key, project: only, error: null });
        }, (error: unknown) => {
            if (!cancelled) {setOwner({ key, project: null, error: error instanceof Error ? error.message : String(error) });}
        });
        return () => { cancelled = true; };
        // `key` stands for `groups`, which is a new array on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, repo.workspaceId]);

    const current = owner?.key === key ? owner : null;
    if (current?.project) {
        return (
            <a href={projectHash(current.project.selectionId)} data-testid="projects-repo-chats-in-project" className={`${className} block underline`}>
                {tr('projects.chatsAreInProjectName', { name: current.project.name })}
            </a>
        );
    }
    const error = listError ?? current?.error ?? (projectsState === 'error' ? tr('projects.couldntLoadChats') : null);
    if (error) {return <div role="alert" className={className} title={error}>{error}</div>;}
    if (projectsState === 'loading' || (key && !current)) {return <div className={className}>{tr('common.loading')}</div>;}
    return <div className={className}>{tr('projects.noChatsYet')}</div>;
}
