/**
 * What the chat bridges save and remember: request receipts, the notice ledger,
 * the Teams connection history, and images waiting for their instructions.
 *
 * Synchronous; behavior and file formats are pinned by
 * `rust/core/tests/messaging_state.rs`. Callers own the paths, and the receipts
 * and ledger rows they read: they change a row, then save the whole list.
 */

import type { MessagingPlatform } from './connector';
import type { InboundImage } from './inbound-image-download';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { type NativeDatabase, nativeDatabaseHandle, withSqliteError } from './sqlite';

const EXPORTS = [
    'readWhatsAppReceipts', 'NativeTeamsAttempts', 'readJobNoticeLedger', 'jobNoticesToKeep', 'desktopResultLabel',
    'pendingImageRules', 'NativePendingImages',
] as const;

type NativeStateAddon = Pick<typeof Bindings, typeof EXPORTS[number]>;

let checked: unknown;

function native(): NativeStateAddon {
    const addon = loadNativeAddon() as unknown;
    if (addon !== checked) {
        const candidate = addon as NativeStateAddon | null;
        if (!candidate || !EXPORTS.every(name => typeof candidate[name] === 'function')) {
            throw new NativeAddonLoadError(
                `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the messaging state capability.\n` +
                    'The binary predates it — rebuild it with `npm run build:native -w packages/coc-native`.',
            );
        }
        checked = addon;
    }
    return addon as NativeStateAddon;
}

/** One WhatsApp request and the chat it is bound to. */
export interface WhatsAppReceipt {
    groupJid: string;
    workspaceId: string;
    processId: string;
    taskId: string;
    inboundId: string;
    outboundIds: string[];
    nextPart: number;
    status: 'queued' | 'sending' | 'delivered';
    admissionPending?: true;
    answerHash?: string;
    header?: string;
    /** Relayed ask_user question message ids, so late quote-replies are recognized. */
    questionIds?: string[];
    /** Captionless media and instruction-request IDs that quote this turn. */
    sourceMessageIds?: string[];
    releaseState?: 'releasing' | 'released';
    /**
     * A completion notice for a handed-off job (`inboundId` is the notice's own
     * message id). A quote-reply continues the job without changing the
     * selected repo/topic.
     */
    notice?: boolean;
}

/** A workspace's saved receipts; none without a file. Throws when any is malformed. */
export function readWhatsAppReceipts(file: string, workspaceId: string): WhatsAppReceipt[] {
    return JSON.parse(native().readWhatsAppReceipts(file, workspaceId)) as WhatsAppReceipt[];
}

export type TeamsAttemptStage = 'started' | 'authenticating' | 'resolving' | 'starting-polling' | 'connected';
export type TeamsAttemptResult = 'disconnected' | 'superseded' | 'failed' | 'interrupted';
export type TeamsFailureCategory = 'configuration' | 'authentication' | 'resolution' | 'polling' | 'unknown';
export type TeamsEventType = 'poll-failed' | 'inbound-observed' | 'inbound-skipped'
    | 'dispatch-command' | 'dispatch-queued' | 'dispatch-follow-up' | 'dispatch-failed'
    | 'reply-attempt' | 'reply-accepted' | 'reply-rejected';
export type TeamsSkipReason = 'initial' | 'unchanged' | 'own' | 'empty' | 'bot';
export type TeamsActivityFailureCategory = 'polling' | 'dispatch' | 'send';

export interface TeamsAttemptEvent {
    at: string;
    type: TeamsEventType;
    category?: TeamsSkipReason | TeamsActivityFailureCategory;
}

export interface TeamsAttempt {
    id: string;
    startedAt: string;
    phases: Array<{ stage: TeamsAttemptStage; at: string }>;
    endedAt?: string;
    result?: TeamsAttemptResult;
    failureCategory?: TeamsFailureCategory;
    stage: TeamsAttemptStage;
    events: TeamsAttemptEvent[];
    totals: Record<string, number>;
    pollSuccessCount: number;
    lastPollSuccessAt?: string;
    lastSendSuccessAt?: string;
    pollDegraded: boolean;
    sendDegraded: boolean;
    degraded: boolean;
}

/**
 * The machine's history of Teams bridge connections, newest first, in the
 * `documents` table. It holds fixed names, counts and times, never message
 * content. Changes apply only to the attempt that is live.
 */
export class TeamsAttemptStore {
    private readonly attempts: Bindings.NativeTeamsAttempts;

    constructor(db: NativeDatabase, private readonly now: () => Date = () => new Date()) {
        this.attempts = withSqliteError(() =>
            new (native().NativeTeamsAttempts)(nativeDatabaseHandle(db), now().getTime()));
    }

    list(): TeamsAttempt[] {
        return JSON.parse(this.run(now => this.attempts.list(now))) as TeamsAttempt[];
    }

    /** Opens an attempt, superseding the live one, and returns its id. */
    start(): string { return this.run(now => this.attempts.start(now)); }

    phase(id: string, stage: Exclude<TeamsAttemptStage, 'started'>): void {
        this.run(now => this.attempts.phase(id, stage, now));
    }

    finish(id: string, result: TeamsAttemptResult, category?: TeamsFailureCategory): void {
        this.run(now => this.attempts.finish(id, result, category, now));
    }

    poll(id: string, outcome: 'success' | 'failure'): void {
        this.run(now => this.attempts.poll(id, outcome === 'success', now));
    }

    send(id: string, outcome: 'accepted' | 'rejected'): void {
        this.run(now => this.attempts.send(id, outcome === 'accepted', now));
    }

    event(id: string, type: TeamsEventType, reason?: TeamsSkipReason): void {
        this.run(now => this.attempts.event(id, type, reason, now));
    }

    private run<T>(operation: (now: number) => T): T {
        return withSqliteError(() => operation(this.now().getTime()));
    }
}

/**
 * A workspace's notice ledger rows. Without `file`, imports the Teams rows of
 * `archivedFile` into it once. Throws when any row is malformed.
 */
export function readJobNoticeLedger<Row>(file: string, archivedFile: string, workspaceId: string): Row[] {
    return JSON.parse(native().readJobNoticeLedger(file, archivedFile, workspaceId)) as Row[];
}

/** The rows that stay when one is added at `now`: the newest within retention. */
export function jobNoticesToKeep<Row extends { createdAt: string }>(rows: readonly Row[], now: number): Row[] {
    return native().jobNoticesToKeep(rows.map(row => Date.parse(row.createdAt)), now).map(index => rows[index]);
}

/** How a Teams desktop result part names its receipt. */
export function desktopResultLabel(receipt: string): string {
    return native().desktopResultLabel(receipt);
}

// ============================================================================
// Images waiting for instructions
// ============================================================================

// Rust applies these limits (`pendingImageRules`); a boundary test keeps them equal.
/** Matches the chat image limit; an intended batch is never truncated. */
export const MAX_MESSAGING_IMAGES = 5;
export const PENDING_IMAGE_TTL_MS = 30 * 60_000;
export const MAX_PENDING_IMAGE_CONTEXTS = 256;

export interface PendingImageContext {
    platform: MessagingPlatform;
    conversationId: string;
    threadId?: string;
    senderId: string;
}

/** Resolved routing identity, not display names or the instructions' mode. */
export interface PendingImageScope extends PendingImageContext {
    workspaceId: string;
    chatId: string | null;
}

export type PendingImagesErrorCode = 'expired' | 'binding-changed' | 'batch-limit' | 'capacity' | 'identity' | 'cancelled';

export class PendingImagesError extends Error {
    constructor(readonly code: PendingImagesErrorCode) {
        super(native().pendingImageRules().refusals.find(refusal => refusal.code === code)?.message);
        this.name = 'PendingImagesError';
    }
}

const nativeContext = ({ platform, conversationId, threadId, senderId }: PendingImageContext) =>
    ({ platform, conversationId, threadId, senderId });
const nativeTarget = ({ workspaceId, chatId }: PendingImageScope) => ({ workspaceId, chatId: chatId ?? undefined });

/**
 * One connection's admitted images that came without instructions, in memory
 * only. The images are lazy descriptors: download and storage happen when
 * they are dispatched.
 */
export class PendingImages {
    private readonly pending = new (native().NativePendingImages)();
    private readonly images = new Map<number, InboundImage[]>();

    /** Caller must apply platform admission before retaining a captionless message. */
    add(scope: PendingImageScope, messageId: string, images: readonly InboundImage[]): { duplicate: boolean } {
        const { batch } = this.settle(this.pending.add(nativeContext(scope), nativeTarget(scope), messageId, images.length, Date.now()));
        if (batch === undefined) return { duplicate: true };
        this.images.set(batch, [...(this.images.get(batch) ?? []), ...images]);
        return { duplicate: false };
    }

    /** Non-consuming probe for instruction routing; control commands must not call take. */
    has(context: PendingImageContext): boolean {
        return this.settle(this.pending.has(nativeContext(context))).count > 0;
    }

    /** Count a current binding without consuming; take reports stale/expired batches. */
    count(scope: PendingImageScope): number {
        return this.settle(this.pending.count(nativeContext(scope), nativeTarget(scope), Date.now())).count;
    }

    /** Transfers descriptor ownership once; invalid bindings and expiry reject the whole turn. */
    take(scope: PendingImageScope): InboundImage[] | undefined {
        const { batch } = this.settle(this.pending.take(nativeContext(scope), nativeTarget(scope), Date.now()));
        if (batch === undefined) return undefined;
        const images = this.images.get(batch);
        this.images.delete(batch);
        return images;
    }

    /** Invoke on explicit selection changes, including selecting the same repo/topic. */
    discard(context: PendingImageContext): void {
        this.settle(this.pending.discard(nativeContext(context)));
    }

    /**
     * Clear all pending senders in a conversation thread on explicit repo/topic/create changes
     * (including selecting the same target).
     */
    discardConversation({ platform, conversationId, threadId }: Omit<PendingImageContext, 'senderId'>): void {
        this.settle(this.pending.discardConversation(platform, conversationId, threadId));
    }

    /** Connector shutdown drops descriptors; reconnect/restart requires resending images. */
    dispose(): void {
        this.pending.dispose();
        this.images.clear();
    }

    private settle(outcome: Bindings.NativePendingImageOutcome): Bindings.NativePendingImageOutcome {
        for (const batch of outcome.ended) this.images.delete(batch);
        if (outcome.refusal !== undefined) throw new PendingImagesError(outcome.refusal as PendingImagesErrorCode);
        return outcome;
    }
}
