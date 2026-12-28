import { describe, expect, it, vi } from 'vitest';
import { ALL_REMOTES, LOCAL_SERVER, repoReloads } from '../../../src/react/repos/repoReload';

/** A read per call that ends when the test says so. */
function fakeReads() {
    const reads: Array<{ trigger: string; keys: string[]; end: () => void }> = [];
    const read = vi.fn((trigger: string, keys: ReadonlySet<string>) => new Promise<void>(resolve => {
        reads.push({ trigger, keys: [...keys], end: resolve });
    }));
    return { reads, read };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('repoReloads', () => {
    it('reads servers side by side, one read at a time per server', async () => {
        const { reads, read } = fakeReads();
        const request = repoReloads(read);
        const arm = request('a', ['arm']);
        void request('b', [LOCAL_SERVER]);
        void request('c', ['arm']);
        await flush();
        expect(reads.map(r => r.keys)).toEqual([['arm'], [LOCAL_SERVER]]);

        // While arm's read runs, the local server reads again and arm queues one more read.
        void request('d', [LOCAL_SERVER]);
        void request('e', ['arm']);
        void request('f', ['arm']);
        reads[1].end();
        await flush();
        expect(reads.map(r => r.keys)).toEqual([['arm'], [LOCAL_SERVER], [LOCAL_SERVER]]);
        let armDone = false;
        void arm.then(() => { armDone = true; });
        reads[0].end();
        await flush();
        expect(armDone).toBe(true);
        expect(reads.map(r => r.keys)).toEqual([['arm'], [LOCAL_SERVER], [LOCAL_SERVER], ['arm']]);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it('resolves a request once the servers it named are read, not the others', async () => {
        const { reads, read } = fakeReads();
        const request = repoReloads(read);
        void request('a', ['arm']);
        const local = request('b', [LOCAL_SERVER]);
        await flush();
        let done = false;
        void local.then(() => { done = true; });
        reads[1].end();
        await flush();
        expect(done).toBe(true);
    });

    it('holds every remote read for a read of all remotes, and the local read not', async () => {
        const { reads, read } = fakeReads();
        const request = repoReloads(read);
        void request('a', ['arm']);
        await flush();
        void request('b', [ALL_REMOTES]);
        void request('c', [LOCAL_SERVER]);
        await flush();
        expect(reads.map(r => r.keys)).toEqual([['arm'], [LOCAL_SERVER]]);
        // A request for one remote joins the queued read of all of them.
        void request('d', ['mac']);
        reads[0].end();
        await flush();
        expect(reads.map(r => r.keys)).toEqual([['arm'], [LOCAL_SERVER], [ALL_REMOTES]]);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it('reads every named server in one read when asked together, and merges the triggers', async () => {
        const { reads, read } = fakeReads();
        const request = repoReloads(read, (first: string, next: string) => (first === 'list' ? next : first));
        void request('list', [LOCAL_SERVER, ALL_REMOTES], true);
        void request('status', ['arm']);
        await flush();
        expect(reads).toEqual([{ trigger: 'status', keys: [LOCAL_SERVER, ALL_REMOTES], end: expect.any(Function) }]);
    });
});
