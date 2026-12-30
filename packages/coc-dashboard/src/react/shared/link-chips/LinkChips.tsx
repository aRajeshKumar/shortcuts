/** Link chips — rich chat and pull request links in rendered markdown. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReposOptional } from '../../contexts/ReposContext';
import type { RepoData } from '../../repos/repoGrouping';
import { formatRelativeTime } from '../../utils/format';
import {
    chatChipInfo,
    isBareLink,
    parseChatLinkHref,
    parsePrLinkHref,
    prRepoLabel,
    prShortLabel,
    type ChatLinkRef,
    type PrChipState,
    type PrLinkRef,
} from './linkChipModel';
import {
    chatChipKey,
    findWorkspaceForPr,
    loadChatChip,
    loadChatLastReply,
    loadChatProgress,
    loadChatPrStates,
    loadListedPrStates,
    loadPrChip,
    prChipKey,
    useChatReachable,
    useLinkChip,
    LIVE_CHIP_TTL_MS,
    LINK_CHIP_TTL_MS,
    type ChatChipData,
    type LinkChipEntry,
    type PrChipData,
} from './linkChipData';
import { THREAD_STAGE_LABELS, itemStage, statusLine, type ThreadStage } from '../../features/projects-shell/projectsModel';
import { useRelayThreadHost, type ListedThread } from '../../features/chat/conversation/relayThreadContext';
import type { ChecklistProgress } from '../../api/chatReads';
import { HOVER_CARD_CLASS, HOVER_CLOSE_MS, HOVER_OPEN_MS, PR_STATE_COLORS, PrStateIcon, placeCard, type PrCardInfo } from './PrHoverCard';
import { LivePrCardContent } from './LivePrCard';
import { tr } from '../../../i18n';

export { PR_BADGE_COLORS, PR_STATE_COLORS, PrStateIcon } from './PrHoverCard';

type ChipRef = ChatLinkRef | PrLinkRef;

interface ChipPortal {
    key: string;
    anchor: HTMLAnchorElement;
    mount: HTMLElement;
    ref: ChipRef;
}

// ── Icons ────────────────────────────────────────────────────────────────────

const svgProps = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true } as const;

function BubbleIcon({ dots }: { dots?: boolean }) {
    return (
        <svg {...svgProps}>
            <path d="M2.5 8a5.5 5 0 1 1 2.6 4.3L2.5 13.5l.9-2.4A5 5 0 0 1 2.5 8z" />
            {dots && <g fill="currentColor" stroke="none"><circle cx="5.5" cy="8" r=".9" /><circle cx="8" cy="8" r=".9" /><circle cx="10.5" cy="8" r=".9" /></g>}
        </svg>
    );
}

function CheckCircleIcon() {
    return <svg {...svgProps}><circle cx="8" cy="8" r="6.2" /><path d="M5.3 8.2l1.8 1.8 3.6-3.8" /></svg>;
}

function SpinnerIcon() {
    return <svg {...svgProps} className="animate-spin"><path d="M8 1.8a6.2 6.2 0 1 1-6.2 6.2" /></svg>;
}

function EyeIcon() {
    return <svg {...svgProps}><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" /><circle cx="8" cy="8" r="1.8" /></svg>;
}

export function ChatStageIcon({ stage }: { stage: ThreadStage | null }) {
    if (stage === 'resolved') {return <CheckCircleIcon />;}
    if (stage === 'working') {return <SpinnerIcon />;}
    if (stage === 'waiting') {return <BubbleIcon dots />;}
    return <BubbleIcon />;
}

// ── Chip icons (portaled into each link) ─────────────────────────────────────

/** The linked chat: as the project around the link lists it, else read from its own server. */
function useLinkedChat(chatRef: ChatLinkRef, ttlMs = LINK_CHIP_TTL_MS): { listed?: ListedThread; reachable: boolean; entry: LinkChipEntry<ChatChipData> } {
    const listed = useRelayThreadHost()?.listedThread?.(chatRef.processId);
    const reachable = useChatReachable(chatRef);
    const entry = useLinkChip<ChatChipData>(!listed && reachable ? chatChipKey(chatRef) : null, () => loadChatChip(chatRef), ttlMs);
    return { listed, reachable, entry: listed || reachable ? entry : { status: 'error' } };
}

function ChatChip({ anchor, chatRef }: { anchor: HTMLAnchorElement; chatRef: ChatLinkRef }) {
    const { listed, entry } = useLinkedChat(chatRef);
    const stage = listed ? itemStage(listed) : entry.status === 'ready' ? entry.value.info.stage : null;
    useEffect(() => {
        anchor.dataset.linkChipState = stage ?? '';
    }, [anchor, stage]);
    return <ChatStageIcon stage={stage} />;
}

function PrChip({ anchor, prRef, repo }: { anchor: HTMLAnchorElement; prRef: PrLinkRef; repo: RepoData | null }) {
    const entry = useLinkChip<PrChipData>(repo ? prChipKey(prRef) : null, () => loadPrChip(prRef, repo as RepoData));
    const state = entry.status === 'ready' ? entry.value.state : null;
    useEffect(() => {
        anchor.classList.toggle('coc-link-chip-resolved', state === 'closed');
        anchor.dataset.linkChipState = state ?? '';
    }, [anchor, state]);
    return <span className={state ? PR_STATE_COLORS[state] : 'text-[#6e7781] dark:text-gh-ink-dark-soft'}><PrStateIcon state={state} /></span>;
}

// ── Hover cards ──────────────────────────────────────────────────────────────

/** "1 open", else "1 merged", else "1 closed": what is left to do comes first. */
function PrCountPart({ states }: { states: readonly (PrChipState | null)[] }) {
    const count = (...wanted: PrChipState[]) => states.filter(state => state && wanted.includes(state)).length;
    const [open, merged, closed] = [count('open', 'draft'), count('merged'), count('closed')];
    const state = open ? 'open' : merged ? 'merged' : 'closed';
    return (
        <span className="inline-flex items-center gap-1">
            <span className={PR_STATE_COLORS[state]}><PrStateIcon state={state} /></span>
            {open ? tr('shared.openOpen', { open }) : merged ? tr('shared.countMerged', { merged }) : tr('shared.countClosed', { closed })}
        </span>
    );
}

function ChatHoverCard({ chatRef, repos }: { chatRef: ChatLinkRef; repos: readonly RepoData[] }) {
    const { listed, reachable, entry } = useLinkedChat(chatRef, LIVE_CHIP_TTL_MS);
    const key = chatChipKey(chatRef);
    const chat = entry.status === 'ready' ? entry.value : null;
    const found = !!listed || !!chat;
    const steps = useLinkChip<ChecklistProgress | null>(found && reachable ? `chat-steps:${key}` : null, () => loadChatProgress(chatRef), LIVE_CHIP_TTL_MS);
    const live = chat?.process.status === 'running' ? statusLine(chat.process.metadata?.liveStatus?.text) : '';
    const reply = useLinkChip<string>(chat && !live ? `chat-reply:${key}` : null, () => loadChatLastReply(chatRef), LIVE_CHIP_TTL_MS);
    const listedPrs = listed?.pullRequests ?? [];
    const prWorkspaces = listed ? listed.prWorkspaceIds ?? [] : chat?.workspaceId ? [chat.workspaceId] : [];
    const prs = useLinkChip<(PrChipState | null)[]>(
        listedPrs.length ? `chat-prs:${key}:${listedPrs.map(pr => `${pr.url} ${pr.state}`).join()}` : prWorkspaces.length ? `chat-prs:${key}:${prWorkspaces.join()}` : null,
        () => (listedPrs.length ? loadListedPrStates(listedPrs, repos) : loadChatPrStates(chatRef, prWorkspaces, repos)),
    );
    if (!found) {return <span className="text-ink-faint">{entry.status === 'error' ? tr('shared.chatUnavailable') : tr('common.loading')}</span>;}
    // Until the states are read again, the listing's own ones.
    const prStates = (prs.status === 'ready' ? prs.value : listedPrs.map(pr => pr.state ?? 'open')).filter(state => state !== null);
    // A finished chat with an open PR is "Ready for review", as in the Projects Threads tab.
    const openPrs = prStates.filter(state => state === 'open' || state === 'draft').length;
    const stage = listed
        ? itemStage({ ...listed, pullRequests: prStates.map(state => ({ state })) })
        : chatChipInfo(chat!.process, openPrs).stage;
    const activityAt = listed ? listed.activityAt : chat!.info.activityAt;
    const progress = stage !== 'resolved' && steps.status === 'ready' ? steps.value : null;
    const line = stage === 'resolved' ? '' : listed ? listed.subtitle : live || (reply.status === 'ready' ? statusLine(reply.value.slice(0, 400)) : '');
    const parts: React.ReactNode[] = [
        <span key="stage" className="inline-flex items-center gap-1.5">
            <span className={stage === 'resolved' ? 'text-[#1a7f37] dark:text-success-dark' : 'text-[#2563c9] dark:text-[#7aa7f0]'}>{stage === 'review' ? <EyeIcon /> : <ChatStageIcon stage={stage} />}</span>
            {THREAD_STAGE_LABELS[stage]}
        </span>,
        progress && <span key="steps">{tr('shared.stepsDone', { done: progress.done, total: progress.total })}</span>,
        prStates.length > 0 && <PrCountPart key="prs" states={prStates} />,
        activityAt && <span key="age">{formatRelativeTime(activityAt)}</span>,
    ].filter(Boolean);
    return (
        <div className="max-w-[332px]" data-testid="link-chip-chat-card">
            <div className="flex items-center gap-1.5 whitespace-nowrap">
                {parts.flatMap((part, i) => (i === 0 ? [part] : [<span key={`sep-${i}`} aria-hidden="true">·</span>, part]))}
            </div>
            {line && <div className="mt-0.5 line-clamp-2 [overflow-wrap:anywhere]" data-testid="link-chip-chat-line">{line}</div>}
        </div>
    );
}

/** The hover card for a PR from its loaded link-chip entry. */
export function prChipCardInfo(prRef: PrLinkRef, entry: { status: string; value?: PrChipData } | null): PrCardInfo {
    const repoLabel = prRepoLabel(prRef);
    if (!entry) {return { repoLabel, message: tr('shared.thisRepositoryIsntAddedToCoC') };}
    if (entry.status === 'loading') {return { repoLabel, message: tr('common.loading') };}
    if (entry.status !== 'ready' || !entry.value) {return { repoLabel, message: tr('shared.statusUnavailable') };}
    const { pr, state, createdAt } = entry.value;
    const name = pr.author?.displayName;
    return {
        repoLabel, title: pr.title, state,
        ...(name ? { author: { name, ...(pr.author?.avatarUrl ? { avatarUrl: pr.author.avatarUrl } : {}) } } : {}),
        ...(createdAt ? { createdAt } : {}),
        ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}),
        ...(pr.diffStats ? { additions: pr.diffStats.additions, deletions: pr.diffStats.deletions, changedFiles: pr.diffStats.changedFiles } : {}),
    };
}

export function PrHoverCard({ prRef, repo }: { prRef: PrLinkRef; repo: RepoData | null }) {
    const entry = useLinkChip<PrChipData>(repo ? prChipKey(prRef) : null, () => loadPrChip(prRef, repo as RepoData));
    return <LivePrCardContent info={prChipCardInfo(prRef, repo ? entry : null)} repo={repo} number={prRef.number}
        merge={entry.status === 'ready' ? entry.value.merge : undefined} />;
}

interface HoverState {
    portal: ChipPortal;
    top: number;
    left: number;
    above: boolean;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

function classify(anchor: HTMLAnchorElement): ChipRef | null {
    const href = anchor.getAttribute('href');
    return parseChatLinkHref(href) ?? parsePrLinkHref(href);
}

/** Upgrades chat and PR links inside `containerRef` after each `html` change. */
export function useLinkChips(containerRef: React.RefObject<HTMLElement | null>, html: string, enabled = true): React.ReactNode {
    const repos = useReposOptional()?.repos ?? EMPTY_REPOS;
    const [portals, setPortals] = useState<ChipPortal[]>([]);
    const [hover, setHover] = useState<HoverState | null>(null);
    const openTimer = useRef<number | undefined>(undefined);
    const closeTimer = useRef<number | undefined>(undefined);

    useEffect(() => {
        const container = containerRef.current;
        if (!container || !enabled) {
            setPortals([]);
            return undefined;
        }
        const next: ChipPortal[] = [];
        container.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor, index) => {
            // A link wrapping an image or a code span stays as it is.
            if (anchor.querySelector('img, code, pre')) {return;}
            const ref = classify(anchor);
            if (!ref) {return;}
            if (ref.kind === 'pr' && isBareLink(anchor.textContent ?? '', anchor.getAttribute('href') ?? '')) {
                anchor.textContent = prShortLabel(ref);
            }
            // The PR card shows where the link goes, so skip the URL hint and native tooltip.
            if (ref.kind === 'pr') {
                anchor.setAttribute('data-hover-card', '');
                anchor.removeAttribute('title');
            }
            anchor.classList.add('coc-link-chip', ref.kind === 'pr' ? 'coc-link-chip-pr' : 'coc-link-chip-chat');
            const mount = document.createElement('span');
            mount.className = 'coc-link-chip-icon';
            anchor.prepend(mount);
            next.push({ key: `${index}:${anchor.getAttribute('href')}`, anchor, mount, ref });
        });
        setPortals(next);
        return () => {
            for (const { mount } of next) {mount.remove();}
        };
    }, [containerRef, html, enabled]);

    const clearTimers = useCallback(() => {
        window.clearTimeout(openTimer.current);
        window.clearTimeout(closeTimer.current);
    }, []);

    const scheduleClose = useCallback(() => {
        window.clearTimeout(openTimer.current);
        window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(() => setHover(null), HOVER_CLOSE_MS);
    }, []);

    useEffect(() => {
        if (portals.length === 0) {return undefined;}
        const cleanups = portals.map(portal => {
            const enter = () => {
                clearTimers();
                openTimer.current = window.setTimeout(() => setHover({ portal, ...placeCard(portal.anchor) }), HOVER_OPEN_MS);
            };
            portal.anchor.addEventListener('mouseenter', enter);
            portal.anchor.addEventListener('mouseleave', scheduleClose);
            portal.anchor.addEventListener('focus', enter);
            portal.anchor.addEventListener('blur', scheduleClose);
            return () => {
                portal.anchor.removeEventListener('mouseenter', enter);
                portal.anchor.removeEventListener('mouseleave', scheduleClose);
                portal.anchor.removeEventListener('focus', enter);
                portal.anchor.removeEventListener('blur', scheduleClose);
            };
        });
        return () => {
            cleanups.forEach(cleanup => cleanup());
            clearTimers();
            setHover(null);
        };
    }, [portals, clearTimers, scheduleClose]);

    useEffect(() => {
        if (!hover) {return undefined;}
        const close = () => setHover(null);
        window.addEventListener('scroll', close, true);
        return () => window.removeEventListener('scroll', close, true);
    }, [hover]);

    const prRepo = (ref: PrLinkRef) => findWorkspaceForPr(ref, repos);

    return (
        <>
            {portals.map(({ key, anchor, mount, ref }) => createPortal(
                ref.kind === 'chat'
                    ? <ChatChip key={key} anchor={anchor} chatRef={ref} />
                    : <PrChip key={key} anchor={anchor} prRef={ref} repo={prRepo(ref)} />,
                mount,
            ))}
            {hover && createPortal(
                <div
                    role="tooltip"
                    className={HOVER_CARD_CLASS}
                    style={{ top: hover.top, left: hover.left, ...(hover.above ? { transform: 'translateY(-100%)' } : {}) }}
                    onMouseEnter={clearTimers}
                    onMouseLeave={scheduleClose}
                >
                    {hover.portal.ref.kind === 'chat'
                        ? <ChatHoverCard chatRef={hover.portal.ref} repos={repos} />
                        : <PrHoverCard prRef={hover.portal.ref} repo={prRepo(hover.portal.ref)} />}
                </div>,
                document.body,
            )}
        </>
    );
}

const EMPTY_REPOS: RepoData[] = [];
