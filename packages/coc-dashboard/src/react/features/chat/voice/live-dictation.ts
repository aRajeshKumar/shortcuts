/**
 * Pieces of live dictation that need no browser audio APIs, so they can be unit-tested: splitting the microphone
 * stream into phrases at pauses, and replacing the live (still changing) words at the end of the draft.
 */

import { mergeChunks } from './wav-encoder';

/** Below this RMS level a chunk counts as silence, however quiet the room is. */
export const SILENCE_RMS = 0.012;
/** In a noisy room, speech has to be this many times louder than the background. */
export const SPEECH_OVER_NOISE = 1.8;
/** The background is the quietest chunk heard in this long. */
const NOISE_WINDOW_MS = 10_000;
/** Loud sound this long that never rose above its own background is taken for noise, not speech. */
const NOISE_ONLY_MS = 2000;
/** A pause this long after speech ends the phrase. */
export const PAUSE_MS = 700;
/** A phrase is cut here even without a pause, to keep each request small. */
export const MAX_PHRASE_MS = 25_000;
/** Leading silence kept before speech starts. */
const LEAD_IN_MS = 300;

export function rms(chunk: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    return chunk.length ? Math.sqrt(sum / chunk.length) : 0;
}

/** Bars the composer waveform shows per microphone chunk (4096 samples, ~85 ms at 48 kHz). */
export const LEVELS_PER_CHUNK = 2;

/**
 * Height of a waveform bar, 0 to 1, for a slice's RMS level. Silence is 0 (drawn as a dot); speech maps on a log
 * scale from -40 dB to -10 dB, never below 0.15 so quiet speech still shows a bar.
 */
export function levelBar(level: number): number {
    if (!(level >= SILENCE_RMS)) return 0;
    const db = 20 * Math.log10(level);
    return Math.max(0.15, Math.min(1, (db + 40) / 30));
}

/** Waveform bar heights for one microphone chunk: `LEVELS_PER_CHUNK` equal slices. */
export function chunkLevels(chunk: Float32Array): number[] {
    const size = Math.ceil(chunk.length / LEVELS_PER_CHUNK);
    const out: number[] = [];
    for (let i = 0; i < chunk.length; i += size) out.push(levelBar(rms(chunk.subarray(i, i + size))));
    return out;
}

/**
 * Collects microphone chunks for the phrase being spoken. `push` returns true when the phrase has ended (a pause
 * after speech, or the length cap); the caller then `take`s it.
 *
 * Speech is what stands out from the background, measured over the recent chunks. Each chunk is judged again as the
 * measured background drops, so words spoken before the first quiet moment still count.
 */
export class PhraseSegmenter {
    private chunks: Float32Array[] = [];
    private levels: number[] = [];
    private samples = 0;
    private speech = false;
    /** Levels of the recent chunks, kept across phrases. */
    private recent: number[] = [];
    private floor = 0;
    private pushed = 0;
    private lastSpeech = 0;

    constructor(private readonly sampleRate: number) {}

    get hasSpeech(): boolean { return this.speech; }

    /** Grows each time more speech arrives, across phrases. */
    get speechMark(): number { return this.lastSpeech; }

    get durationMs(): number { return (this.samples / this.sampleRate) * 1000; }

    push(chunk: Float32Array): boolean {
        const chunkMs = (chunk.length / this.sampleRate) * 1000;
        const level = rms(chunk);
        this.pushed++;
        this.chunks.push(chunk);
        this.levels.push(level);
        this.samples += chunk.length;
        // Digital silence before any sound (the start-tone guard, a mic warming up) says nothing about the room.
        if (level > 0 || this.recent.length) this.recent.push(level);
        if (this.recent.length * chunkMs > NOISE_WINDOW_MS) this.recent.shift();
        this.floor = this.recent.length ? Math.min(...this.recent) : 0;

        const threshold = Math.max(SILENCE_RMS, this.floor * SPEECH_OVER_NOISE);
        let last = this.levels.length - 1;
        while (last >= 0 && this.levels[last] < threshold) last--;
        const silentMs = (this.levels.length - 1 - last) * chunkMs;
        if (last >= 0) {
            this.lastSpeech = Math.max(this.lastSpeech, this.pushed - (this.levels.length - 1 - last));
            if (!this.speech) this.trimLeadIn(this.levels.findIndex(l => l >= threshold));
            this.speech = true;
        }
        // Before any speech a quiet clip is kept whole: a quiet microphone that never
        // crosses the threshold still gets its clip sent when recording stops.
        if (!this.speech) {
            if (this.floor >= SILENCE_RMS) while (this.durationMs > MAX_PHRASE_MS) this.dropOldest();
            return false;
        }
        return silentMs >= PAUSE_MS || this.durationMs >= MAX_PHRASE_MS;
    }

    /** Keep only a short lead-in of the audio before the first speech chunk. */
    private trimLeadIn(first: number): void {
        let keptMs = 0;
        let i = first;
        while (i > 0 && keptMs < LEAD_IN_MS) {
            i--;
            keptMs += (this.chunks[i].length / this.sampleRate) * 1000;
        }
        while (i-- > 0) this.dropOldest();
    }

    private dropOldest(): void {
        this.samples -= this.chunks.shift()!.length;
        this.levels.shift();
    }

    /** The phrase so far, without resetting (for the live preview). */
    peek(): Float32Array {
        return mergeChunks(this.chunks);
    }

    /** The phrase so far; starts a new one. */
    take(): { samples: Float32Array; hasSpeech: boolean; noiseOnly: boolean } {
        const out = {
            samples: mergeChunks(this.chunks),
            hasSpeech: this.speech,
            noiseOnly: !this.speech && this.floor >= SILENCE_RMS && this.durationMs >= NOISE_ONLY_MS,
        };
        this.chunks = [];
        this.levels = [];
        this.samples = 0;
        this.speech = false;
        return out;
    }
}

/** Shorter than this, a phrase is not worth a preview request. */
const MIN_PREVIEW_MS = 500;

/** Whether the phrase has speech that the preview sent at `previewedMark` did not. */
export function previewDue(segmenter: PhraseSegmenter, previewedMark: number): boolean {
    return segmenter.hasSpeech && segmenter.durationMs >= MIN_PREVIEW_MS && segmenter.speechMark > previewedMark;
}

/** One word, or one character in scripts written without spaces. */
const WORD = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|(?:(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])[\p{L}\p{M}\p{N}'’])+/gu;

/**
 * The part of `text` (a newer transcript of a phrase) after the words of `heard` (an older one). The engine may have
 * reworded or re-split them, so letters are compared and the cut is the word boundary closest to `heard`.
 */
export function wordsAfter(heard: string, text: string): string {
    const old = (heard.match(WORD) ?? []).join('').toLowerCase();
    if (!old) return text;
    const next = [...text.matchAll(WORD)];
    // Edit distance from `old` to each prefix of the new letters.
    const letters = next.map(m => m[0]).join('').toLowerCase();
    let row = Array.from({ length: letters.length + 1 }, (_, j) => j);
    for (let i = 0; i < old.length; i++) {
        const above = row;
        row = [i + 1];
        for (let j = 0; j < letters.length; j++) {
            row.push(Math.min(above[j] + (letters[j] === old[i] ? 0 : 1), above[j + 1] + 1, row[j] + 1));
        }
    }
    let cut = 0;
    let best = row[0];
    let end = 0;
    let bestEnd = 0;
    next.forEach((m, k) => {
        end += m[0].length;
        if (row[end] < best || (row[end] === best && Math.abs(end - old.length) < Math.abs(bestEnd - old.length))) {
            cut = k + 1;
            best = row[end];
            bestEnd = end;
        }
    });
    return cut < next.length ? text.slice(next[cut].index) : '';
}

/**
 * Replace the live words at the end of `draft`. If the draft no longer ends with it (the user edited the end), the
 * new words are appended instead.
 */
export function replaceLiveText(draft: string, prevSuffix: string, text: string): { draft: string; suffix: string } {
    const base = prevSuffix && draft.endsWith(prevSuffix) ? draft.slice(0, draft.length - prevSuffix.length) : draft;
    const clean = text.trim().replace(/\s+/g, ' ');
    if (!clean) return { draft: base, suffix: '' };
    const sep = !base.trim() || /\s$/.test(base) ? '' : ' ';
    const suffix = sep + clean;
    return { draft: base + suffix, suffix };
}

/** The chat text sent as dictation context: the latest turns, newest last, at most this long. */
export const MAX_CHAT_CONTEXT_CHARS = 20_000;

/** The latest turns' text, oldest first, cut to `max` characters from the end. */
export function chatContextText(turns: ReadonlyArray<{ content: string }>, max = MAX_CHAT_CONTEXT_CHARS): string {
    const parts: string[] = [];
    let size = 0;
    for (let i = turns.length - 1; i >= 0 && size < max; i--) {
        const text = turns[i].content?.trim();
        if (!text) continue;
        parts.unshift(text);
        size += text.length + 2;
    }
    const joined = parts.join('\n\n');
    return joined.length > max ? joined.slice(joined.length - max) : joined;
}

/** Recordings up to this long get a final whole-recording pass on stop. */
export const MAX_FINAL_PASS_MS = 2 * 60 * 1000;
/** Silence put between phrases when they are joined for the final pass. */
const PHRASE_GAP_SAMPLES = 16000 * 0.3;

/** The context whisper gets for the next clip: text before the dictation, then what was said. */
export function dictationPrompt(context: string, committed: readonly string[]): string {
    return [context, ...committed].map(t => t.trim()).filter(Boolean).join(' ');
}

/** Phrase clips joined with short silences, or null when the final pass would add nothing. */
export function finalPassAudio(clips: readonly Float32Array[], sampleRate = 16000): Float32Array | null {
    if (clips.length < 2) return null;
    const gap = Math.round(PHRASE_GAP_SAMPLES);
    const total = clips.reduce((n, c) => n + c.length, 0) + gap * (clips.length - 1);
    if (total / sampleRate * 1000 > MAX_FINAL_PASS_MS) return null;
    const out = new Float32Array(total);
    let at = 0;
    clips.forEach((c, i) => {
        if (i > 0) at += gap;
        out.set(c, at);
        at += c.length;
    });
    return out;

}
