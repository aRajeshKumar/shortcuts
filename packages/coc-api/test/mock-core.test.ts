import { describe, expect, it } from 'vitest';
import { mockPage, typescriptMockCore } from '../src/mock/mock-core';

describe('mock API core', () => {
    it('routes follow-ups around queued and running work', () => {
        const facts = {
            hasQueue: true, compactionPending: false, taskExists: true, taskRunning: false, taskQueued: false,
            processLive: false, changesMode: false, browserDemo: false, canSteer: true, immediate: false,
            plainWhileIdle: false, review: false, waitingInput: false,
        };
        expect(typescriptMockCore.routeFollowUp({ ...facts, hasQueue: false })).toBe('direct');
        expect(typescriptMockCore.routeFollowUp({ ...facts, compactionPending: true })).toBe('buffer');
        expect(typescriptMockCore.routeFollowUp({ ...facts, taskRunning: true, immediate: true })).toBe('steer');
        expect(typescriptMockCore.routeFollowUp({ ...facts, taskRunning: true, changesMode: true })).toBe('buffer');
        expect(typescriptMockCore.routeFollowUp(facts)).toBe('enqueue');
    });

    it('enforces server and repository sandbox capacity', () => {
        expect(typescriptMockCore.sandboxAdmission([], 2, ['a'], [1])).toEqual({ kind: 'admit' });
        expect(typescriptMockCore.sandboxAdmission([['a']], 1, ['b'], [1])).toEqual({ kind: 'server-full' });
        expect(typescriptMockCore.sandboxAdmission([['a']], 2, ['b', 'a'], [1, 1])).toEqual({ kind: 'repo-full', index: 1 });
    });

    it('pages through a list exactly once and refuses bad tokens', () => {
        const items = Array.from({ length: 11 }, (_, i) => i);
        const seen: number[] = [];
        let token = '';
        do {
            const page = mockPage(typescriptMockCore, items, token, 4);
            seen.push(...page.items);
            token = page.next;
        } while (token);
        expect(seen).toEqual(items);
        expect(() => mockPage(typescriptMockCore, items, '-3', 4)).toThrow(/bad page_token/);
    });
});
