import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { QuitGuard, type QuitGuardOptions } from '../src/quit-guard';

const child = (ended: Partial<ChildProcess> = {}) =>
    ({ exitCode: null, signalCode: null, ...ended }) as ChildProcess;

function fixture(running = 0, server: ReturnType<QuitGuardOptions['server']> = {
    started: true, url: 'http://127.0.0.1:49152', child: child(),
}) {
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ queue: { stats: running ? { running } : {} } }));
    const confirm = vi.fn(async (_running: number | undefined) => true);
    const retry = vi.fn();
    return { fetchFn, confirm, retry, guard: new QuitGuard({ server: () => server, confirm, fetchFn }) };
}

const settled = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => vi.restoreAllMocks());

describe('QuitGuard', () => {
    it.each([
        ['no server', null],
        ['an attached server', { started: false, url: 'http://127.0.0.1:4000' }],
        ['a server that is restarting', { started: true, url: 'http://127.0.0.1:4000' }],
        ['a server that exited', { started: true, url: 'http://127.0.0.1:4000', child: child({ exitCode: 1 }) }],
        ['a server that was killed', { started: true, url: 'http://127.0.0.1:4000', child: child({ signalCode: 'SIGKILL' }) }],
    ])('quits at once with %s', (_name, server) => {
        const { guard, retry, fetchFn } = fixture(1, server);
        expect(guard.mayQuit(retry)).toBe(true);
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('goes on without a question when nothing runs', async () => {
        const { guard, retry, confirm } = fixture();
        expect(guard.mayQuit(retry)).toBe(false);
        await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
        expect(confirm).not.toHaveBeenCalled();
        expect(guard.mayQuit(retry)).toBe(true);
    });

    it('counts every workspace and goes on when the user agrees', async () => {
        const { guard, retry, confirm, fetchFn } = fixture(2);
        expect(guard.mayQuit(retry)).toBe(false);
        await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
        expect(confirm).toHaveBeenCalledExactlyOnceWith(2);
        expect(fetchFn.mock.calls[0][1]?.body).toBe(JSON.stringify({ statsOnly: true }));
    });

    it('stays open when the user cancels, and asks again next time', async () => {
        const { guard, retry, confirm } = fixture(1);
        confirm.mockResolvedValue(false);
        for (const times of [1, 2]) {
            expect(guard.mayQuit(retry)).toBe(false);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(times));
            await settled();
        }
        expect(retry).not.toHaveBeenCalled();
    });

    it('asks once while the question is open', async () => {
        const { guard, retry, confirm } = fixture(1);
        let answer!: (quit: boolean) => void;
        confirm.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        expect(guard.mayQuit(retry)).toBe(false);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
        expect(guard.mayQuit(retry)).toBe(false);
        answer(true);
        await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
        expect(confirm).toHaveBeenCalledOnce();
    });

    it.each(['network', 'http', 'malformed'])('asks without a count after a %s failure', async failure => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { guard, retry, confirm, fetchFn } = fixture();
        if (failure === 'network') fetchFn.mockRejectedValue(new Error('Connection refused'));
        if (failure === 'http') fetchFn.mockResolvedValue(new Response('unavailable', { status: 503 }));
        if (failure === 'malformed') fetchFn.mockResolvedValue(Response.json({}));
        expect(guard.mayQuit(retry)).toBe(false);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledExactlyOnceWith(undefined));
    });

    it('stays open and can ask again when the question cannot be shown', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { guard, retry, confirm } = fixture(1);
        confirm.mockRejectedValueOnce(new Error('No display'));
        guard.mayQuit(retry);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
        await settled();
        expect(retry).not.toHaveBeenCalled();
        guard.mayQuit(retry);
        await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
    });

    it('an approval lets only the next quit pass', () => {
        const { guard, retry } = fixture(1);
        guard.approve();
        expect(guard.mayQuit(retry)).toBe(true);
        expect(guard.mayQuit(retry)).toBe(false);
    });
});
