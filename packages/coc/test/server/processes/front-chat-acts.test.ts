import { describe, expect, it, vi } from 'vitest';
import { chatActsFrontRegistration, type FrontChatActDeps } from '../../../src/server/processes/front-chat-acts';

function setup() {
    const cancel = vi.fn(async () => ({ cancelled: true, status: 'running', restoredMessages: ['first'] }));
    const chatActs = { chatSettings: { cancel } } as unknown as FrontChatActDeps['chatActs'];
    const queries = chatActsFrontRegistration({ store: {} as FrontChatActDeps['store'], chatActs, queueLink: undefined }).queries!;
    return { cancel, act: (args?: unknown) => queries['chat-act']({ chatId: 'queue_a', act: 'stop', args }) };
}

describe("coc-server's stop of a chat", () => {
    it('keeps the waiting messages only when StopChat asked with keep_queued', async () => {
        const { cancel, act } = setup();
        await act({ keepWaiting: true });
        await act(undefined);
        await act({ keepWaiting: 'yes' });
        expect(cancel.mock.calls).toEqual([['queue_a', { keepWaiting: true }], ['queue_a', undefined], ['queue_a', undefined]]);
        expect(await act(null)).toEqual({ done: { cancelled: true, status: 'running', restoredMessages: ['first'] } });
    });
});
