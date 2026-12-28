import { useEffect, useRef, useState } from 'react';
import { tr } from '../../../i18n';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { ChatPreferencesProvider } from '../../contexts/ChatPreferencesContext';
import { ChatDetail } from '../chat/ChatDetail';
import { resolveSandboxInboxHref } from './InboxView';
import { inboxProjectsKey } from './projectStatus';
import { chatHash, type ShellProject } from './projectsModel';

export function SandboxChatRoute({ workspaceId, taskId, projects }: {
    workspaceId: string;
    taskId: string;
    projects: readonly ShellProject[];
}) {
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState<{ kind: 'loading' | 'open' } | { kind: 'error'; message: string }>({ kind: 'loading' });
    const projectsRef = useRef(projects);
    projectsRef.current = projects;
    const projectsKey = inboxProjectsKey(projects);
    useEffect(() => {
        let live = true;
        setState({ kind: 'loading' });
        void resolveSandboxInboxHref({ id: taskId, workspaceId }, projectsRef.current).then(href => {
            if (!live) return;
            if (href) {
                window.location.replace(href);
            } else {
                setState({ kind: 'open' });
            }
        }, error => {
            if (live) setState({ kind: 'error', message: getSpaCocClientErrorMessage(error, tr('projects.couldNotLoadYourThreads')) });
        });
        return () => { live = false; };
    }, [workspaceId, taskId, projectsKey, attempt]);

    if (state.kind === 'loading') return <div role="status" className="p-4 text-sm">{tr('common.loading')}</div>;
    if (state.kind === 'error') return <div role="alert" className="p-4 text-sm">
        <span>{tr('projects.couldNotLoadYourThreads')}: {state.message}</span>{' '}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>{tr('common.retry')}</button>
    </div>;
    return <ChatPreferencesProvider workspaceId={workspaceId}>
        <div className="flex h-full min-h-0 flex-col">
            <div className="border-b border-line px-4 py-2 text-sm text-ink-soft dark:border-line-dark dark:text-ink-dark-soft" data-testid="sandbox-project-elsewhere">
                {tr('projects.sandboxProjectElsewhere')}
            </div>
            <ChatDetail taskId={taskId} workspaceId={workspaceId} sourceSelectionId={workspaceId} readOnly
                onOpenProcess={id => { window.location.hash = chatHash(workspaceId, id); }} />
        </div>
    </ChatPreferencesProvider>;
}
