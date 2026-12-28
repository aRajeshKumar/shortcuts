import { createContext, useContext, useRef, type ReactNode } from 'react';
import { tr } from '../../../i18n';
import type { OpenUnifiedTabInput } from '../../features/repo-detail/unified-right-panel/unifiedPanelTabsModel';

export type SandboxFileLinkStatus = 'closed' | 'parked' | 'offline';

export interface SandboxFileLinkOrigin {
    status: SandboxFileLinkStatus;
    serverId: string;
    sandboxId: string;
    repos: ReadonlyArray<{ id: string; name: string }>;
}

export interface SandboxFileLinkTarget {
    repoId: string;
    repoName: string;
    placeName: string;
    input: OpenUnifiedTabInput;
}

const SandboxFileLinkOriginContext = createContext<SandboxFileLinkOrigin | null>(null);

export function SandboxFileLinkOriginProvider({ origin, children }: { origin: SandboxFileLinkOrigin | null; children: ReactNode }) {
    const stableOrigin = useRef(origin);
    if (!sameOrigin(stableOrigin.current, origin)) {
        stableOrigin.current = origin;
    }
    return <SandboxFileLinkOriginContext.Provider value={stableOrigin.current}>{children}</SandboxFileLinkOriginContext.Provider>;
}

export function useSandboxFileLinkOrigin(): SandboxFileLinkOrigin | null {
    return useContext(SandboxFileLinkOriginContext);
}

function sameOrigin(a: SandboxFileLinkOrigin | null, b: SandboxFileLinkOrigin | null): boolean {
    return a === b || (!!a && !!b
        && a.status === b.status
        && a.serverId === b.serverId
        && a.sandboxId === b.sandboxId
        && a.repos.length === b.repos.length
        && a.repos.every(repo => b.repos.some(other => other.id === repo.id && other.name === repo.name)));
}

export function SandboxFileLinkNotice({ origin, targets, onOpen, onDismiss }: {
    origin: SandboxFileLinkOrigin;
    targets: ReadonlyArray<SandboxFileLinkTarget>;
    onOpen: (target: SandboxFileLinkTarget) => void;
    onDismiss?: () => void;
}) {
    const message = origin.status === 'offline' ? tr('repoDetail.sandboxFileServerIsOffline')
        : origin.status === 'parked' ? tr('repoDetail.sandboxFileSandboxIsParked')
        : tr('repoDetail.sandboxFileSandboxIsClosed');
    const targetCountByRepo = new Map<string, number>();
    for (const target of targets) {
        targetCountByRepo.set(target.repoId, (targetCountByRepo.get(target.repoId) ?? 0) + 1);
    }
    return (
        <div data-testid="sandbox-file-link-notice" aria-label={message}
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2 text-[13px] text-ink-soft dark:border-line-dark dark:text-ink-dark-soft">
            <span role="status" className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
            {targets.map(target => (
                <button key={`${target.repoId}|${target.input.ownerRoutingRef ?? ''}`} type="button"
                    data-testid="sandbox-file-link-open" onClick={() => onOpen(target)}
                    className="tap-target max-w-full rounded-md border border-line px-2.5 py-1.5 text-left text-accent hover:bg-hover-soft dark:border-line-dark dark:text-accent-dark dark:hover:bg-hover-dark">
                    <span className="block [overflow-wrap:anywhere]">{targetCountByRepo.get(target.repoId)! > 1
                        ? tr('repoDetail.openItInRepoOnPlace', { repo: target.repoName, place: target.placeName })
                        : tr('repoDetail.openItInRepo', { repo: target.repoName })}</span>
                </button>
            ))}
            {onDismiss && <button type="button" aria-label={tr('common.dismiss')} onClick={onDismiss}
                className="tap-target flex-none rounded px-2 text-[16px] text-ink-soft hover:bg-hover-soft dark:text-ink-dark-soft dark:hover:bg-hover-dark">✕</button>}
        </div>
    );
}
