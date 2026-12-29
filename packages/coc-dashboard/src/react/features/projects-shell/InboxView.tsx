/**
 * Inbox — threads that need you (an unanswered question) or failed in the last day, plus what is working now, across
 * every project on this computer and connected servers.
 *
 * Two sources, merged into one list:
 *   - each server's chats (`processes.summaries`), and
 *   - each project owner's sandbox threads, read the same way its Threads panel reads them (`remote-chats`).
 *     A sandbox host's chat that its project also lists comes from the project listing only, so it shows once, under
 *     the project's name.
 */

import { inboxProjects, inboxProjectsKey } from './projectStatus';
export { inboxProjects } from './projectStatus';
import { chatReads } from '../../api/chatReads';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SandboxThread } from '@plusplusoneplusplus/coc-api';
import type { AIProcessStatus } from '@plusplusoneplusplus/coc-shared/coc';
import { getCocClientFor, getSpaCocClient } from '../../api/cocClient';
import { chatTargetForClient, setChatResolved } from '../../api/chatUpdates';
import { isRepoGroupWorkspaceId } from '../../repos/virtualWorkspaceIds';
import { startProjectThread } from './projectActions';
import { ResolveTasksDialog, type ResolveTasksAsk } from './ResolveTasksDialog';
import { REMOTE_READ_TIMEOUT_MS, UnreadableServers, splitServerNames } from './ArtifactsView';
import { ThreadStateBadge } from './ThreadStateDot';
import { getRepoGroup, listSandboxThreads, updateProjectThreads, type ProjectThreadsState } from '../../repos/repoGroupService';
import { notPushedLine, panelThreads, threadStatusLine } from './ProjectView';
import { ThreadPrList } from './ThreadPrChip';
import type { ThreadItem } from './ThreadList';
import { isLocalSandboxChat, remoteChatNote } from './RemoteProjectChats';
import { GLOBAL_WORKSPACE_ID, chatHash, chatTitle, isThreadResolved, remoteChatHash, summaryStageInput, threadState, timeAgo, type ProcessSummaryLike, type ShellProject, type ThreadState } from './projectsModel';
import { startLiveRead } from '../../api/liveRead';
import { locale, tr } from '../../../i18n';

export const INBOX_REFRESH_MS = 10000;
/** Safety re-read while this server signals chat and sandbox changes. */
export const INBOX_SIGNALLED_REFRESH_MS = 30_000;
/** Least time between two signalled re-reads. */
export const INBOX_SIGNAL_GAP_MS = 3_000;
/** Remote servers signal through a tunnel less often while the Inbox is not open. */
export const INBOX_REMOTE_BACKGROUND_SIGNAL_GAP_MS = 15_000;
/** A remote may keep loading after project cards are allowed to settle. */
export const INBOX_REMOTE_SETTLE_MS = 2_000;
export const INBOX_LIMIT = 200;
const FAILED_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Statuses read on their own, so a long-running chat is never pushed off the recent page. */
const WORKING_STATUSES: AIProcessStatus[] = ['running', 'queued', 'cancelling'];

function remoteTimeout<T>(read: Promise<T>, enabled: boolean): Promise<T> {
    if (!enabled) return read;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), REMOTE_READ_TIMEOUT_MS);
    });
    return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

interface ServerRead {
    summaries: InboxSummary[];
    sandboxes: ProjectSandboxThreads[];
    failed: boolean;
    /** At least one read has succeeded; a later failure keeps that good data. */
    succeeded: boolean;
    unreadable: boolean;
    label?: string;
}

export interface InboxItem {
    /** Row key, unique across the Inbox. */
    key: string;
    title: string;
    state: ThreadState;
    activityAt?: string;
    /**
     * The row's latest-message line, as the project's Threads panel shows it: a running thread's live status, else
     * its latest reply (a finished thread's final answer).
     */
    preview: string;
    /** Pull requests the thread opened, with their last known state (sandbox threads). */
    pullRequests?: ThreadItem['pullRequests'];
    /** A finished thread whose commits are on no remote branch: listed under "Not pushed yet", not as needing you. */
    notPushed?: boolean;
    /** Set while GitHub refused the thread's push: where to fix it (Settings > Accounts of the server that runs it). */
    fixLink?: ThreadItem['fixLink'];
    /** Its tasks that still wait. */
    upNext?: ThreadItem['upNext'];
    /** A chat on its project's server, or on this server outside a project. */
    summary?: ProcessSummaryLike;
    /** The project that owns a summary chat; set for rows read from connected servers. */
    project?: ShellProject;
    /** A thread in one of a project's sandboxes, on this computer or a remote server. */
    sandbox?: InboxSandboxThread;
}

export interface InboxSandboxThread {
    project: ShellProject;
    /** The project's thread id (`sandbox:<link>` or `sandbox:<link>:<process>`), as its Threads panel keys it. */
    threadId: string;
    linkId: string;
    /** Another chat in the link's sandbox; absent for the linked chat itself. */
    processId?: string;
    /** Where it runs, or why it can't be reached right now. */
    where: string;
}

/** One project's sandbox threads, and its Resolve marks when they matter. */
export interface ProjectSandboxThreads {
    project: ShellProject;
    links: readonly SandboxThread[];
    threads?: ProjectThreadsState;
}

const ORDER: Partial<Record<ThreadState, number>> = { 'needs-you': 0, failed: 1, working: 3, queued: 4, limited: 5 };
/** Where the "Not pushed yet" group sits: after the failed ones. */
const NOT_PUSHED_ORDER = 2;
const rank = (item: InboxItem): number => item.notPushed ? NOT_PUSHED_ORDER : ORDER[item.state]!;

function inInbox(item: InboxItem, now: number): boolean {
    if (item.notPushed) return true;
    if (item.state === 'failed') return now - Date.parse(item.activityAt ?? '') < FAILED_WINDOW_MS;
    return ORDER[item.state] !== undefined;
}

/** The badge counts attention rows from the same list the Inbox displays. */
export function inboxAttentionCount(items: readonly InboxItem[]): number {
    return items.filter(item => item.state === 'needs-you' || item.state === 'failed').length;
}

/** Where a sandbox thread runs, as its Inbox row's second line says it. */
export function sandboxWhere(link: SandboxThread): string {
    return remoteChatNote(link) ?? tr('projects.sandboxOnServer', { value: isLocalSandboxChat(link) ? tr('projects.thisComputer') : link.serverLabel || link.serverId });
}

/** Inbox rows: needs-you first, then failed (last day), working, queued; newest activity first within each. */
export interface InboxSummary {
    summary: ProcessSummaryLike;
    project?: ShellProject;
}

function inboxSummary(value: ProcessSummaryLike | InboxSummary): InboxSummary {
    return 'summary' in value ? value : { summary: value };
}

export function buildInbox(summaries: readonly (ProcessSummaryLike | InboxSummary)[], now = Date.now(), projects: readonly ProjectSandboxThreads[] = []): InboxItem[] {
    const listedHere = new Set(projects.flatMap(p => p.links.map(link => link.workspaceId)));
    const items: InboxItem[] = [];
    const seen = new Set<string>();
    for (const value of summaries) {
        const { summary, project } = inboxSummary(value);
        const key = project ? `${project.selectionId}|${summary.id}` : summary.id;
        if (seen.has(key)) continue;
        seen.add(key);
        if (summary.archived || listedHere.has(summary.workspaceId ?? '') || isThreadResolved(summaryStageInput(summary))) continue;
        items.push({ key, title: chatTitle(summary), state: threadState(summary), activityAt: summary.activityAt ?? summary.startTime, preview: threadStatusLine(summary), summary,
            ...(project ? { project } : {}), ...(summary.upNextCount ? { upNext: { chatId: summary.id, count: summary.upNextCount } } : {}) });
    }
    for (const { project, links, threads } of projects) {
        const byId = new Map(links.map(link => [link.id, link]));
        for (const thread of panelThreads([], { kind: 'project', project }, null, { sandbox: links, threads })) {
            const link = thread.linkId ? byId.get(thread.linkId) : undefined;
            if (thread.resolved || !link) continue;
            const where = sandboxWhere(link);
            items.push({
                key: `${project.selectionId}|${thread.id}`,
                title: thread.title,
                state: thread.state,
                activityAt: thread.activityAt,
                // A note such as "Sandbox closed" is already the row's where line.
                preview: thread.subtitle === where ? '' : thread.subtitle,
                ...(thread.pullRequests?.length ? { pullRequests: thread.pullRequests } : {}),
                ...(!thread.processId && notPushedLine(link) ? { notPushed: true } : {}),
                ...(thread.fixLink ? { fixLink: thread.fixLink } : {}),
                ...(thread.upNext ? { upNext: thread.upNext } : {}),
                sandbox: { project, threadId: thread.id, linkId: link.id, ...(thread.processId ? { processId: thread.processId } : {}), where },
            });
        }
    }
    return items
        .filter(item => inInbox(item, now))
        .sort((a, b) => (rank(a) - rank(b)) || Date.parse(b.activityAt ?? '') - Date.parse(a.activityAt ?? ''));
}

/**
 * Each project's newest sandbox thread activity, finished and resolved threads included (the Inbox keeps only rows
 * that need a look). A Resolve mark is not activity: only the thread's own times count.
 */
export function sandboxActivity(projects: readonly ProjectSandboxThreads[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const { project, links, threads } of projects) {
        let newest = 0;
        for (const thread of panelThreads([], { kind: 'project', project }, null, { sandbox: links, threads })) {
            const t = Date.parse(thread.activityAt ?? '');
            if (Number.isFinite(t) && t > newest) newest = t;
        }
        if (newest > 0) out.set(project.selectionId, new Date(newest).toISOString());
    }
    return out;
}

/** One project's sandbox threads, from its owning server (which asks each sandbox's server). */
export async function loadProjectSandboxThreads(project: ShellProject): Promise<ProjectSandboxThreads> {
    const links = await listSandboxThreads(project.workspaceId, project.baseUrl);
    if (!links.length) return { project, links };
    const threads = await getRepoGroup(project.workspaceId, project.baseUrl)
        .then(details => ({ adoptedAt: details.adoptedAt, threadMarks: details.threadMarks }))
        .catch(() => undefined);
    return threads ? { project, links, threads } : { project, links };
}

/**
 * The Inbox, refreshed while the page is visible and at once when `active` turns on (the Inbox is opened). A project
 * whose listing fails keeps its last good one, so its rows don't flip to bare sandbox rows on a slow read.
 */
export interface InboxReadState {
    /** `loading` until the first read ends; `failed` while the recent-threads read fails and nothing was read yet. */
    status: 'loading' | 'ready' | 'failed';
    retry: (baseUrl?: string) => void | Promise<void>;
    /** Newest sandbox thread activity per project selection id, from the last read. */
    activity?: ReadonlyMap<string, string>;
    /** The projects (`inboxProjectsKey`) the read that ended covered; compare with the current list before trusting `activity`. */
    covered?: string;
    /** The last read's sandbox thread listings, one per project (the sidebar's pinned sandbox threads come from them). */
    sandboxes?: readonly ProjectSandboxThreads[];
    /** Online connected servers whose Inbox read failed. */
    unreadableServers?: readonly string[];
}

export function useInbox(projects: readonly ShellProject[] = [], active = false, onState?: (state: InboxReadState) => void): InboxItem[] {
    const [items, setItems] = useState<InboxItem[]>([]);
    const [status, setStatus] = useState<InboxReadState['status']>('loading');
    const [activity, setActivity] = useState<ReadonlyMap<string, string> | undefined>(undefined);
    const [covered, setCovered] = useState<string | undefined>(undefined);
    const [sandboxes, setSandboxes] = useState<readonly ProjectSandboxThreads[] | undefined>(undefined);
    const [unreadableServers, setUnreadableServers] = useState<readonly string[]>([]);
    const reloadRef = useRef<(baseUrl?: string) => Promise<void>>(async () => {});
    const retry = useCallback((baseUrl?: string) => reloadRef.current(baseUrl), []);
    const onStateRef = useRef(onState);
    onStateRef.current = onState;
    useEffect(() => { onStateRef.current?.({ status, retry, activity, covered, sandboxes, unreadableServers }); },
        [status, retry, activity, covered, sandboxes, unreadableServers]);
    const owners = useMemo(() => inboxProjects(projects), [projects]);
    const ownersKey = inboxProjectsKey(projects);
    const ownersRef = useRef(owners);
    ownersRef.current = owners;
    const lastGood = useRef(new Map<string, ProjectSandboxThreads>());
    const serverReads = useRef(new Map<string, ServerRead>());
    useEffect(() => {
        let live = true;
        const byServer = new Map<string, { baseUrl?: string; label?: string; projects: ShellProject[] }>();
        for (const project of ownersRef.current) {
            const key = project.baseUrl ?? '';
            const server = byServer.get(key) ?? { baseUrl: project.baseUrl, label: project.serverLabel, projects: [] };
            server.projects.push(project);
            byServer.set(key, server);
        }
        const projectIds = new Set(ownersRef.current.map(project => project.selectionId));
        for (const id of [...lastGood.current.keys()]) {
            if (!projectIds.has(id)) lastGood.current.delete(id);
        }
        if (!byServer.has('')) byServer.set('', { projects: [] });
        const reads = serverReads.current;
        for (const key of [...reads.keys()]) {
            if (!byServer.has(key)) reads.delete(key);
        }
        for (const [key, read] of reads) {
            const server = byServer.get(key)!;
            const projects = new Map(server.projects.map(project => [project.selectionId, project]));
            read.summaries = read.summaries.flatMap(({ summary, project }) => {
                if (!project) return key === '' ? [{ summary }] : [];
                const current = projects.get(project.selectionId);
                return current ? [{ summary, project: current }] : [];
            });
            read.sandboxes = read.sandboxes.flatMap(entry => {
                const project = projects.get(entry.project.selectionId);
                return project ? [{ ...entry, project }] : [];
            });
            read.label = server.label;
        }
        const completed = new Set<string>();
        let remoteGraceEnded = false;
        const feeds = new Map<string, ReturnType<typeof startLiveRead>>();
        const waiters = new Map<string, Array<() => void>>();
        const publish = () => {
            if (!live) return;
            const all = [...reads.values()];
            const summaries = all.flatMap(read => read.summaries);
            const listed = all.flatMap(read => read.sandboxes);
            const failed = all.filter(read => read.unreadable && read.label).map(read => read.label!);
            const nextItems = buildInbox(summaries, Date.now(), listed);
            setItems(nextItems);
            setActivity(sandboxActivity(listed));
            setSandboxes(listed);
            setUnreadableServers([...new Set(failed)].sort((a, b) => a.localeCompare(b)));
            const remotesEnded = [...byServer.keys()].filter(key => key !== '').every(key => completed.has(key));
            if (completed.has('') && (remotesEnded || remoteGraceEnded)) setCovered(inboxProjectsKey(ownersRef.current));
            const local = reads.get('');
            const localColdFailure = local?.failed && !local.succeeded;
            setStatus(localColdFailure ? 'failed' : !local?.succeeded && !completed.has('') ? 'loading' : 'ready');
        };
        const load = async (key: string, server: { baseUrl?: string; label?: string; projects: ShellProject[] }) => {
            const completing = waiters.get(key)?.splice(0) ?? [];
            const previous = reads.get(key);
            try {
                const client = getCocClientFor(server.baseUrl);
                const processes = chatReads(client);
                const [recent, working, sandboxReads] = await remoteTimeout(Promise.all([
                    processes.summaries({ limit: INBOX_LIMIT }),
                    processes.summaries({ status: WORKING_STATUSES, limit: INBOX_LIMIT }).catch(() => null),
                    Promise.all(server.projects.map(project => loadProjectSandboxThreads(project)
                        .then(found => {
                            lastGood.current.set(project.selectionId, found);
                            return { found, failed: false };
                        })
                        .catch(() => {
                            const kept = lastGood.current.get(project.selectionId);
                            return { found: kept ? { ...kept, project } : null, failed: true };
                        }))),
                ]), !!server.baseUrl);
                if (!live) return;
                const projectByWorkspace = new Map(server.projects.map(project => [project.workspaceId, project]));
                const summaries = [...(working?.summaries ?? []), ...recent.summaries] as unknown as ProcessSummaryLike[];
                const owned = server.baseUrl ? summaries.flatMap(summary => {
                    const project = projectByWorkspace.get(summary.workspaceId ?? '');
                    return project ? [{ summary, project }] : [];
                }) : summaries.map(summary => {
                    const project = projectByWorkspace.get(summary.workspaceId ?? '');
                    return project ? { summary, project } : { summary };
                });
                const listed = sandboxReads.map(read => read.found).filter((s): s is ProjectSandboxThreads => s !== null);
                reads.set(key, {
                    summaries: owned, sandboxes: listed, failed: false, succeeded: true,
                    unreadable: sandboxReads.some(read => read.failed), label: server.label,
                });
                completed.add(key);
                publish();
            } catch {
                if (!live) return;
                reads.set(key, previous ? { ...previous, failed: true, unreadable: true, label: server.label } :
                    { summaries: [], sandboxes: [], failed: true, succeeded: false, unreadable: true, label: server.label });
                completed.add(key);
                publish();
            } finally {
                completing.forEach(resolve => resolve());
            }
        };
        for (const [key, server] of byServer) {
            const client = server.baseUrl ? getCocClientFor(server.baseUrl) : getSpaCocClient();
            const inbox = startLiveRead({
                read: () => load(key, server), everyMs: INBOX_REFRESH_MS,
                signals: {
                    client, topics: ['chats', 'sandboxes'],
                    gapMs: server.baseUrl && !active ? INBOX_REMOTE_BACKGROUND_SIGNAL_GAP_MS : INBOX_SIGNAL_GAP_MS,
                    everyMs: INBOX_SIGNALLED_REFRESH_MS,
                },
            });
            feeds.set(key, inbox);
        }
        const settle = setTimeout(() => {
            remoteGraceEnded = true;
            publish();
        }, INBOX_REMOTE_SETTLE_MS);
        publish();
        reloadRef.current = baseUrl => Promise.all([...feeds].filter(([key]) => baseUrl === undefined || key === baseUrl).map(([key, feed]) => new Promise<void>(resolve => {
            waiters.set(key, [...(waiters.get(key) ?? []), resolve]);
            feed.refresh();
        }))).then(() => undefined);
        return () => {
            live = false;
            clearTimeout(settle);
            for (const feed of feeds.values()) feed.stop();
            for (const pending of waiters.values()) pending.splice(0).forEach(resolve => resolve());
        };
    }, [ownersKey, active]);
    return items;
}

const SANDBOX_WORKSPACE_PREFIX = 'sandbox-';

/**
 * Where an Inbox row for a chat in a sandbox opens. The chat's own workspace (`sandbox-<id>`) is not a project, so it
 * opens as a sandbox thread of the project that started it. Null when no project links it; failed reads are reported.
 */
export async function resolveSandboxInboxHref(summary: ProcessSummaryLike, projects: readonly ShellProject[]): Promise<string | null> {
    const workspaceId = summary.workspaceId ?? '';
    if (!workspaceId.startsWith(SANDBOX_WORKSPACE_PREFIX)) return null;
    const sandboxId = workspaceId.slice(SANDBOX_WORKSPACE_PREFIX.length);
    const found = await Promise.allSettled(inboxProjects(projects).map(async project => {
        const link = (await listSandboxThreads(project.workspaceId, project.baseUrl))
            .find(chat => chat.workspaceId === workspaceId || chat.sandboxId === sandboxId);
        return link ? remoteChatHash(project.selectionId, link.id, link.chatId === summary.id ? undefined : summary.id) : null;
    }));
    for (const result of found) {
        if (result.status === 'fulfilled' && result.value) return result.value;
    }
    const failed = found.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    return null;
}

/** Mark an Inbox row resolved where its owner keeps the mark: the chat's server, or the project's thread marks. */
function resolveItem(item: InboxItem): Promise<unknown> {
    if (item.sandbox) {
        const { project, threadId } = item.sandbox;
        return updateProjectThreads(project.workspaceId, { threadId, resolved: true }, project.baseUrl);
    }
    return setChatResolved(item.summary!.id, true, item.project ? chatTargetForClient(getCocClientFor(item.project.baseUrl)) : undefined);
}

export function InboxView({ items, projects, read, unreachable = [], unreadable = [] }: {
    items: InboxItem[];
    projects: ShellProject[];
    read?: InboxReadState;
    /** Servers the registry reports offline. */
    unreachable?: readonly string[];
    /** Online servers whose threads could not be read. */
    unreadable?: readonly string[];
}) {
    const split = useMemo(() => splitServerNames(unreachable, unreadable), [unreachable, unreadable]);
    const names = useMemo(() => new Map(projects.filter(p => !p.baseUrl).map(p => [p.workspaceId, p.name])), [projects]);
    const [resolveTasks, setResolveTasks] = useState<ResolveTasksAsk | null>(null);
    const [resolveError, setResolveError] = useState(false);
    const [resolving, setResolving] = useState<ReadonlySet<string>>(() => new Set());
    const resolve = (item: InboxItem) => {
        setResolveError(false);
        setResolving(prev => new Set(prev).add(item.key));
        void (async () => {
            try {
                await resolveItem(item);
                await read?.retry((item.sandbox?.project ?? item.project)?.baseUrl ?? '');
            } catch {
                setResolveError(true);
            } finally {
                setResolving(prev => { const next = new Set(prev); next.delete(item.key); return next; });
            }
        })();
    };
    const askAboutTasks = (item: InboxItem, tasks: NonNullable<InboxItem['upNext']>) => {
        const project = item.sandbox?.project ?? item.project;
        const owner = project?.workspaceId ?? item.summary?.workspaceId;
        const startThread = isRepoGroupWorkspaceId(owner) ? (text: string) => startProjectThread(owner!, text, project?.baseUrl) : undefined;
        setResolveTasks({ ...tasks, ...(startThread ? { startThread } : {}), resolve: () => resolve(item) });
    };
    const visible = items.filter(item => !resolving.has(item.key));
    return (
        <div className="h-full overflow-y-auto" data-testid="projects-inbox-view">
            {resolveTasks && <ResolveTasksDialog ask={resolveTasks} onClose={() => setResolveTasks(null)} />}
            <div className="mx-auto flex max-w-[860px] flex-col gap-3 px-4 py-4 md:px-7 md:py-6">
                <div>
                    <h1 className="m-0 max-md:sr-only text-[22px] font-bold">{tr('projects.inbox')}</h1>
                    <p className="m-0 text-[13px] text-ink-soft dark:text-ink-dark-soft">{tr('projects.threadsThatNeedYouFailedIn')}</p>
                </div>
                <UnreadableServers servers={split.failed} offline={split.offline} />
                {resolveError && <div role="alert">{tr('projects.couldNotResolveTheThread')}</div>}
                {read?.status === 'failed' && (
                    <div role="alert" data-testid="projects-inbox-error" className="flex items-center gap-2 text-[13px] text-ink-soft dark:text-ink-dark-soft">
                        <span>{tr('projects.couldNotLoadYourThreads')}</span>
                        <button type="button" onClick={() => { void read.retry(); }} className="rounded border border-[#c8c8c8] px-2 py-0.5 text-[12px] hover:bg-hover-soft dark:border-line-dark dark:hover:bg-hover-dark-soft">{tr('projects.tryAgain')}</button>
                    </div>
                )}
                {visible.length === 0 && read?.status === 'loading' && <div role="status" className="text-[13px] text-ink-soft dark:text-ink-dark-soft">{tr('common.loading')}</div>}
                {visible.length === 0 && (!read || read.status === 'ready') && <div className="text-[13px] text-ink-soft dark:text-ink-dark-soft">{tr('projects.nothingNeedsYouRightNow')}</div>}
                {visible.map((item, index) => {
                    const { summary, project, sandbox: thread, state } = item;
                    const workspaceId = summary?.workspaceId ?? '';
                    // A chat in a sandbox here that no local project lists.
                    const loose = !thread && workspaceId.startsWith(SANDBOX_WORKSPACE_PREFIX);
                    const href = thread
                        ? remoteChatHash(thread.project.selectionId, thread.linkId, thread.processId)
                        : chatHash(project?.selectionId ?? workspaceId, summary!.id);
                    const ownerProject = thread?.project ?? project;
                    const ownerName = ownerProject
                        ? `${ownerProject.name}${ownerProject.serverLabel ? ` ${tr('projects.onServerLabel', { serverLabel: ownerProject.serverLabel })}` : ''}`
                        : names.get(workspaceId) ?? (loose ? tr('projects.sandbox') : workspaceId === GLOBAL_WORKSPACE_ID ? tr('projects.noProject') : tr('projects.workspaceNoLongerListed'));
                    const ago = timeAgo(item.activityAt);
                    const prs = (item.pullRequests ?? []).map(pr => ({ key: pr.url, ref: { url: pr.url, name: pr.name, state: pr.state } }));
                    return (
                        <Fragment key={item.key}>
                        {item.notPushed && !visible[index - 1]?.notPushed && <h2 data-testid="projects-inbox-not-pushed" className="m-0 mt-1 text-[13px] font-semibold text-ink-soft dark:text-ink-dark-soft">{tr('projects.notPushedYet')}</h2>}
                        <div data-testid="projects-inbox-row"
                            className="group relative rounded-xl border border-line text-[13px] text-ink hover:border-[#a0a0a0] dark:border-line-dark dark:text-ink-dark">
                            <a href={href} data-testid="projects-inbox-item"
                                className={`flex items-start gap-3 px-3 pt-3 text-inherit no-underline sm:px-4 ${prs.length || item.fixLink ? 'pb-1.5' : 'pb-3'}`}>
                                {/* A fixed badge column from sm up lines the titles up; phones keep the width for the title. */}
                                <span className="mt-px flex-none sm:w-[80px]"><ThreadStateBadge state={state} /></span>
                                <span className="flex min-w-0 flex-1 flex-col gap-px">
                                    <span className="flex min-w-0 items-baseline gap-2">
                                        <span className="min-w-0 flex-1 truncate font-semibold">{item.title}</span>
                                        {ago && (
                                            <span data-testid="projects-inbox-time" title={item.activityAt ? new Date(item.activityAt).toLocaleString(locale) : undefined}
                                                className="flex-none text-[11px] text-[#8a8a8a] [@media(hover:hover)_and_(pointer:fine)]:group-hover:invisible [@media(hover:hover)_and_(pointer:fine)]:group-focus-within:invisible">{ago}</span>
                                        )}
                                    </span>
                                    {item.preview && <span data-testid="projects-inbox-preview" className="truncate text-[12.5px] text-[#424242] dark:text-[#bdbdbd]">{item.preview}</span>}
                                    <span className="truncate text-[12px] text-ink-soft dark:text-ink-dark-soft">
                                        <span data-testid="projects-inbox-owner">{ownerName}</span>
                                        {thread && <span data-testid="projects-inbox-where" className="text-[#8a8a8a] dark:text-[#858585]"> · {thread.where}</span>}
                                    </span>
                                </span>
                            </a>
                            {item.fixLink && (
                                <div className="pb-2.5 pl-3 pr-3 sm:pl-4 sm:pr-4">
                                    <a href={item.fixLink.href} data-testid="projects-inbox-fix-link"
                                        className="text-[12px] text-[#0066b8] underline hover:text-[#005a9e] dark:text-[#4fc1ff]">{item.fixLink.label}</a>
                                </div>
                            )}
                            {prs.length > 0 && (
                                <div data-testid="projects-inbox-prs" className="flex min-w-0 items-start gap-3 px-3 pb-2.5 sm:px-4">
                                    <span aria-hidden="true" className="invisible flex-none sm:w-[80px]"><ThreadStateBadge state={state} /></span>
                                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                                        <ThreadPrList prs={prs} />
                                    </span>
                                </div>
                            )}
                            <button type="button" onClick={() => (item.upNext ? askAboutTasks(item, item.upNext) : resolve(item))} data-testid="projects-inbox-resolve"
                                aria-label={tr('projects.resolveTitle', { title: item.title })}
                                className="absolute right-2.5 top-2 rounded-md border border-line bg-white px-2 py-0.5 text-[12px] text-ink hover:border-[#a0a0a0] focus:pointer-events-auto focus:opacity-100 dark:border-line-dark dark:bg-page-dark dark:text-ink-dark [@media(hover:none)]:static [@media(hover:none)]:mb-2 [@media(hover:none)]:ml-auto [@media(hover:none)]:mr-2.5 [@media(hover:none)]:block [@media(hover:none)]:min-h-9 [@media(pointer:coarse)]:static [@media(pointer:coarse)]:mb-2 [@media(pointer:coarse)]:ml-auto [@media(pointer:coarse)]:mr-2.5 [@media(pointer:coarse)]:block [@media(pointer:coarse)]:min-h-9 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100">
                                {tr('projects.resolve')}
                            </button>
                        </div>
                        </Fragment>
                    );
                })}
            </div>
        </div>
    );
}
