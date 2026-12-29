import { describe, it, expect } from 'vitest';
import { MAX_PHRASE_MS, PhraseSegmenter, replaceLiveText, levelBar, chunkLevels, LEVELS_PER_CHUNK, SILENCE_RMS, dictationPrompt, finalPassAudio, chatContextText, previewDue, wordsAfter } from '../../../src/react/features/chat/voice/live-dictation';

const RATE = 16000;
/** 100 ms of audio at the given level. */
const chunk = (level: number) => new Float32Array(RATE / 10).fill(level);

describe('PhraseSegmenter', () => {
    it('ends a phrase after a pause that follows speech', () => {
        const seg = new PhraseSegmenter(RATE);
        for (let i = 0; i < 5; i++) expect(seg.push(chunk(0.2))).toBe(false);
        let ended = false;
        for (let i = 0; i < 7 && !ended; i++) ended = seg.push(chunk(0));
        expect(ended).toBe(true);
        const { samples, hasSpeech } = seg.take();
        expect(hasSpeech).toBe(true);
        expect(samples.length).toBe(12 * RATE / 10);
        expect(seg.hasSpeech).toBe(false);
        expect(seg.durationMs).toBe(0);
    });

    it('never ends a phrase on silence alone, and keeps the quiet clip whole', () => {
        const seg = new PhraseSegmenter(RATE);
        for (let i = 0; i < 30; i++) expect(seg.push(chunk(0.001))).toBe(false);
        const { samples, hasSpeech } = seg.take();
        expect(hasSpeech).toBe(false);
        expect(samples.length).toBe(30 * RATE / 10);
    });

    it('drops most of the silence before speech, keeping a short lead-in', () => {
        const seg = new PhraseSegmenter(RATE);
        for (let i = 0; i < 20; i++) seg.push(chunk(0.001));
        seg.push(chunk(0.2));
        // 300 ms lead-in + the loud chunk.
        expect(seg.durationMs).toBe(400);
    });

    it('cuts a long phrase even without a pause', () => {
        const seg = new PhraseSegmenter(RATE);
        let ended = false;
        let n = 0;
        // Short gaps between words, never long enough to end the phrase.
        while (!ended && n < 1000) { ended = seg.push(chunk(n % 5 === 0 ? 0.001 : 0.2)); n++; }
        expect(ended).toBe(true);
        expect(n * 100).toBe(MAX_PHRASE_MS);
    });

    it('peek returns the phrase so far without resetting it', () => {
        const seg = new PhraseSegmenter(RATE);
        seg.push(chunk(0.2));
        seg.push(chunk(0.2));
        expect(seg.peek().length).toBe(2 * RATE / 10);
        expect(seg.durationMs).toBe(200);
    });
});

describe('PhraseSegmenter with background noise', () => {
    /** Pushes `ms` of audio and returns when (in ms) each phrase ended, taking it. */
    const feed = (seg: PhraseSegmenter, level: number, ms: number) => {
        const ends: number[] = [];
        for (let t = 100; t <= ms; t += 100) {
            if (seg.push(chunk(level))) { ends.push(t); seg.take(); }
        }
        return ends;
    };
    /** Syllables with short dips to the background. */
    const speak = (seg: PhraseSegmenter, speech: number, background: number) => {
        for (let i = 0; i < 20; i++) expect(seg.push(chunk(i % 5 === 4 ? background : speech))).toBe(false);
    };

    it.each([0.001, 0.013, 0.02])('ends the phrase soon after speech over noise at %s, then sends nothing', noise => {
        const seg = new PhraseSegmenter(RATE);
        feed(seg, noise, 1000);
        speak(seg, 0.1, noise);
        // The last dip of `speak` already counts towards the pause.
        expect(feed(seg, noise, 60_000)).toEqual([600]);
        expect(seg.hasSpeech).toBe(false);
    });

    it.each([0.013, 0.02])('takes noise alone at %s for noise, and keeps only the latest of it', noise => {
        const seg = new PhraseSegmenter(RATE);
        for (let i = 0; i < 5; i++) seg.push(chunk(0)); // the start-tone guard
        expect(feed(seg, noise, 60_000)).toEqual([]);
        expect(seg.durationMs).toBe(MAX_PHRASE_MS);
        expect(seg.take()).toMatchObject({ hasSpeech: false, noiseOnly: true });
    });

    it('hears quiet speech in a quiet room', () => {
        const seg = new PhraseSegmenter(RATE);
        feed(seg, 0.002, 1000);
        feed(seg, 0.013, 500);
        expect(seg.hasSpeech).toBe(true);
        expect(feed(seg, 0.002, 1000)).toEqual([700]);
    });

    it.each([0.001, 0.02])('keeps speech that starts with the first chunk (noise %s)', noise => {
        const seg = new PhraseSegmenter(RATE);
        feed(seg, 0.1, 1000);
        let out: ReturnType<PhraseSegmenter['take']> | undefined;
        for (let i = 0; i < 7; i++) if (seg.push(chunk(noise))) out = seg.take();
        expect(out?.hasSpeech).toBe(true);
        expect(out?.samples.length).toBe(17 * RATE / 10);
    });

    it('does not take a short clip with no quiet moment for noise', () => {
        const seg = new PhraseSegmenter(RATE);
        feed(seg, 0.1, 1000);
        expect(seg.take().noiseOnly).toBe(false);
    });
});

describe('previewDue', () => {
    it('asks again only after more speech arrived', () => {
        const seg = new PhraseSegmenter(RATE);
        seg.push(chunk(0.001));
        for (let i = 0; i < 5; i++) seg.push(chunk(0.2));
        expect(previewDue(seg, 0)).toBe(true);
        const mark = seg.speechMark;
        seg.push(chunk(0.001));
        seg.push(chunk(0.001));
        expect(previewDue(seg, mark)).toBe(false);
        seg.push(chunk(0.2));
        expect(previewDue(seg, mark)).toBe(true);
    });
});

describe('wordsAfter', () => {
    it('returns the words past those already heard, even when they were reworded', () => {
        expect(wordsAfter('', 'hello')).toBe('hello');
        expect(wordsAfter('please check', 'Please check, the build.')).toBe('the build.');
        expect(wordsAfter('open the get hub', 'open the GitHub page')).toBe('page');
        expect(wordsAfter('please check', 'Please check.')).toBe('');
        expect(wordsAfter('请检查', '请检查构建')).toBe('构建');
    });
});

describe('replaceLiveText', () => {
    it('appends the first preview with a separating space', () => {
        expect(replaceLiveText('Fix the', '', 'login bug')).toEqual({ draft: 'Fix the login bug', suffix: ' login bug' });
    });

    it('replaces the previous preview in place', () => {
        const first = replaceLiveText('Fix the', '', 'log in');
        expect(replaceLiveText(first.draft, first.suffix, 'login bug please')).toEqual({ draft: 'Fix the login bug please', suffix: ' login bug please' });
    });

    it('starts an empty draft without a leading space', () => {
        expect(replaceLiveText('', '', ' hello ')).toEqual({ draft: 'hello', suffix: 'hello' });
    });

    it('clears the preview for empty text', () => {
        expect(replaceLiveText('Fix the login', ' login', '')).toEqual({ draft: 'Fix the', suffix: '' });
    });

    it('appends instead of replacing when the user edited the end of the draft', () => {
        expect(replaceLiveText('Fix the log! ', ' log', 'login')).toEqual({ draft: 'Fix the log! login', suffix: 'login' });
    });
});

describe('waveform levels', () => {
    it('draws silence as 0 and speech on a clamped log scale', () => {
        expect(levelBar(0)).toBe(0);
        expect(levelBar(SILENCE_RMS / 2)).toBe(0);
        expect(levelBar(Number.NaN)).toBe(0);
        expect(levelBar(SILENCE_RMS)).toBe(0.15); // quiet speech still shows a bar
        expect(levelBar(0.1)).toBeCloseTo(2 / 3); // -20 dB
        expect(levelBar(1)).toBe(1);
        expect(levelBar(0.03)).toBeLessThan(levelBar(0.1));
    });

    it('splits a chunk into equal slices, one bar each', () => {
        const c = new Float32Array(4096);
        c.fill(0.2, 2048);
        const levels = chunkLevels(c);
        expect(levels).toHaveLength(LEVELS_PER_CHUNK);
        expect(levels[0]).toBe(0);
        expect(levels[1]).toBeGreaterThan(0.5);
    });
});

describe('dictation prompt and final pass audio', () => {
    it('joins the text before the dictation with the committed phrases', () => {
        expect(dictationPrompt('Fix the', ['TypeScript build.', ' Then '])).toBe('Fix the TypeScript build. Then');
        expect(dictationPrompt('', [])).toBe('');
    });

    it('joins two or more phrase clips with short silences', () => {
        expect(finalPassAudio([new Float32Array(10)])).toBeNull();
        const joined = finalPassAudio([new Float32Array([1, 1]), new Float32Array([2])])!;
        expect(joined.length).toBe(2 + 4800 + 1);
        expect(joined[0]).toBe(1);
        expect(joined[2]).toBe(0);
        expect(joined[joined.length - 1]).toBe(2);
    });

    it('skips the final pass for very long recordings', () => {
        const minute = new Float32Array(16000 * 61);
        expect(finalPassAudio([minute, minute])).toBeNull();
    });
});

describe('chatContextText', () => {
    it('joins the latest turns, oldest first, and keeps the end when too long', () => {
        const turns = [{ content: 'first' }, { content: '' }, { content: 'second' }, { content: 'third' }];
        expect(chatContextText(turns)).toBe('first\n\nsecond\n\nthird');
        expect(chatContextText(turns, 12)).toBe('econd\n\nthird');
        expect(chatContextText([])).toBe('');
    });
});

