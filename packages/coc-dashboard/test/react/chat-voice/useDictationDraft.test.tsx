import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useDictationDraft } from '../../../src/react/features/chat/voice/useDictationDraft';
import { fixDictation, recordDictationFix } from '../../../src/react/features/chat/voice/useVoiceDictation';

vi.mock('../../../src/react/features/chat/voice/useVoiceDictation', () => ({
    recordDictationFix: vi.fn(),
    fixDictation: vi.fn(async (text: string) => text),
}));

function setup(initial: string) {
    let api!: ReturnType<typeof useDictationDraft>;
    let setValue!: (v: string) => void;
    let value = initial;
    function Composer() {
        const [draft, setDraft] = React.useState(initial);
        const ref = React.useRef(draft);
        ref.current = draft;
        value = draft;
        setValue = setDraft;
        api = useDictationDraft(() => ref.current, setDraft);
        return null;
    }
    render(<Composer />);
    return { api: () => api, value: () => value, type: (v: string) => act(() => setValue(v)) };
}

describe('useDictationDraft', () => {
    it('replaces the live preview and keeps committed phrases', () => {
        const c = setup('Note:');
        act(() => c.api().onPartial('first'));
        expect(c.value()).toBe('Note: first');
        act(() => c.api().onPartial('first phrase'));
        expect(c.value()).toBe('Note: first phrase');
        act(() => c.api().onTranscript('First phrase.'));
        expect(c.value()).toBe('Note: First phrase.');
        act(() => c.api().onPartial('second'));
        expect(c.value()).toBe('Note: First phrase. second');
        act(() => c.api().onTranscript(''));
        expect(c.value()).toBe('Note: First phrase.');
    });

    it('handles a preview and a commit before the composer re-renders', () => {
        const c = setup('');
        act(() => {
            c.api().onPartial('hel');
            c.api().onTranscript('Hello.');
        });
        expect(c.value()).toBe('Hello.');
    });

    it('keeps an edit made during a live phrase and adds only the words spoken after it', () => {
        const c = setup('');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onPartial('please check'));
        c.type('please check!');
        act(() => c.api().onPartial('Please check the'));
        expect(c.value()).toBe('please check! the');
        act(() => c.api().onTranscript('Please check the build.'));
        expect(c.value()).toBe('please check! the build.');
        act(() => c.api().onTranscript('Then ship.'));
        act(() => c.api().onFinal('Please check the build. Then ship.'));
        expect(c.value()).toBe('please check! the build. Then ship.');
    });

    it('marks where dictated text starts while dictation runs', () => {
        const c = setup('Note:');
        expect(c.api().phantomStart).toBeNull();
        act(() => c.api().onActiveChange(true));
        // "Note:" plus the separator space the first phrase gets.
        expect(c.api().phantomStart).toBe(6);
        act(() => c.api().onPartial('hello'));
        expect(c.value().slice(c.api().phantomStart!)).toBe('hello');
        act(() => c.api().onActiveChange(false));
        expect(c.api().phantomStart).toBeNull();
    });

    it('waits for the final transcript before returning the draft', async () => {
        const c = setup('');
        let finish!: (ok: boolean) => void;
        const stop = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
        c.api().controlRef.current = { stop, isActive: () => true };
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onPartial('hello'));
        let result: Awaited<ReturnType<ReturnType<typeof useDictationDraft>['stop']>> = null;
        let pending!: Promise<void>;
        act(() => { pending = Promise.resolve(c.api().stop()).then(value => { result = value; }); });
        expect(stop).toHaveBeenCalledTimes(1);
        expect(c.api().phantomStart).not.toBeNull();
        await act(async () => {
            c.api().onTranscript('hello world');
            finish(true);
            await pending;
        });
        expect(c.api().phantomStart).toBeNull();
        expect(result).toEqual({ text: 'hello world', wasActive: true });
    });

    it('does not send if the final transcription fails', async () => {
        const c = setup('typed');
        c.api().controlRef.current = { stop: async () => false, isActive: () => true };
        act(() => c.api().onActiveChange(true));
        let result: unknown;
        await act(async () => { result = await c.api().stop(); });
        expect(result).toBeNull();
        expect(c.value()).toBe('typed');
    });

    it('gives the draft before the dictation as context', () => {
        const c = setup('Please fix');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('the build'));
        expect(c.value()).toBe('Please fix the build');
        expect(c.api().getContext()).toBe('Please fix');
    });

    it('replaces the phrases with the final whole-recording transcript', () => {
        const c = setup('Note:');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('open the get hub'));
        act(() => c.api().onTranscript('page.'));
        act(() => c.api().onFinal('Open the GitHub page.'));
        expect(c.value()).toBe('Note: Open the GitHub page.');
    });

    it('keeps the draft when it was edited before the final transcript', () => {
        const c = setup('');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('open the get hub'));
        c.type('open the get hub page, edited');
        act(() => c.api().onFinal('Open the GitHub page.'));
        expect(c.value()).toBe('open the get hub page, edited');
    });

    it('ignores a final transcript after dictation ended', () => {
        const c = setup('');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('hello'));
        act(() => c.api().onActiveChange(false));
        act(() => c.api().onFinal('Hello there.'));
        expect(c.value()).toBe('hello');
    });

    it('reports the words corrected after dictation when the message is sent', async () => {
        vi.mocked(recordDictationFix).mockClear();
        const c = setup('');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('open the cock dashboard'));
        act(() => c.api().onActiveChange(false));
        c.type('open the CoC dashboard');
        await act(async () => { await c.api().stop(); });
        expect(recordDictationFix).toHaveBeenCalledWith('open the cock dashboard', 'open the CoC dashboard');
    });

    it('reports nothing when the dictated draft was sent unchanged or while dictating', async () => {
        vi.mocked(recordDictationFix).mockClear();
        const c = setup('');
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('hello'));
        act(() => c.api().onActiveChange(false));
        await act(async () => { await c.api().stop(); });
        act(() => c.api().onActiveChange(true));
        act(() => c.api().onTranscript('more'));
        c.type('hello edited');
        await act(async () => { await c.api().stop(); });
        expect(recordDictationFix).not.toHaveBeenCalled();
    });

    describe('fixing misheard words after dictation', () => {
        /** Dictates `text` after `initial`; the server's answer arrives when `answer` is called. */
        function dictate(initial: string, text: string) {
            let resolve!: (fixed: string) => void;
            vi.mocked(fixDictation).mockClear();
            vi.mocked(fixDictation).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
            const c = setup(initial);
            act(() => c.api().onActiveChange(true));
            act(() => c.api().onTranscript(text));
            act(() => c.api().onActiveChange(false));
            return { ...c, answer: (fixed: string) => act(async () => { resolve(fixed); }) };
        }

        it('replaces only the dictated text', async () => {
            const c = dictate('Please', 'sink the repo');
            expect(c.value()).toBe('Please sink the repo');
            expect(fixDictation).toHaveBeenCalledWith('sink the repo', 'Please');
            await c.answer('sync the repo');
            expect(c.value()).toBe('Please sync the repo');
            // The fix is not taken for the user's own correction.
            vi.mocked(recordDictationFix).mockClear();
            await act(async () => { await c.api().stop(); });
            expect(recordDictationFix).not.toHaveBeenCalled();
        });

        it('leaves a draft that was edited meanwhile', async () => {
            const c = dictate('', 'sink the repo');
            c.type('sink the repo now');
            await c.answer('sync the repo');
            expect(c.value()).toBe('sink the repo now');
        });

        it('does not write into the composer after the message was sent', async () => {
            const c = dictate('', 'sink the repo');
            await act(async () => { await c.api().stop(); });
            c.type('');
            await c.answer('sync the repo');
            expect(c.value()).toBe('');
        });

        it('leaves the text while dictating again', async () => {
            const c = dictate('', 'sink the repo');
            act(() => c.api().onActiveChange(true));
            await c.answer('sync the repo');
            expect(c.value()).toBe('sink the repo');
        });

        it('asks nothing when nothing was dictated', () => {
            vi.mocked(fixDictation).mockClear();
            const c = setup('typed');
            act(() => c.api().onActiveChange(true));
            act(() => c.api().onActiveChange(false));
            expect(fixDictation).not.toHaveBeenCalled();
        });
    });
});
