/**
 * The logger that git service failures and warnings go to.
 */

// ── Logging ─────────────────────────────────────────────────────────────────

/**
 * Where git service failures are reported: `(category, message, error, level)`.
 * `level` is `'error'` unless a line says `'warn'` (submodule updates, git
 * ops store write retries).
 */
export type GitServiceLogger = (category: string, message: string, error?: Error, level?: 'error' | 'warn') => void;

let gitServiceLogger: GitServiceLogger | undefined;

/** Register (or with `undefined`, clear) the logger git service failures go to. */
export function setGitServiceLogger(next: GitServiceLogger | undefined): void {
    gitServiceLogger = next;
}

/** Report one line to the registered git logger, if any. */
export function logGitService(category: string, message: string, error?: Error, level: 'error' | 'warn' = 'error'): void {
    gitServiceLogger?.(category, message, error, level);
}
