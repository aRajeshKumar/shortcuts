import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    DASHBOARD_CONFIG_UPDATED_EVENT,
    _resetRuntimeConfig,
    applyRuntimeConfigPatch,
    isBrowserOutsideSitesEnabled,
    isCronEnabled,
    loadRuntimeConfig,
} from '../../../src/react/utils/config';
import { followRuntimeConfig } from '../../../src/react/utils/followRuntimeConfig';
import { emitServerChange, emitServerConnected } from '../../helpers/server-changes';

type Answer = { features: Record<string, unknown>; startedAt?: string } | Error;

/** A server whose runtime config reads answer in turn: queued answers first, then `now`. */
function fakeServer(now: Answer) {
    const pending: Array<(answer: Answer) => void> = [];
    let hold = false;
    const server = {
        now,
        reads: 0,
        /** Later reads wait until {@link answer} is called for them. */
        holdReads() { hold = true; },
        /** Answer the waiting read at `index` (0 = the oldest). */
        answer(answer: Answer, index = 0) { pending.splice(index, 1)[0](answer); },
    };
    const respond = (answer: Answer) => (answer instanceof Error
        ? { ok: false, status: 503 }
        : { ok: true, status: 200, json: async () => ({ revision: 1, ...answer }) }) as unknown as Response;
    vi.stubGlobal('fetch', vi.fn(async () => {
        server.reads++;
        if (!hold) return respond(server.now);
        return new Promise<Response>(resolve => pending.push(answer => resolve(respond(answer))));
    }));
    return server;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

let events: number;
const count = () => { events++; };
let stop: () => void;

beforeEach(() => {
    (window as any).__DASHBOARD_CONFIG__ = { apiBasePath: '/api', wsPath: '/ws' };
    events = 0;
    window.addEventListener(DASHBOARD_CONFIG_UPDATED_EVENT, count);
});

afterEach(() => {
    stop?.();
    window.removeEventListener(DASHBOARD_CONFIG_UPDATED_EVENT, count);
    _resetRuntimeConfig();
    vi.unstubAllGlobals();
    delete (window as any).__DASHBOARD_CONFIG__;
});

async function start(server: ReturnType<typeof fakeServer>) {
    await loadRuntimeConfig();
    stop = followRuntimeConfig();
    server.reads = 0;
}

describe('followRuntimeConfig', () => {
    it('announces a setting changed elsewhere once, after its config signal', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: false } });
        await start(server);
        expect(isBrowserOutsideSitesEnabled()).toBe(false);

        server.now = { features: { browserOutsideSitesEnabled: true } };
        emitServerChange('config', [], [], '');
        await settle();

        expect(server.reads).toBe(1);
        expect(isBrowserOutsideSitesEnabled()).toBe(true);
        expect(events).toBe(1);
    });

    it('reads again after a reconnect, and announces nothing when nothing changed', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: true } });
        await start(server);

        emitServerConnected('');
        emitServerChange('config', [], [], '');
        await settle();

        expect(server.reads).toBe(2);
        expect(isBrowserOutsideSitesEnabled()).toBe(true);
        expect(events).toBe(0);
    });

    it('ignores signals of other servers', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: false } });
        await start(server);

        emitServerChange('config', [], [], 'https://other.test');
        emitServerConnected('https://other.test');
        await settle();

        expect(server.reads).toBe(0);
    });

    it('keeps the old values when the read fails', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: true } });
        await start(server);

        server.now = new Error('down');
        emitServerChange('config', [], [], '');
        await settle();

        expect(server.reads).toBe(1);
        expect(isBrowserOutsideSitesEnabled()).toBe(true);
        expect(events).toBe(0);
    });

    it('does not let an older read that ends late undo a save on this page', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: false } });
        await start(server);
        server.holdReads();

        emitServerChange('config', [], [], '');
        await settle();
        applyRuntimeConfigPatch({ browserOutsideSitesEnabled: true });
        expect(events).toBe(1);

        // The read began before the save and answers the old value.
        server.answer({ features: { browserOutsideSitesEnabled: false } });
        await settle();
        expect(isBrowserOutsideSitesEnabled()).toBe(true);

        // It reads once more, and the server now has the saved value: nothing new to announce.
        expect(server.reads).toBe(2);
        server.answer({ features: { browserOutsideSitesEnabled: true } });
        await settle();
        expect(isBrowserOutsideSitesEnabled()).toBe(true);
        expect(events).toBe(1);
    });

    it('does not let an older read that ends late undo a newer read', async () => {
        const server = fakeServer({ features: { browserOutsideSitesEnabled: false } });
        await start(server);
        server.holdReads();

        emitServerChange('config', [], [], '');
        await settle();
        emitServerChange('config', [], [], '');
        await settle();
        expect(server.reads).toBe(2);

        // The newer read answers first (switched on), then the older one (still off).
        server.answer({ features: { browserOutsideSitesEnabled: true } }, 1);
        await settle();
        server.answer({ features: { browserOutsideSitesEnabled: false } }, 0);
        await settle();

        expect(isBrowserOutsideSitesEnabled()).toBe(true);
        expect(events).toBe(1);
    });

    it('keeps settings that need a restart as they are until the server restarted', async () => {
        const server = fakeServer({ features: { cronEnabled: false, browserOutsideSitesEnabled: false }, startedAt: '100.0' });
        await start(server);

        server.now = { features: { cronEnabled: true, browserOutsideSitesEnabled: false }, startedAt: '100.0' };
        emitServerChange('config', [], [], '');
        await settle();
        expect(isCronEnabled()).toBe(false);
        expect(events).toBe(0);

        server.now = { features: { cronEnabled: true, browserOutsideSitesEnabled: false }, startedAt: '200.0' };
        emitServerConnected('');
        await settle();
        expect(isCronEnabled()).toBe(true);
        expect(events).toBe(1);
    });
});
