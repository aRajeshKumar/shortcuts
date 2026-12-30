/**
 * A pull request on a thread row, like the Claude app's: the PR's state icon, `#12`, a state pill (Open / Draft /
 * Merged / Closed) and its live CI state ("Checks passing", "2 failing", "Checks running"). The pill shows the PR's
 * current state even when the row's last message is old ("PR is still open"). Detail and checks load through a
 * registered workspace whose remote is the PR's repo, else by the repo's URL, cached page-wide by the link chip cache;
 * while loading or after a failed read, the pill shows the sandbox host's last reported state outlined, or
 * "Checking…" / "Unknown" when there is none.
 */
import { Fragment, useEffect, useState } from 'react';
import type { PullRequestCheck } from '@plusplusoneplusplus/coc-shared/coc';
import { useReposOptional } from '../../contexts/ReposContext';
import { getCocClientForWorkspace } from '../../repos/cloneRegistry';
import { prReads } from '../../api/pullRequests';
import { getWorkspaceSelectionId } from '../../repos/cloneIdentity';
import { resolveRepoOriginScope } from '../../repos/originScope';
import type { RepoData } from '../../repos/repoGrouping';
import { mapPrDetailToCardPr } from '../chat/conversation/usePrChatStatusItems';
import { buildCheckRowsFromChecks } from '../pull-requests/pr-derived-data';
import { summarizeCheckRows, type CheckStatusSummary } from '../pull-requests/PrChecksSummary';
import { CI_TONE, HoverCard, PR_BADGE_COLORS, PR_STATE_COLORS, PrStateIcon, type CiTone, type PrCardInfo } from '../../shared/link-chips/PrHoverCard';
import { LivePrCardContent } from '../../shared/link-chips/LivePrCard';
import { ciLabel, shortPrStatus, prMergeInfo, type PrMergeInfo } from '../../shared/link-chips/prStatusModel';
import { findWorkspaceForPr, loadLinkChip, readLinkChip, useLinkChip, useLinkChipsVersion, type LinkChipEntry } from '../../shared/link-chips/linkChipData';
import { PR_CHIP_STATE_LABELS, parsePrLinkHref, prChipState, type PrChipState } from '../../shared/link-chips/linkChipModel';
import { locale, tr } from '../../../i18n';

/** A PR shown on a row: by URL (sandbox threads), or by workspace and number (a local chat's bound PR). */
export interface ThreadPrRef {
    url?: string;
    name?: string;
    workspaceId?: string;
    number?: string;
    /** Last known state (a sandbox PR's stored state), shown until live detail loads or when it can't. */
    state?: PrChipState;
}

export interface ThreadPrData {
    title: string;
    state: PrChipState;
    url?: string;
    checks: CheckStatusSummary | null;
    additions?: number;
    deletions?: number;
    changedFiles?: number;
    author?: { name: string; avatarUrl?: string };
    createdAt?: string;
    mergedAt?: string;
    /** Mergeability and auto-merge / auto-complete, from the detail. */
    merge?: PrMergeInfo;
}

export type { CiTone };

export { ciLabel };

export async function loadThreadPr(repo: RepoData, number: string): Promise<ThreadPrData> {
    const { originId, workspaceId } = resolveRepoOriginScope(repo);
    const client = getCocClientForWorkspace(getWorkspaceSelectionId(repo.workspace));
    const prs = prReads(client);
    const [detail, checks] = await Promise.all([
        prs.getForOrigin(originId, number, { workspaceId }),
        prReads(client).getChecksForOrigin(originId, number, { workspaceId }).catch(() => null),
    ]);
    const pr = mapPrDetailToCardPr(detail);
    const state = prChipState(pr?.status);
    if (!pr || !state) throw new Error(tr('projects.pullRequestDetailsUnavailable'));
    const authorName = pr.author?.displayName;
    const createdAt = (detail as { createdAt?: unknown } | null)?.createdAt;
    const rows = checks ? buildCheckRowsFromChecks((checks.checks ?? []) as PullRequestCheck[]) : null;
    return {
        title: pr.title, state, url: pr.url, checks: rows ? summarizeCheckRows(rows) : null,
        merge: prMergeInfo(detail, pr.url ? parsePrLinkHref(pr.url)?.provider : undefined),
        ...(pr.diffStats ? { additions: pr.diffStats.additions, deletions: pr.diffStats.deletions, changedFiles: pr.diffStats.changedFiles } : {}),
        ...(authorName ? { author: { name: authorName, ...(pr.author?.avatarUrl ? { avatarUrl: pr.author.avatarUrl } : {}) } } : {}),
        ...(typeof createdAt === 'string' ? { createdAt } : {}),
        ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}),
    };
}

/** Counts minutes since mount; a hidden page does not count, and counts once when shown again. */
function useMinuteTick(): number {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const bump = () => { if (!document.hidden) setTick(t => t + 1); };
        const id = window.setInterval(bump, 60_000);
        document.addEventListener('visibilitychange', bump);
        return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', bump); };
    }, []);
    return tick;
}

/** Where a row PR's live detail comes from: its cache key (null with no workspace or URL to read by) and loader. */
export function threadPrSource(pr: ThreadPrRef, repos: readonly RepoData[]): { key: string | null; number?: string; repo: RepoData | null; load: () => Promise<ThreadPrData> } {
    const ref = pr.url ? parsePrLinkHref(pr.url) : null;
    const number = pr.number ?? (ref ? String(ref.number) : undefined);
    const repo = pr.workspaceId
        ? repos.find(r => r?.workspace?.id === pr.workspaceId) ?? null
        : ref ? findWorkspaceForPr(ref, repos) ?? urlRepo(ref.url) : null;
    const key = repo && number ? `thread-pr:${resolveRepoOriginScope(repo).originId}:${number}` : null;
    return { key, ...(number ? { number } : {}), repo, load: () => loadThreadPr(repo as RepoData, number as string) };
}

/**
 * A repo with no registered workspace (a project's URL-only repo, or one only a sandbox clones), named by its URL,
 * which the server accepts in place of a workspace ID.
 */
function urlRepo(prUrl: string): RepoData {
    const url = prUrl.replace(/\/(pull|pullrequest)\/\d+.*$/i, '');
    return { workspace: { id: url, remoteUrl: url } } as RepoData;
}

/**
 * Where the state a row PR shows comes from: `live` (read from GitHub / Azure DevOps by this dashboard), `stored`
 * (the sandbox host's last report, while the live read is loading, failed, or has no repo to read by),
 * `checking` (loading, nothing stored) or `unknown` (nothing to show).
 */
export type ThreadPrStateSource = 'live' | 'stored' | 'checking' | 'unknown';

export interface ThreadPrStatus {
    state: PrChipState | null;
    source: ThreadPrStateSource;
    /** The state pill's text. */
    label: string;
    /** Why the state is not live, for the tooltip; absent when live. */
    note?: string;
}

/** The state a row PR shows, from its live entry (null: nothing to read it by) and stored state. */
export function threadPrStatus(entry: LinkChipEntry<ThreadPrData> | null, stored?: PrChipState): ThreadPrStatus {
    if (entry?.status === 'ready') return { state: entry.value.state, source: 'live', label: PR_CHIP_STATE_LABELS[entry.value.state] };
    const loading = entry?.status === 'loading';
    if (stored) {
        return {
            state: stored, source: 'stored', label: PR_CHIP_STATE_LABELS[stored],
            note: loading ? tr('projects.lastReportedCheckingLiveStatus') : tr('projects.lastReportedLiveStatusUnavailable'),
        };
    }
    if (loading) return { state: null, source: 'checking', label: tr('projects.checking'), note: tr('projects.checkingLiveStatus') };
    return { state: null, source: 'unknown', label: tr('common.unknown'), note: tr('projects.liveStatusUnavailable') };
}

const UNSETTLED_PILL = 'border border-dashed border-[#c0c0c0] text-[#8a8a8a] dark:border-[#5a5a5a]';

function statusPillClass(status: ThreadPrStatus): string {
    if (!status.state) return UNSETTLED_PILL;
    // A stored state is outlined, not filled, so it never reads as freshly checked.
    return status.source === 'live'
        ? `${PR_BADGE_COLORS[status.state]} ${PR_STATE_COLORS[status.state]}`
        : `border border-dashed border-current ${PR_STATE_COLORS[status.state]}`;
}

/** The hover card for a row PR: live detail when loaded, else what the row knows. */
export function threadPrCardInfo(pr: ThreadPrRef, entry: LinkChipEntry<ThreadPrData> | null, status: ThreadPrStatus, number?: string): PrCardInfo {
    const data = entry?.status === 'ready' ? entry.value : null;
    const repo = prRepoLabel(data?.url ?? pr.url, pr.name);
    const repoLabel = `${repo}${number ? ` #${number}` : ''}`.trim() || tr('projects.pullRequest');
    if (!data) {
        return {
            repoLabel,
            ...(status.state ? { state: status.state, stateNote: status.note } : {}),
            message: entry?.status === 'loading' ? tr('projects.loadingDetails')
                : entry ? tr('projects.detailsUnavailableRightNow')
                    : tr('projects.thisRepositoryIsntAddedToCoC'),
        };
    }
    const open = data.state === 'open' || data.state === 'draft';
    return {
        repoLabel, title: data.title, state: data.state,
        ...(data.author ? { author: data.author } : {}),
        ...(data.createdAt ? { createdAt: data.createdAt } : {}),
        ...(data.mergedAt ? { mergedAt: data.mergedAt } : {}),
        ...(data.additions !== undefined ? { additions: data.additions } : {}),
        ...(data.deletions !== undefined ? { deletions: data.deletions } : {}),
        ...(data.changedFiles !== undefined ? { changedFiles: data.changedFiles } : {}),
        ci: open ? ciLabel(data.checks) : null,
    };
}

function ChecksSpinner({ label }: { label: string }) {
    return (
        <span role="img" aria-label={label} className={`inline-flex flex-none ${CI_TONE.running}`}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="animate-spin motion-reduce:animate-none"><path d="M8 1.8a6.2 6.2 0 1 1-6.2 6.2" /></svg>
        </span>
    );
}

export function ThreadPrChip({ pr }: { pr: ThreadPrRef }) {
    const repos = useReposOptional()?.repos ?? [];
    const { key, number, repo, load } = threadPrSource(pr, repos);
    const tick = useMinuteTick();
    const entry = useLinkChip<ThreadPrData>(key, load);
    // Each minute, refresh a stale entry so state and CI stay live while the list is open.
    useEffect(() => { if (key && tick > 0) loadLinkChip(key, load); }, [key, tick]);
    const data = entry.status === 'ready' ? entry.value : null;
    const status = threadPrStatus(key ? entry : null, pr.state);
    const state = status.state;
    const href = data?.url ?? pr.url;
    // CI matters only while the PR is open.
    const ci = shortPrStatus(data);
    const label = number ? `#${number}` : `${pr.name ?? ''} PR`.trim();
    const ariaLabel = data
        ? `${data.title} · ${status.label}${ci ? ` · ${ci.text}` : ''}`
        : `${pr.name ? `${pr.name} ${label}` : label} · ${status.label}${status.note ? ` (${status.note})` : ''}`;
    const body = (
        <>
            <span className={`flex-none ${state ? PR_STATE_COLORS[state] : 'text-[#6e7781] dark:text-gh-ink-dark-soft'}`}><PrStateIcon state={state} /></span>
            <span className="flex-none">{label}</span>
            <span data-testid="projects-thread-pr-state" data-source={status.source}
                className={`flex-none rounded-full px-1.5 text-[10.5px] font-medium leading-4 ${statusPillClass(status)}`}>{status.label}</span>
            {ci && ci.tone !== 'running' && <span aria-hidden="true" className="flex-none text-[#8a8a8a]">—</span>}
            {ci && (ci.tone === 'running'
                ? <span role="img" aria-label={ci.text} data-testid="projects-thread-pr-ci" data-tone={ci.tone} className={`inline-flex flex-none ${CI_TONE[ci.tone]}`}>
                    <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="animate-spin motion-reduce:animate-none"><path d="M8 1.8a6.2 6.2 0 1 1-6.2 6.2" /></svg>
                </span>
                : <span data-testid="projects-thread-pr-ci" data-tone={ci.tone} className={`truncate ${CI_TONE[ci.tone]}`}>{ci.text}</span>)}
        </>
    );
    const className = 'inline-flex min-w-0 max-w-full items-center gap-1 text-[11.5px] text-ink-soft no-underline hover:underline dark:text-ink-dark-soft';
    const chip = href
        ? <a href={href} target="_blank" rel="noreferrer" aria-label={ariaLabel} data-testid="projects-thread-pr" data-state={state ?? ''} className={className}
            onClick={event => event.stopPropagation()}>{body}</a>
        : <span aria-label={ariaLabel} tabIndex={0} data-testid="projects-thread-pr" data-state={state ?? ''} className={className}>{body}</span>;
    return (
        <HoverCard card={() => (
            <LivePrCardContent info={threadPrCardInfo(pr, key ? entry : null, status, number)} repo={key ? repo : null} number={number} merge={data?.merge} />
        )}>{chip}</HoverCard>
    );
}

// ── Several merged PRs ───────────────────────────────────────────────────────

export interface ThreadPrEntry {
    key: string;
    ref: ThreadPrRef;
    /** Live detail, once loaded. */
    data: ThreadPrData | null;
}

/** Live state first, else the stored one. */
export function threadPrState(entry: ThreadPrEntry): PrChipState | undefined {
    return entry.data?.state ?? entry.ref.state;
}

/**
 * Splits a row's PRs like the Claude app: with two or more merged, those fold into one "N merged" chip and the rest
 * keep their own chips; otherwise every PR keeps its chip.
 */
export function splitMergedPrs(entries: readonly ThreadPrEntry[]): { chips: ThreadPrEntry[]; merged: ThreadPrEntry[] } {
    const merged = entries.filter(e => threadPrState(e) === 'merged');
    if (merged.length < 2) return { chips: [...entries], merged: [] };
    return { chips: entries.filter(e => threadPrState(e) !== 'merged'), merged };
}

/** The thread header's PRs: a lone one keeps its chip; several become one "8 open · 5 merged" button that lists them. */
export function ThreadPrSummary({ prs }: { prs: Array<{ key: string; ref: ThreadPrRef }> }) {
    const entries = useThreadPrEntries(prs);
    const tick = useMinuteTick();
    const repos = useReposOptional()?.repos ?? [];
    useEffect(() => {
        if (tick === 0 || prs.length < 2) return;
        for (const pr of prs) {
            const source = threadPrSource(pr.ref, repos);
            if (source.key) loadLinkChip(source.key, source.load);
        }
    }, [tick]);
    if (prs.length < 2) return <>{prs.map(pr => <ThreadPrChip key={pr.key} pr={pr.ref} />)}</>;

    const merged = entries.filter(e => threadPrState(e) === 'merged');
    const closed = entries.filter(e => threadPrState(e) === 'closed');
    const open = entries.filter(e => !merged.includes(e) && !closed.includes(e));
    const tones = open.map(e => shortPrStatus(e.data)?.tone);
    const failing = tones.filter(tone => tone === 'fail').length;
    const groups = [
        { state: 'open' as const, entries: open, label: tr('projects.countOpen', { count: open.length }) },
        { state: 'merged' as const, entries: merged, label: tr('projects.countMerged', { count: merged.length }) },
        { state: 'closed' as const, entries: closed, label: tr('projects.countClosed', { count: closed.length }) },
    ].filter(group => group.entries.length > 0);
    return (
        <HoverCard testId="projects-thread-pr-summary-hover" openOnClick className="inline-flex flex-none" card={() => (
            <div data-testid="projects-thread-pr-summary-list" className="w-[420px] max-w-full max-h-[60vh] overflow-y-auto">
                {groups.map(group => (
                    <div key={group.state} role="group" aria-label={group.label}>
                        <div className="px-2.5 pt-1.5 text-[11px] text-[#8a8a8a]">{group.label}</div>
                        {group.entries.map(e => <PrSummaryRow key={e.key} entry={e} />)}
                    </div>
                ))}
            </div>
        )}>
            <button type="button" aria-haspopup="true" data-testid="projects-thread-pr-summary"
                className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-ink hover:bg-[#ececec] dark:border-line-dark dark:text-[#e0e0e0] dark:hover:bg-hover-dark">
                {groups.map((group, index) => (
                    <Fragment key={group.state}>
                        {index > 0 && <span aria-hidden="true" className="text-[#8a8a8a]">·</span>}
                        <span className="inline-flex items-center gap-1">
                            <span className={PR_STATE_COLORS[group.state]}><PrStateIcon state={group.state} /></span>{group.label}
                        </span>
                    </Fragment>
                ))}
                {failing > 0 && <span className={CI_TONE.fail}>{tr('projects.countFailing', { count: failing })}</span>}
                {tones.includes('running') && <ChecksSpinner label={tr('shared.checksRunning')} />}
                <span aria-hidden="true" className="text-[10px] text-[#8a8a8a]">▾</span>
            </button>
        </HoverCard>
    );
}

function PrSummaryRow({ entry }: { entry: ThreadPrEntry }) {
    const { ref, data } = entry;
    const href = data?.url ?? ref.url;
    const number = ref.number ?? (ref.url ? String(parsePrLinkHref(ref.url)?.number ?? '') : '');
    const repo = prRepoLabel(href, ref.name).split('/').pop();
    const state = threadPrState(entry) ?? null;
    const ci = shortPrStatus(data);
    const body = (
        <>
            <span className={`flex-none ${state ? PR_STATE_COLORS[state] : 'text-[#6e7781] dark:text-gh-ink-dark-soft'}`}><PrStateIcon state={state} /></span>
            <span className="flex-none text-[#8a8a8a]">{repo} #{number}</span>
            <span className="min-w-0 flex-1 truncate text-ink dark:text-[#e0e0e0]" title={data?.title}>{data?.title}</span>
            {ci && (ci.tone === 'running'
                ? <ChecksSpinner label={ci.text} />
                : <span className={`flex-none ${CI_TONE[ci.tone]}`}>{ci.text}</span>)}
        </>
    );
    const className = 'flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] no-underline hover:bg-hover dark:hover:bg-[#37373d]';
    return href
        ? <a href={href} target="_blank" rel="noreferrer" data-testid="projects-thread-pr-summary-row" className={className} onClick={event => event.stopPropagation()}>{body}</a>
        : <div data-testid="projects-thread-pr-summary-row" className={className}>{body}</div>;
}

/** `owner/repo` (GitHub) or `project/repo` (Azure DevOps) from a PR URL. */
export function prRepoLabel(url: string | undefined, fallback?: string): string {
    const ref = url ? parsePrLinkHref(url) : null;
    if (!ref) return fallback ?? '';
    return `${ref.owner ?? ref.project ?? ref.organization ?? ''}/${ref.repo}`.replace(/^\//, '');
}

/** The row PRs with their live detail, loading what is missing. */
function useThreadPrEntries(prs: Array<{ key: string; ref: ThreadPrRef }>): ThreadPrEntry[] {
    const repos = useReposOptional()?.repos ?? [];
    useLinkChipsVersion();
    const sources = prs.map(pr => ({ ...pr, source: threadPrSource(pr.ref, repos) }));
    const keys = sources.map(s => s.source.key ?? '').join('\n');
    useEffect(() => {
        for (const s of sources) if (s.source.key) loadLinkChip(s.source.key, s.source.load);
        // `sources` is derived from `keys`; reloading on its identity would refetch every render.
    }, [keys]);
    return sources.map(s => {
        const entry = s.source.key ? readLinkChip<ThreadPrData>(s.source.key) : null;
        return { key: s.key, ref: s.ref, data: entry?.status === 'ready' ? entry.value : null };
    });
}

/** A row's PR chips, with merged PRs folded into one chip when there are several. */
export function ThreadPrList({ prs }: { prs: Array<{ key: string; ref: ThreadPrRef }> }) {
    const { chips, merged } = splitMergedPrs(useThreadPrEntries(prs));
    return (
        <>
            {chips.map(e => <ThreadPrChip key={e.key} pr={e.ref} />)}
            {merged.length > 0 && <MergedPrsChip entries={merged} />}
        </>
    );
}

/** "N merged": hover (or click, or focus) lists the merged PRs with their title, repo, number and size. */
function MergedPrsChip({ entries }: { entries: ThreadPrEntry[] }) {
    return (
        <HoverCard testId="projects-thread-merged-prs-hover" openOnClick className="inline-flex flex-none" card={() => (
            <div role="group" aria-label={tr('projects.mergedPullRequests')} data-testid="projects-thread-merged-prs-list" className="w-[360px] max-w-full max-h-[60vh] overflow-y-auto">
                {entries.map(e => <MergedPrRow key={e.key} entry={e} />)}
            </div>
        )}>
            <button type="button" data-testid="projects-thread-merged-prs"
                className="inline-flex items-center gap-1 text-[11.5px] text-ink-soft underline-offset-2 hover:underline dark:text-ink-dark-soft">
                <span className={PR_STATE_COLORS.merged}><PrStateIcon state="merged" /></span>
                <span className="underline">{tr('projects.countMerged', { count: entries.length })}</span>
            </button>
        </HoverCard>
    );
}

function MergedPrRow({ entry }: { entry: ThreadPrEntry }) {
    const { ref, data } = entry;
    const href = data?.url ?? ref.url;
    const number = ref.number ?? (ref.url ? String(parsePrLinkHref(ref.url)?.number ?? '') : '');
    const title = data?.title ?? (number ? `#${number}` : tr('projects.pullRequest'));
    const repo = prRepoLabel(href, ref.name);
    const body = (
        <>
            <span className="block truncate text-[13px] text-ink dark:text-[#e0e0e0]">{title}</span>
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-[#8a8a8a]">
                <span className={`inline-flex flex-none items-center gap-1 ${PR_STATE_COLORS.merged}`}><PrStateIcon state="merged" />{PR_CHIP_STATE_LABELS.merged}</span>
                {repo && <><span aria-hidden="true">·</span><span className="min-w-0 truncate">{repo}</span></>}
                {number && <span className="flex-none">#{number}</span>}
                {data?.additions !== undefined && <span className="flex-none text-[#1a7f37] dark:text-success-dark">+{data.additions.toLocaleString(locale)}</span>}
                {data?.deletions !== undefined && <span className="flex-none text-gh-danger dark:text-[#f85149]">−{data.deletions.toLocaleString(locale)}</span>}
            </span>
        </>
    );
    const className = 'block rounded-md px-2.5 py-1.5 no-underline hover:bg-hover dark:hover:bg-[#37373d]';
    return href
        ? <a href={href} target="_blank" rel="noreferrer" data-testid="projects-thread-merged-pr" className={className} onClick={event => event.stopPropagation()}>{body}</a>
        : <div data-testid="projects-thread-merged-pr" className={className}>{body}</div>;
}
