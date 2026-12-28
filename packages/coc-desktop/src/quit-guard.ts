/** Electron-free "chats are still running" question before CoC quits. */
import type { ServerHandle } from './server-controller';
import { readQueueCounts } from './queue-counts';

/** How long quitting waits for the server's count before asking without one. */
const CHECK_LIMIT_MS = 3_000;

export interface QuitGuardOptions {
    server(): Pick<ServerHandle, 'started' | 'url' | 'child'> | null;
    /** Ask whether to quit; `running` is undefined when the count could not be read. */
    confirm(running: number | undefined): Promise<boolean>;
    fetchFn?: typeof fetch;
}

/**
 * Quitting ends the server CoC started, and the chats running on it. A quit is
 * held while the server is asked what runs, and goes on once nothing does or
 * the user agrees.
 */
export class QuitGuard {
    private approved = false;
    private asking = false;

    constructor(private readonly options: QuitGuardOptions) {}

    /** Let the next quit pass, because the user was asked or must not be. */
    approve(): void { this.approved = true; }

    /**
     * Whether the quit may go on now. If not, the caller stops it, and
     * `retry` starts it again once it may. An approval counts for one quit, so
     * one that something else stops is asked about again.
     */
    mayQuit(retry: () => void): boolean {
        if (this.approved) {
            this.approved = false;
            return true;
        }
        const server = this.options.server();
        // An attached server outlives CoC, and one that ended has no chats running.
        if (!server?.started || !server.child || server.child.exitCode !== null || server.child.signalCode !== null) {
            return true;
        }
        if (!this.asking) {
            this.asking = true;
            void this.ask(server.url)
                .catch(error => {
                    console.error('[coc-desktop] Could not ask before quitting:', error);
                    return false;
                })
                .then(agreed => {
                    this.asking = false;
                    if (!agreed) return;
                    this.approve();
                    retry();
                });
        }
        return false;
    }

    private async ask(url: string): Promise<boolean> {
        let running: number | undefined;
        try {
            // No repo filter: chats started from other computers run here too.
            running = (await readQueueCounts(url, AbortSignal.timeout(CHECK_LIMIT_MS), this.options.fetchFn))?.running;
        } catch (error) {
            console.error('[coc-desktop] Could not check running chats before quitting:', error);
        }
        return running === 0 || this.options.confirm(running);
    }
}
