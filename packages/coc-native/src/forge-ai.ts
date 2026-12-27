/**
 * How long one agent turn took, as stored for the admin stats view.
 */

// ============================================================================
// Turn performance
// ============================================================================

/** Terminal status of the turn an event describes. */
export type TurnPerformanceStatus = 'completed' | 'errored' | 'cancelled';

/**
 * A raw per-turn performance metric event: one row of the `turn_performance`
 * table. Timestamps are ISO 8601 UTC strings; missing data is `null`, never 0.
 */
export interface TurnPerformanceEvent {
    /** Idempotency key: `${processId}:${turnIndex}`. */
    id: string;
    processId: string;
    /** 0-based assistant turn index within the process; 0 = new session. */
    turnIndex: number;
    workspaceId: string | null;
    provider: string | null;
    model: string | null;
    effortTier: string | null;
    /** `ask` | `autopilot`. */
    mode: string | null;
    /** Process kind: `chat` | `ralph` | `workflow` | `subagent` | `cron` | ... */
    kind: string | null;
    enqueuedAt: string | null;
    startedAt: string;
    /** null when the turn produced no output. */
    firstOutputAt: string | null;
    endedAt: string;
    /** firstOutputAt - startedAt; null when no output. */
    ttftMs: number | null;
    /** startedAt - enqueuedAt; null when enqueuedAt is unknown. */
    queueWaitMs: number | null;
    /** endedAt - firstOutputAt; null when no output. */
    generationMs: number | null;
    /** endedAt - startedAt. */
    wallMs: number;
    inputTokens: number | null;
    /** null when the provider reported no token usage. */
    outputTokens: number | null;
    totalTokens: number | null;
    /** outputTokens / (generationMs / 1000); null when unknown or generationMs <= 0. */
    tpsGeneration: number | null;
    /** outputTokens / (wallMs / 1000); null when unknown or wallMs <= 0. */
    tpsWall: number | null;
    status: TurnPerformanceStatus;
}
