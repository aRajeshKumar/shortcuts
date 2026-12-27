/**
 * Requests the user makes from their own Teams chats: a Robot reaction on a
 * message, or a message that starts with `@coc`. Which ones count, and what is
 * written back.
 *
 * Synchronous; behavior is pinned by `rust/core/tests/teams_requests.rs`.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import type { TeamsIc3Account, TeamsIc3Chat, TeamsIc3Message } from './sdks';
import type { TrouterMessageUpdate } from './teams/trouter';

const EXPORTS = [
    'isTeamsCommandChat', 'isTeamsSourceMessageId', 'readTeamsRobotReaction', 'NativeTeamsReactionAdmission',
    'teamsOwnCommandRefusal', 'teamsOwnCommandPrompt', 'teamsOwnCommandReplyParts',
] as const;

type NativeRequestsAddon = Pick<typeof Bindings, typeof EXPORTS[number]>;

let checked: unknown;

function native(): NativeRequestsAddon {
    const addon = loadNativeAddon() as unknown;
    if (addon !== checked) {
        const candidate = addon as NativeRequestsAddon | null;
        if (!candidate || !EXPORTS.every(name => typeof candidate[name] === 'function')) {
            throw new NativeAddonLoadError(
                `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the Teams requests capability.\n` +
                    'The binary predates it — rebuild it with `npm run build:native -w packages/coc-native`.',
            );
        }
        checked = addon;
    }
    return addon as NativeRequestsAddon;
}

/** Whether CoC reads commands and reactions here: the user's notes to self, or a direct, group or meeting chat. */
export function isTeamsCommandChat(conversationId: unknown): conversationId is string {
    return typeof conversationId === 'string' && native().isTeamsCommandChat(conversationId);
}

/** Whether `id` can name a message in a request path. */
export function isTeamsSourceMessageId(id: unknown): id is string {
    return typeof id === 'string' && native().isTeamsSourceMessageId(id);
}

/** Everyone who has the Robot reaction on one message. */
export interface TeamsRobotReactionEvidence {
    conversationId: string;
    messageId: string;
    eventAt: number;
    robotUsers: readonly { mri: string; addedAt: number }[];
}

export type TeamsReactionEvidenceResult =
    | { kind: 'evidence'; evidence: TeamsRobotReactionEvidence }
    | { kind: 'ignored'; reason: 'unsupported-source' | 'invalid-event-time' | 'invalid-emotions' };

/** Reads a live message update; {@link createTeamsReactionAdmission} still decides whether it is a request. */
export function normalizeTeamsRobotReaction(update: TrouterMessageUpdate): TeamsReactionEvidenceResult {
    const { conversationId, messageId, eventTime, emotions } = update;
    if (typeof conversationId !== 'string' || typeof messageId !== 'string') {
        return { kind: 'ignored', reason: 'unsupported-source' };
    }
    const { ignored, eventAt, users } = native()
        .readTeamsRobotReaction(conversationId, messageId, JSON.stringify({ eventTime, emotions }));
    return ignored
        ? { kind: 'ignored', reason: ignored as Extract<TeamsReactionEvidenceResult, { kind: 'ignored' }>['reason'] }
        : { kind: 'evidence', evidence: { conversationId, messageId, eventAt, robotUsers: users } };
}

export type TeamsReactionAdmission =
    | { admitted: true; requestId: string; conversationId: string; messageId: string }
    | { admitted: false; reason: 'invalid-evidence' | 'stale' | 'absent' | 'duplicate' | 'out-of-order' | 'capacity' };

/** One per account and live connection. Reactions from before `startedAt` are never admitted. */
export function createTeamsReactionAdmission(
    account: { tenantId: string; userId: string }, startedAt: number,
): (evidence: TeamsRobotReactionEvidence, receivedAt?: number) => TeamsReactionAdmission {
    const admission = new (native().NativeTeamsReactionAdmission)(account.tenantId, account.userId, startedAt);
    return (evidence, receivedAt = Date.now()) => {
        const { requestId, refused } = admission.admit(JSON.stringify(evidence), receivedAt);
        return requestId
            ? { admitted: true, requestId, conversationId: evidence.conversationId, messageId: evidence.messageId }
            : { admitted: false, reason: refused as Extract<TeamsReactionAdmission, { admitted: false }>['reason'] };
    };
}

export type TeamsOwnCommandRefusal =
    'invalid-evidence' | 'unsupported-chat' | 'foreign-sender' | 'edited-or-deleted' | 'incomplete-body';

/** Why a message can't be the account's own command; `undefined` when its text may be read as one. */
export function teamsOwnCommandRefusal(
    account: TeamsIc3Account, chat: TeamsIc3Chat, message: TeamsIc3Message,
): TeamsOwnCommandRefusal | undefined {
    const reader = {
        tenantId: account.tenantId, userId: account.userId, chatId: chat.chatId, chatKind: chat.kind,
    };
    return (native().teamsOwnCommandRefusal(reader, JSON.stringify(message)) ?? undefined) as
        TeamsOwnCommandRefusal | undefined;
}

/** What a message asks CoC, read from its HTML when it has any; `undefined` unless it starts with `@coc`, quotations aside. */
export function teamsOwnCommandPrompt(text: string, html?: string): string | undefined {
    return native().teamsOwnCommandPrompt(text, html) ?? undefined;
}

/** The message a reply answers: quoted above it, or the reply goes in its thread. */
export interface TeamsReplyTarget {
    kind: 'quote' | 'thread';
    messageId: string;
    text: string;
    rootMessageId?: string;
}

/** An answer as bounded Teams HTML replies; throws `TypeError` for a message that can't be replied to. */
export function teamsOwnCommandReplyParts(replyTo: TeamsReplyTarget, requestId: string, answer: string): string[] {
    if (!['quote', 'thread'].includes(replyTo?.kind)
        || typeof replyTo.messageId !== 'string' || typeof replyTo.text !== 'string') {
        throw new TypeError('Teams mention replies require the original message ID and text');
    }
    return native().teamsOwnCommandReplyParts({
        quote: replyTo.kind === 'quote', messageId: replyTo.messageId,
        rootMessageId: replyTo.rootMessageId, text: replyTo.text,
    }, requestId, answer);
}
