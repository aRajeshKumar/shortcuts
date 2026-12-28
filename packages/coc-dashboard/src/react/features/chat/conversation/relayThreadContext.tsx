/**
 * What a relay row's thread chip can learn from the view it sits in. A project view knows its threads: it names a
 * chip whose message did not carry the thread's title, and opens the thread in its side panel on click instead of
 * leaving the project. Elsewhere there is no provider and the chip only follows its link, when it has one.
 */

import { createContext, useContext } from 'react';
import type { StageInput } from '../../projects-shell/projectsModel';

/** A chip's thread: its chat id and/or its link (a result names its thread only by link). */
export interface RelayThreadRef {
    chatId?: string;
    /** Project sandbox link id, distinct from the host's eventual chat id. */
    threadId?: string;
    href?: string;
}

export interface RelayThreadPullRequest {
    name: string;
    url: string;
    state?: string;
}

/** Where a thread's open ask_user questions are read and answered. */
export interface RelayThreadQuestions {
    /** The thread's chat id on the server that runs it. */
    chatId: string;
    /** Its workspace on that server. */
    workspaceId: string;
    /** Clone ref routing calls to that server (see useCocClient); its workspace id when local. */
    route: string;
    /** Open questions as the view's latest thread listing counts them; a change re-reads the card. */
    open: number;
}

/** A thread as the view's Threads list shows it. */
export interface ListedThread extends StageInput {
    resolved?: boolean;
    /** Its status line: what it is doing now, or the start of its latest reply. */
    subtitle: string;
    /** Set for a sandbox thread that opened any. */
    pullRequests?: Array<{ url: string; state?: 'open' | 'draft' | 'merged' | 'closed' }>;
    /** Repo workspaces a chat's own pull requests are recorded under; unset for a sandbox thread. */
    prWorkspaceIds?: readonly string[];
}

export interface RelayThreadHost {
    /** The thread as the view lists it, for the card a link to it opens. */
    listedThread?(chatId: string): ListedThread | undefined;
    /** The thread's title, when the view lists that thread. */
    titleFor(thread: RelayThreadRef): string | undefined;
    /** Opens the thread in the view's side panel; false when the view can't (the chip then follows its link). */
    open(thread: RelayThreadRef): boolean;
    /** The thread's questions source, when the view lists that thread. */
    questionsFor?(thread: RelayThreadRef): RelayThreadQuestions | undefined;
    /** The current group from the view's thread listing, when it lists the thread. */
    groupFor?(thread: RelayThreadRef): 'needsYou' | 'done' | 'working' | undefined;
    /** The current PR state from the view's thread listing, when it lists the thread. */
    pullRequestsFor?(thread: RelayThreadRef): RelayThreadPullRequest[] | undefined;
}

const RelayThreadContext = createContext<RelayThreadHost | null>(null);

export const RelayThreadProvider = RelayThreadContext.Provider;

export function useRelayThreadHost(): RelayThreadHost | null {
    return useContext(RelayThreadContext);
}
