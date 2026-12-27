/**
 * Small SQLite stores over the shared {@link NativeDatabase}, in Rust: generic
 * JSON records per workspace (`documents`) and one timing row per finished agent
 * turn (`turn_performance`).
 *
 * Everything is synchronous on the writer connection, so a `db.transaction`
 * around the calls stays atomic. Records cross as JSON text. Pinned by
 * `rust/core/tests/fixtures/storage_stores/golden.json`.
 */

import type { TurnPerformanceEvent, TurnPerformanceStatus } from './forge-ai';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { type NativeDatabase, nativeDatabaseHandle, withSqliteError } from './sqlite';

/** The exact addon slice the storage stores require. */
export interface NativeStorageStoresAddon {
    NativeDocumentsHandle: typeof Bindings.NativeDocumentsHandle;
    NativeTurnPerformanceHandle: typeof Bindings.NativeTurnPerformanceHandle;
    NativeToolInventoryHandle: typeof Bindings.NativeToolInventoryHandle;
    noteDocumentsWritten: typeof Bindings.noteDocumentsWritten;
}

const REQUIRED = [
    'NativeDocumentsHandle', 'NativeTurnPerformanceHandle', 'NativeToolInventoryHandle', 'noteDocumentsWritten',
] as const;

let cached: NativeStorageStoresAddon | undefined;

/** Throws {@link NativeAddonLoadError} for a missing, unloadable or capability-stale binary. */
export function loadNativeStorageStores(): NativeStorageStoresAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && REQUIRED.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeStorageStoresAddon);
    }
    const { binaryPath } = nativeAddonStatus();
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${binaryPath} loaded but does not export the storage stores capability.\n` +
            'The binary predates it — rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

// ============================================================================
// Documents
// ============================================================================

export const DOCUMENTS_TABLE = 'documents';

/**
 * Marks every cached `documents` listing stale. For code that writes the table
 * with raw SQL; writes through a {@link DocumentCollection} do it themselves.
 */
export function noteDocumentsWritten(): void {
    loadNativeStorageStores().noteDocumentsWritten();
}

/**
 * One collection of JSON records in the `documents` table, keyed by
 * workspace and id. Small app-state stores that are "a list of JSON records
 * per workspace" each name their own collection. A store that needs real
 * queries gets its own table; this one only does key lookups and
 * per-workspace listing.
 */
export class DocumentCollection<T> {
    private readonly handle: Bindings.NativeDocumentsHandle;

    public constructor(
        private readonly db: NativeDatabase,
        public readonly collection: string,
        private readonly now: () => number = Date.now,
    ) {
        const databaseHandle = nativeDatabaseHandle(db);
        this.handle = withSqliteError(() => new (loadNativeStorageStores().NativeDocumentsHandle)(databaseHandle, collection));
    }

    public get(workspaceId: string, id: string): T | undefined {
        const json = withSqliteError(() => this.handle.get(workspaceId, id));
        return json == null ? undefined : JSON.parse(json) as T;
    }

    /** Every record in the workspace, ordered by id. */
    public list(workspaceId: string): T[] {
        return JSON.parse(withSqliteError(() => this.handle.list(workspaceId))) as T[];
    }

    /**
     * Same as {@link list}, from memory when nothing in this process wrote the
     * `documents` table since the last read. For hot read paths (listed on every
     * request) whose records are only written by this server. Each call returns
     * fresh objects, so callers may change them.
     */
    public listCached(workspaceId: string): T[] {
        return JSON.parse(withSqliteError(() => this.handle.listCached(workspaceId))) as T[];
    }

    /** Same as {@link get}, from the {@link listCached} copy. */
    public getCached(workspaceId: string, id: string): T | undefined {
        const json = withSqliteError(() => this.handle.getCached(workspaceId, id));
        return json == null ? undefined : JSON.parse(json) as T;
    }

    /** Every workspace id that holds at least one record, sorted. */
    public listWorkspaceIds(): string[] {
        return withSqliteError(() => this.handle.listWorkspaceIds());
    }

    /** Every record id in the workspace, in order, without reading the records. */
    public listIds(workspaceId: string): string[] {
        return withSqliteError(() => this.handle.listIds(workspaceId));
    }

    public put(workspaceId: string, id: string, value: T): void {
        withSqliteError(() => this.handle.put(workspaceId, id, JSON.stringify(value), this.now()));
    }

    /** Returns whether a record was removed. */
    public delete(workspaceId: string, id: string): boolean {
        return withSqliteError(() => this.handle.delete(workspaceId, id));
    }

    /** Transactional read-modify-write. Returning `undefined` deletes the record. */
    public update(workspaceId: string, id: string, change: (current: T | undefined) => T | undefined): T | undefined {
        return this.transaction(() => {
            const next = change(this.get(workspaceId, id));
            if (next === undefined) this.delete(workspaceId, id);
            else this.put(workspaceId, id, next);
            return next;
        });
    }

    /** Delete records in every workspace last written before `cutoffMs`. Returns how many were removed. */
    public deleteOlderThan(cutoffMs: number): number {
        return withSqliteError(() => this.handle.deleteOlderThan(cutoffMs));
    }

    /** Run several writes atomically. */
    public transaction<R>(fn: () => R): R {
        return this.db.transaction(fn)();
    }
}

// ============================================================================
// Turn performance
// ============================================================================

export interface TurnPerformanceQuery {
    /** Restrict to events whose `startedAt` is within the last N days. */
    days?: number;
    /** Restrict to a single process (per-session view). */
    processId?: string;
    /** Restrict to `turnIndex = 0` — the "new session" TTFT question. */
    firstTurnOnly?: boolean;
    /** Restrict to these terminal statuses. */
    statuses?: TurnPerformanceStatus[];
    /** Reference "now" for the `days` window (epoch ms). Defaults to Date.now(). */
    now?: number;
}

function toPerformanceRow(event: TurnPerformanceEvent): Bindings.NativeTurnPerformanceRow {
    return {
        id: event.id,
        processId: event.processId,
        turnIndex: event.turnIndex,
        workspaceId: event.workspaceId ?? undefined,
        provider: event.provider ?? undefined,
        model: event.model ?? undefined,
        effortTier: event.effortTier ?? undefined,
        mode: event.mode ?? undefined,
        kind: event.kind ?? undefined,
        enqueuedAt: event.enqueuedAt ?? undefined,
        startedAt: event.startedAt,
        firstOutputAt: event.firstOutputAt ?? undefined,
        endedAt: event.endedAt,
        ttftMs: event.ttftMs ?? undefined,
        queueWaitMs: event.queueWaitMs ?? undefined,
        generationMs: event.generationMs ?? undefined,
        wallMs: event.wallMs,
        inputTokens: event.inputTokens ?? undefined,
        outputTokens: event.outputTokens ?? undefined,
        totalTokens: event.totalTokens ?? undefined,
        tpsGeneration: event.tpsGeneration ?? undefined,
        tpsWall: event.tpsWall ?? undefined,
        status: event.status,
    };
}

function toPerformanceEvent(row: Bindings.NativeTurnPerformanceRow): TurnPerformanceEvent {
    return {
        id: row.id,
        processId: row.processId,
        turnIndex: row.turnIndex,
        workspaceId: row.workspaceId ?? null,
        provider: row.provider ?? null,
        model: row.model ?? null,
        effortTier: row.effortTier ?? null,
        mode: row.mode ?? null,
        kind: row.kind ?? null,
        enqueuedAt: row.enqueuedAt ?? null,
        startedAt: row.startedAt,
        firstOutputAt: row.firstOutputAt ?? null,
        endedAt: row.endedAt,
        ttftMs: row.ttftMs ?? null,
        queueWaitMs: row.queueWaitMs ?? null,
        generationMs: row.generationMs ?? null,
        wallMs: row.wallMs,
        inputTokens: row.inputTokens ?? null,
        outputTokens: row.outputTokens ?? null,
        totalTokens: row.totalTokens ?? null,
        tpsGeneration: row.tpsGeneration ?? null,
        tpsWall: row.tpsWall ?? null,
        status: row.status as TurnPerformanceStatus,
    };
}

/**
 * One row per completed agent turn: TTFT/TPS timestamps and derived metrics.
 * Creates its table, so it works against databases that predate it.
 *
 * A metric write must never fail a turn: {@link record} reports a failure to
 * `onRecordError` instead of throwing. Without a database every method is a
 * safe no-op.
 */
export class TurnPerformanceStore {
    private readonly handle: Bindings.NativeTurnPerformanceHandle | undefined;

    public constructor(
        db?: NativeDatabase | null,
        private readonly onRecordError: (event: TurnPerformanceEvent, error: unknown) => void = () => {},
    ) {
        if (!db) return;
        const databaseHandle = nativeDatabaseHandle(db);
        this.handle = withSqliteError(() => new (loadNativeStorageStores().NativeTurnPerformanceHandle)(databaseHandle));
    }

    /** Whether a database handle is wired (false → every method no-ops). */
    public isEnabled(): boolean {
        return this.handle !== undefined;
    }

    /**
     * Upsert one turn event. Idempotent on `id` so a retried settlement
     * replaces rather than double-counts. Never throws. Returns whether a row
     * was written.
     */
    public record(event: TurnPerformanceEvent): boolean {
        const handle = this.handle;
        if (!handle) return false;
        try {
            withSqliteError(() => handle.record(toPerformanceRow(event)));
            return true;
        } catch (error) {
            this.onRecordError(event, error);
            return false;
        }
    }

    /** Raw events, newest first. Aggregation is `aggregateTurnPerformance`'s. */
    public queryEvents(query: TurnPerformanceQuery = {}): TurnPerformanceEvent[] {
        const handle = this.handle;
        if (!handle) return [];
        return withSqliteError(() => handle.query({
            days: query.days,
            processId: query.processId,
            firstTurnOnly: !!query.firstTurnOnly,
            statuses: query.statuses ?? [],
            nowMs: query.now ?? Date.now(),
        })).map(toPerformanceEvent);
    }

    /** Delete events whose `startedAt` is before the ISO cutoff. Returns the row count. */
    public pruneOlderThan(cutoffIso: string): number {
        const handle = this.handle;
        return handle ? withSqliteError(() => handle.pruneOlderThan(cutoffIso)) : 0;
    }

    /** Delete all events (used by data wiper / tests). */
    public deleteAll(): void {
        const handle = this.handle;
        if (handle) withSqliteError(() => handle.deleteAll());
    }
}
