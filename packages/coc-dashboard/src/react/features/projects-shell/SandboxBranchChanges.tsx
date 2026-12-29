import { useEffect, useState } from 'react';
import { Dialog } from '../../ui/Dialog';
import { Spinner } from '../../ui';
import { BranchRangeReviewContent } from '../../layout/popoutGitReview/BranchRangeReviewContent';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { sandboxRpc } from '../../repos/repoGroupService';
import { tr } from '../../../i18n';

/**
 * A sandbox thread's branch changes. The sandbox's own folder is no git repo: each repo is checked out in
 * `<sandbox>/<name>`, which the server addresses as `<workspaceId>/<name>`. One writable repo is shown directly;
 * several get a picker. `routingTarget` is the thread's remote clone key; absent for a sandbox on this server.
 */
export function SandboxBranchChangesDialog({ sandboxId, workspaceId, baseUrl, routingTarget, onClose }: {
    sandboxId: string;
    workspaceId: string;
    baseUrl?: string;
    routingTarget?: string;
    onClose: () => void;
}) {
    const [repos, setRepos] = useState<string[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [picked, setPicked] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        sandboxRpc(baseUrl || undefined).getSandbox({ id: sandboxId }).then(({ sandbox }) => {
            if (!live) return;
            // A read-only checkout is detached: it has no branch of its own to compare.
            const names = (sandbox?.repoDetails ?? []).filter(repo => !repo.readOnly && repo.name).map(repo => repo.name);
            setRepos(names);
            setPicked(names[0] ?? null);
        }, err => {
            if (live) setError(getSpaCocClientErrorMessage(err, tr('projects.branchChangesUnavailable')));
        });
        return () => { live = false; };
    }, [sandboxId, baseUrl]);

    let body;
    if (error) {
        body = <div role="alert" className="p-3 text-xs text-danger dark:text-danger-dark">{error}</div>;
    } else if (!repos) {
        body = <div className="flex flex-1 items-center justify-center gap-2 text-xs text-ink-faint"><Spinner size="sm" /> {tr('common.loading')}</div>;
    } else if (repos.length === 0 || !picked) {
        body = <div role="status" className="p-3 text-xs text-ink-soft dark:text-ink-dark-soft" data-testid="projects-sandbox-branch-changes-gone">{tr('projects.branchChangesUnavailable')}</div>;
    } else {
        body = <>
            {repos.length > 1 && (
                <div role="tablist" className="flex flex-none flex-wrap gap-1 border-b border-line pb-1.5 dark:border-line-dark">
                    {repos.map(name => (
                        <button key={name} type="button" role="tab" aria-selected={name === picked} onClick={() => setPicked(name)}
                            data-testid={`projects-sandbox-branch-repo-${name}`}
                            className={`rounded-md px-2 py-0.5 text-[12px] ${name === picked ? 'bg-hover font-semibold dark:bg-hover-dark' : 'hover:bg-hover dark:hover:bg-hover-dark'}`}>
                            {name}
                        </button>
                    ))}
                </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col">
                <BranchRangeReviewContent key={picked} workspaceId={`${workspaceId}/${picked}`} attachmentDestinationId={routingTarget}
                    emptyMessage={tr('projects.noBranchChangesInRepo', { repo: picked })} notFoundMessage={tr('projects.branchChangesUnavailable')} />
            </div>
        </>;
    }
    return (
        <Dialog open onClose={onClose} title={tr('git.branchChanges')} id="projects-sandbox-branch-changes" trapFocus dense
            className="h-[85vh] max-w-[1200px]">
            <div className="flex min-h-0 flex-1 flex-col gap-1.5" data-testid="projects-sandbox-branch-changes">{body}</div>
        </Dialog>
    );
}
