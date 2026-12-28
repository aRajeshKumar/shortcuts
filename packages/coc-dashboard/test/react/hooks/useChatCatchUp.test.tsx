import React, { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('../../../src/react/api/rpc');
vi.unmock('../../../src/react/api/serverChanges');
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../../../src/react/api/chatReads', () => ({ chatReads: () => ({ get: record }) }));
import type { CocClient } from '../../../src/react/api/coc-client';
import { resetServerChanges } from '../../../src/react/api/serverChanges';
import { HIDDEN_WATCH_GRACE_MS } from '../../../src/react/api/pageWatch';
import { useChatCatchUp } from '../../../src/react/features/chat/hooks/useChatCatchUp';
import { fakeWatchStream, type FakeWatchStream } from '../../helpers/watch-stream';

const originalTime = '2026-01-01T00:00:00.000Z';
const newTime = '2026-01-01T00:01:00.000Z';
const shown = (lastEventAt = originalTime) => ({
    lastEventAt, endTime: lastEventAt, status: 'completed',
    title: 'Chat', customTitle: 'A renamed chat', lastMessagePreview: `Reply at ${lastEventAt}`,
    metadata: { provider: 'copilot', mode: 'ask', workspaceId: 'workspace' },
});
let streams: Array<FakeWatchStream & { signal: AbortSignal; url: string }>;
let read: ReturnType<typeof vi.fn>;
let onError: ReturnType<typeof vi.fn>;
let onRunning: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
let finishStream: () => Promise<void>;
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

function clientAt(baseUrl: string): CocClient {
    return { options: { baseUrl, apiBasePath: '/api', fetch: fetchMock } } as unknown as CocClient;
}

function Harness({ client, enabled = true, busy = false, watchChanges = true }: {
    client: CocClient; enabled?: boolean; busy?: boolean; watchChanges?: boolean;
}) {
    const [process, setProcess] = useState(shown());
    const [messages, setMessages] = useState(['Old answer']);
    const refresh = async (id: string, accept: () => boolean) => {
        await read(id);
        if (!accept()) return;
        setProcess(shown(newTime));
        setMessages(['Old answer', 'New message', 'New answer']);
    };
    finishStream = () => refresh('chat', () => true);
    useChatCatchUp({
        client, workspaceId: 'workspace', processId: 'chat', shown: process, enabled, watchChanges, onError, onRunning,
        reading: busy,
        refresh,
    });
    return <div>{messages.map(message => <p key={message}>{message}</p>)}</div>;
}

function synced(index: number) {
    streams[index].push({ subscriptionId: 'changes', synced: true });
}
function changed(index: number, ids = ['chat'], workspaceIds = ['workspace']) {
    streams[index].push({ subscriptionId: 'changes', changed: { topic: 'chats', ids, workspaceIds } });
}
async function hide() {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_WATCH_GRACE_MS + 1_000); });
    expect(streams[0].signal.aborted).toBe(true);
}
async function show() {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await flush();
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    streams = [];
    record.mockReset().mockResolvedValue({ process: shown(newTime) });
    read = vi.fn().mockResolvedValue(undefined);
    onError = vi.fn();
    onRunning = vi.fn();
    fetchMock = vi.fn(async (url, init) => {
        const stream = fakeWatchStream(init);
        streams.push({ ...stream, signal: init.signal, url: String(url) });
        return stream.response;
    });
});
afterEach(async () => {
    cleanup();
    resetServerChanges();
    await flush();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('idle chat catch-up through existing server change subscriptions', () => {
    it.each(['', 'https://remote.test'])('reads one missed whole turn after visibility resumes (%s)', async baseUrl => {
        render(<Harness client={clientAt(baseUrl)} />);
        await flush();
        expect(streams[0].request.subscriptions).toEqual([{ id: 'changes', changes: {} }]);
        expect(streams[0].url).toContain(baseUrl);
        synced(0);
        await flush();
        expect(record).not.toHaveBeenCalled();
        await hide();
        await show();
        synced(1);
        changed(1);
        await flush();
        expect(screen.getByText('New message')).toBeTruthy();
        expect(screen.getByText('New answer')).toBeTruthy();
        expect(record).toHaveBeenCalledExactlyOnceWith('chat', { exclude: 'conversation', workspace: 'workspace' });
        expect(read).toHaveBeenCalledExactlyOnceWith('chat');
        expect(onError).not.toHaveBeenCalled();
    });

    it.each(['', 'https://remote.test'])('reads only the record when nothing changed (%s)', async baseUrl => {
        record.mockResolvedValue({ process: shown() });
        render(<Harness client={clientAt(baseUrl)} />);
        await flush();
        synced(0);
        await flush();
        await hide();
        await show();
        synced(1);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
        expect(screen.getByText('Old answer')).toBeTruthy();
    });

    it('reads the chat when only its waiting messages changed', async () => {
        record.mockResolvedValue({ process: { ...shown(), pendingMessages: [{ id: 'm1' }] } });
        render(<Harness client={clientAt('')} />);
        await flush();
        synced(0);
        changed(0);
        await flush();
        expect(read).toHaveBeenCalledExactlyOnceWith('chat');
    });

    it.each(['network', 'sleep'])('recovers the same missed turn after %s', async reason => {
        render(<Harness client={clientAt('')} />);
        await flush();
        synced(0);
        await flush();
        if (reason === 'network') {
            streams[0].end();
            await flush();
            await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
        } else {
            vi.setSystemTime(Date.now() + 60_000);
            act(() => window.dispatchEvent(new Event('online')));
            await flush();
        }
        synced(1);
        await flush();
        expect(screen.getByText('New answer')).toBeTruthy();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('filters other chats and workspaces, and keeps named change signals working', async () => {
        render(<Harness client={clientAt('https://remote.test')} />);
        await flush();
        synced(0);
        changed(0, ['other']);
        changed(0, ['chat'], ['elsewhere']);
        await flush();
        expect(record).not.toHaveBeenCalled();
        changed(0);
        changed(0);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('leaves owner changes to the existing refresh effect, but checks after reconnect', async () => {
        render(<Harness client={clientAt('https://remote.test')} watchChanges={false} />);
        await flush();
        synced(0);
        changed(0);
        await flush();
        expect(record).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
        await hide();
        await show();
        synced(1);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('ignores a record that finishes after its owner changes', async () => {
        let finish!: (value: { process: ReturnType<typeof shown> }) => void;
        record.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const view = render(<Harness client={clientAt('')} />);
        await flush();
        changed(0);
        await flush();
        view.rerender(<Harness client={clientAt('https://other.test')} />);
        await flush();
        await act(async () => finish({ process: shown(newTime) }));
        expect(read).not.toHaveBeenCalled();
    });

    it('checks a change arriving during a record read without reading messages twice', async () => {
        let finish!: (value: { process: ReturnType<typeof shown> }) => void;
        record.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        render(<Harness client={clientAt('')} />);
        await flush();
        changed(0);
        await flush();
        changed(0);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        await act(async () => finish({ process: shown() }));
        await flush();
        expect(record).toHaveBeenCalledTimes(2);
        expect(read).toHaveBeenCalledTimes(1);
        expect(screen.getByText('New answer')).toBeTruthy();
    });

    it.each(['running', 'sending', 'reading'])('does not duplicate the %s chat read', async state => {
        render(<Harness client={clientAt('')} enabled={state === 'reading'} busy={state === 'reading'} />);
        await flush();
        if (streams.length) {
            synced(0);
            changed(0);
            await flush();
        }
        expect(record).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
    });

    it('hands a newly running turn to the activity stream without reading its messages', async () => {
        record.mockResolvedValue({ process: { ...shown(newTime), status: 'running' } });
        render(<Harness client={clientAt('')} />);
        await flush();
        changed(0);
        await flush();
        expect(onRunning).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
    });

    it.each([
        ['completed', true], ['failed', true], ['completed', false], ['failed', false],
    ])('recovers a cut activity stream on %s status (watchChanges=%s)', async (status, watchChanges) => {
        const client = clientAt('');
        const view = render(<Harness client={client} enabled={false} watchChanges={watchChanges} />);
        await flush();
        record.mockResolvedValue({ process: { ...shown(newTime), status } });
        // The list updates status, ending the activity subscription. No changes
        // or reconnect event follows to prompt another check.
        view.rerender(<Harness client={client} watchChanges={watchChanges} />);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
        expect(screen.getByText('New answer')).toBeTruthy();
    });

    it.each([true, false])('waits for normal stream completion without reading messages twice (watchChanges=%s)', async watchChanges => {
        const client = clientAt('');
        const view = render(<Harness client={client} enabled={false} busy watchChanges={watchChanges} />);
        await flush();
        let finish!: () => void;
        read.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        let settled!: Promise<void>;
        act(() => { settled = finishStream(); });
        view.rerender(<Harness client={client} busy watchChanges={watchChanges} />);
        await flush();
        expect(record).not.toHaveBeenCalled();
        await act(async () => { finish(); await settled; });
        view.rerender(<Harness client={client} watchChanges={watchChanges} />);
        await flush();
        expect(record).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
        expect(screen.getByText('New answer')).toBeTruthy();
    });

    it('drops a record read when a reply starts before it finishes', async () => {
        let finish!: (value: { process: ReturnType<typeof shown> }) => void;
        record.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const client = clientAt('');
        const view = render(<Harness client={client} />);
        await flush();
        changed(0);
        await flush();
        view.rerender(<Harness client={client} enabled={false} />);
        await act(async () => finish({ process: shown(newTime) }));
        expect(read).not.toHaveBeenCalled();
    });

    it('reports record read errors', async () => {
        record.mockRejectedValue(new Error('Cannot read chat'));
        render(<Harness client={clientAt('')} />);
        await flush();
        changed(0);
        await flush();
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Cannot read chat' }));
    });
});
