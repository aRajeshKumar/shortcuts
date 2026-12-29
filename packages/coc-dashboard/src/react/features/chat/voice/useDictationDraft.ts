/**
 * useDictationDraft — wire live dictation into a composer draft.
 *
 * While a recording runs, `phantomStart` is where the dictated text begins in the draft, so the composer can paint it
 * in the "phantom" style.
 *
 * `getContext` is the draft before the dictation, sent to the speech engine as context. `onFinal` swaps the
 * recording's phrase-by-phrase text for the whole-recording transcript, unless the user edited the draft meanwhile.
 * Once a recording ended, the server fixes misheard words in its text, unless the draft changed or was sent meanwhile.
 * When the message is sent (`stop`), words the user corrected since the last recording are reported so the server can
 * learn them.
 */

import { useCallback, useRef, useState } from 'react';

/** What the composer's mic button registers so the composer can end dictation. */
export interface DictationControl {
    /** Finish recording and wait for its transcription. */
    stop: () => Promise<boolean>;
    isActive: () => boolean;
}
import { replaceLiveText, wordsAfter } from './live-dictation';
import { fixDictation, recordDictationFix } from './useVoiceDictation';
import { tr } from '../../../../i18n';

/** The empty composer's placeholder while dictation runs. */
export const LISTENING_PLACEHOLDER = tr('chat.listening');

export function useDictationDraft(getDraft: () => string, setDraft: (next: string) => void, getChatContext?: () => string) {
    /**
     * The phrase being spoken: the words we can still replace at the end of the draft (`suffix`), its latest
     * transcript (`heard`), and how much of it the user took over by editing (`kept`).
     */
    const liveRef = useRef({ suffix: '', heard: '', kept: '' });
    const resetLive = () => { liveRef.current = { suffix: '', heard: '', kept: '' }; };
    const getRef = useRef(getDraft);
    getRef.current = getDraft;
    const setRef = useRef(setDraft);
    setRef.current = setDraft;
    /** The draft as read before our last write, and what we wrote. */
    const lastRef = useRef<{ read: string; wrote: string } | null>(null);

    /** The current draft; our own last write when the composer has not re-rendered since. */
    const current = useCallback(() => {
        const read = getRef.current();
        const last = lastRef.current;
        return last && read === last.read ? last.wrote : read;
    }, []);

    const write = useCallback((before: string, next: string) => {
        lastRef.current = { read: getRef.current(), wrote: next };
        if (next !== before) setRef.current(next);
    }, []);

    const [phantomStart, setPhantomStart] = useState<number | null>(null);
    /**
     * Where this recording's text starts in the draft, the draft after its last phrase, the draft without the live
     * words as we left it, and whether the user changed it.
     */
    const recordingRef = useRef<{ start: number; committed: string | null; expected: string; edited: boolean } | null>(null);
    /** The draft as the last finished recording left it, to compare with what is sent. */
    const dictatedRef = useRef<string | null>(null);
    const controlRef = useRef<DictationControl | null>(null);

    const getChatContextRef = useRef(getChatContext);
    getChatContextRef.current = getChatContext;

    /** Fix misheard words in the text dictated from `start` on, without holding up the composer. */
    const cleanUp = useCallback(async (start: number, dictated: string) => {
        const base = dictated.slice(0, start);
        const said = dictated.slice(start).trim();
        if (!said) return;
        const context = [getChatContextRef.current?.() ?? '', base].filter(t => t.trim()).join('\n\n');
        const fixed = await fixDictation(said, context);
        // Sent, edited, or dictating again: leave the text alone.
        if (fixed === said || recordingRef.current || dictatedRef.current !== dictated || current() !== dictated) return;
        const { draft } = replaceLiveText(base, '', fixed);
        dictatedRef.current = draft;
        write(dictated, draft);
    }, [current, write]);

    /** The mic button reports when dictation starts and ends. */
    const onActiveChange = useCallback((active: boolean) => {
        if (active) {
            const draft = current();
            resetLive();
            recordingRef.current = { start: draft.length, committed: null, expected: draft, edited: false };
            // A separator space is added before the first phrase when needed.
            setPhantomStart(draft.length + (!draft.trim() || /\s$/.test(draft) ? 0 : 1));
        } else {
            const rec = recordingRef.current;
            recordingRef.current = null;
            setPhantomStart(null);
            if (rec?.committed) {
                dictatedRef.current = rec.committed;
                void cleanUp(rec.start, rec.committed);
            }
        }
    }, [current, cleanUp]);

    /** The draft before this recording's text. */
    const getContext = useCallback(() => {
        const draft = current();
        return draft.slice(0, recordingRef.current?.start ?? draft.length);
    }, [current]);

    /** End dictation now, e.g. because the message was sent. */
    const stop = useCallback(() => {
        const control = controlRef.current;
        const wasActive = !!control?.isActive() || recordingRef.current !== null;
        const finish = (ok: boolean) => {
            if (!ok) return null;
            const dictated = dictatedRef.current;
            dictatedRef.current = null;
            // Sent while still dictating: the draft is as dictation left it, nothing was corrected.
            if (dictated && !recordingRef.current) {
                const sent = current();
                if (sent.trim() && sent !== dictated) recordDictationFix(dictated, sent);
            }
            const text = current();
            recordingRef.current = null;
            resetLive();
            lastRef.current = null;
            setPhantomStart(null);
            return { text, wasActive };
        };
        return control?.isActive() ? control.stop().then(finish) : finish(true);
    }, [current]);

    /** Put the newest transcript of the phrase being spoken at the end of the draft. */
    const show = useCallback((text: string) => {
        const before = current();
        const live = liveRef.current;
        const rec = recordingRef.current;
        const intact = before.endsWith(live.suffix);
        // Edited: what was shown is the user's now; only words spoken after it are still added.
        if (!intact) {
            live.kept = live.heard;
            live.suffix = '';
        }
        if (rec && (!intact || before.slice(0, before.length - live.suffix.length) !== rec.expected)) rec.edited = true;
        const { draft, suffix } = replaceLiveText(before, live.suffix, wordsAfter(live.kept, text));
        live.suffix = suffix;
        live.heard = text;
        if (rec) rec.expected = draft.slice(0, draft.length - suffix.length);
        write(before, draft);
        return draft;
    }, [current, write]);

    const onPartial = useCallback((text: string) => { show(text); }, [show]);

    const onTranscript = useCallback((text: string) => {
        const draft = show(text);
        // Committed text stays: the next phrase is appended after it.
        resetLive();
        const rec = recordingRef.current;
        if (rec) {
            rec.committed = draft;
            rec.expected = draft;
        }
    }, [show]);

    const onFinal = useCallback((text: string) => {
        const rec = recordingRef.current;
        const before = current();
        // Only when the draft is exactly as the last phrase left it.
        if (!rec || rec.edited || rec.committed === null || before !== rec.committed || liveRef.current.suffix) return;
        const { draft } = replaceLiveText(before.slice(0, rec.start), '', text);
        rec.committed = draft;
        write(before, draft);
    }, [current, write]);

    return { onPartial, onTranscript, onFinal, getContext, getChatContext, onActiveChange, controlRef, phantomStart, stop };
}
