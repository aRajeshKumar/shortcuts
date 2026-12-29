import { describe, expect, it, vi } from 'vitest';
import { steerQueuedMessage } from '../../../src/react/api/chatUpdates';

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('steerQueuedMessage', () => {
    it('asks the server that owns the chat to steer the queued message', async () => {
        const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json({}));
        await steerQueuedMessage('chat-1', 'queued-7', { apiBase: 'https://m.test/api', fetch });
        const [url, init] = fetch.mock.calls[0];
        expect(String(url)).toBe('https://m.test/rpc/coc.v1.ChatService/UpdateMessage');
        const raw = init?.body;
        const body = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array));
        expect(body).toEqual({
            message: { id: 'queued-7', chatId: 'chat-1' },
            updateMask: 'steer',
        });
    });

    it('rejects with the server\'s reason when the turn does not take it', async () => {
        const fetch = vi.fn(async () => json({ code: 'failed_precondition', message: 'It still waits.' }, 400));
        await expect(steerQueuedMessage('chat-1', 'queued-7', { apiBase: '/api', fetch })).rejects.toThrow('It still waits.');
    });
});
