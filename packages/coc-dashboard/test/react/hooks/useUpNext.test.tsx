import { act, renderHook, waitFor } from '@testing-library/react';
import { UpNextHold } from '@plusplusoneplusplus/coc-api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { read, change, listeners } = vi.hoisted(() => ({ read: vi.fn(), change: vi.fn(), listeners: new Set<(w: string[], ids: string[]) => void>() }));
vi.mock('../../../src/react/api/upNext', async original => ({ ...await original<object>(), readUpNext: read, changeUpNext: change }));
vi.mock('../../../src/react/api/serverChanges', () => ({
    subscribeServerChanges: (_client: unknown, _topic: string, listener: (w: string[], ids: string[]) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
}));

import { useUpNext } from '../../../src/react/features/chat/hooks/useUpNext';

const client = {} as never;
const list = (...ids: string[]) => ({ tasks: ids.map(id => ({ id, text: id, files: [] })), hold: UpNextHold.UNSPECIFIED });
const signal = (...ids: string[]) => act(async () => { for (const listener of listeners) {listener([], ids);} });

describe('useUpNext', () => {
    beforeEach(() => { read.mockReset(); change.mockReset(); listeners.clear(); });

    it('shows what the chat was loaded with, and reads it again when the chat changes', async () => {
        const loaded = list('a');
        read.mockResolvedValue(list('a', 'b'));
        const { result } = renderHook(() => useUpNext(client, 'c1', loaded));
        expect(result.current[0]).toEqual(loaded);
        await signal('other');
        expect(read).not.toHaveBeenCalled();
        await signal('c1');
        expect(result.current[0]).toEqual(list('a', 'b'));
    });

    it('shows the newest answer when an older read comes later', async () => {
        let late: (value: unknown) => void = () => {};
        read.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
        change.mockResolvedValue(list('b'));
        const { result } = renderHook(() => useUpNext(client, 'c1', undefined));
        await signal('c1');
        await act(() => result.current[1]({ case: 'remove', value: 'a' }));
        await act(async () => { late(list('a', 'b')); });
        expect(result.current[0]).toEqual(list('b'));
    });

    it('keeps the list and rejects when the server refuses a change', async () => {
        const loaded = list('a');
        change.mockRejectedValue(new Error('gone'));
        const { result } = renderHook(() => useUpNext(client, 'c1', loaded));
        await expect(result.current[1]({ case: 'steer', value: 'a' })).rejects.toThrow('gone');
        await waitFor(() => expect(result.current[0]).toEqual(loaded));
    });
});
