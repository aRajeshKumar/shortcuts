import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ToastContext, type ToastContextValue } from '../../../src/react/contexts/ToastContext';
import { VoiceDictationButton } from '../../../src/react/features/chat/voice/VoiceDictationButton';
import { applyRuntimeConfigPatch } from '../../../src/react/utils/config';

/** Connect answers JSON; the dictation RPCs reject anything else. */
const JSON_HEADERS = { 'content-type': 'application/json' };

let processor: { onaudioprocess: ((e: any) => void) | null; connect: () => void; disconnect: () => void };
const stopTrack = vi.fn();

class FakeAudioContext {
    sampleRate = 16000;
    destination = {};
    createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
    createScriptProcessor() {
        processor = { onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() };
        return processor;
    }
    close() { return Promise.resolve(); }
}

beforeEach(() => {
    (window as any).__DASHBOARD_CONFIG__ = { apiBasePath: '/api', wsPath: '/ws' };
    (globalThis as any).AudioContext = FakeAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    applyRuntimeConfigPatch({ voiceDictationEnabled: false });
});

describe('VoiceDictationButton', () => {
    it('starts an existing composer once per voice reply request', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        const onTranscript = vi.fn();
        const view = render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} startRequest={0} />);
        const btn = screen.getByTestId('t-voice-btn');
        expect(btn).toHaveAttribute('data-state', 'idle');
        view.rerender(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} startRequest={1} />);
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'recording'));
        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'idle'));
        view.rerender(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} startRequest={1} />);
        expect(btn).toHaveAttribute('data-state', 'idle');
        view.rerender(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} startRequest={2} />);
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'recording'));
        expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    });

    it('renders nothing while voice dictation is disabled', () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: false });
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} />);
        expect(screen.queryByTestId('t-voice-btn')).toBeNull();
    });

    it('records, sends a WAV to the local server and hands back the transcript', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => new Response(JSON.stringify(url.endsWith('/GetServer') ? {} : { text: ' hello world ' }), { status: 200, headers: JSON_HEADERS }));
        vi.stubGlobal('fetch', fetchMock);
        const onTranscript = vi.fn();
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} />);
        const btn = screen.getByTestId('t-voice-btn');

        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(btn.getAttribute('data-state')).toBe('recording'));
        act(() => {
            processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000).fill(0.1) } });
        });
        await act(async () => { fireEvent.click(btn); });

        await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('hello world'));
        expect(stopTrack).toHaveBeenCalled();
        const [url, init] = fetchMock.mock.calls.find(([u]) => u.endsWith('/TranscribeVoice'))!;
        expect(url).toBe('/rpc/coc.v1.ServerService/TranscribeVoice');
        const sent = JSON.parse(new TextDecoder().decode((init as RequestInit).body as Uint8Array)) as { audio: string };
        expect(atob(sent.audio).length).toBe(44 + 4000 * 2);
        expect(btn.getAttribute('data-state')).toBe('idle');
    });

    it('Escape stops dictation without dismissing the composer or interrupting transcription', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let finish!: (response: Response) => void;
        vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/TranscribeVoice')
            ? new Promise<Response>(resolve => { finish = resolve; })
            : Promise.resolve(new Response('{}', { headers: JSON_HEADERS }))));
        const onTranscript = vi.fn();
        const onDismiss = vi.fn();
        stopTrack.mockClear();
        render(
            <div onKeyDown={onDismiss}>
                <input aria-label="Draft" defaultValue="Keep this text" />
                <VoiceDictationButton testIdPrefix="idle" onTranscript={() => {}} />
                <VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} autoStart />
            </div>,
        );
        const btn = screen.getByTestId('t-voice-btn');
        const input = screen.getByRole('textbox', { name: 'Draft' });
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'recording'));
        act(() => {
            processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000).fill(0.1) } });
            fireEvent.keyDown(input, { key: 'Escape' });
        });
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'transcribing'));
        expect(stopTrack).toHaveBeenCalledTimes(1);
        expect(input).toHaveValue('Keep this text');
        expect(onDismiss).not.toHaveBeenCalled();
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onDismiss).not.toHaveBeenCalled();
        await act(async () => {
            finish(new Response(JSON.stringify({ text: 'final words' }), { headers: JSON_HEADERS }));
        });
        await waitFor(() => expect(btn).toHaveAttribute('data-state', 'idle'));
        expect(onTranscript).toHaveBeenCalledWith('final words');
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('Escape cancels a pending microphone start without dismissing the composer', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        const stop = vi.fn();
        let allowMicrophone!: () => void;
        const getUserMedia = vi.fn(() => new Promise(resolve => {
            allowMicrophone = () => resolve({ getTracks: () => [{ stop }] });
        }));
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
        const onDismiss = vi.fn();
        render(
            <div onKeyDown={onDismiss}>
                <VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} autoStart />
            </div>,
        );
        await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
        fireEvent.keyDown(screen.getByTestId('t-voice-btn'), { key: 'Escape' });
        expect(onDismiss).not.toHaveBeenCalled();
        await act(async () => { allowMicrophone(); });
        expect(stop).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('t-voice-btn')).toHaveAttribute('data-state', 'idle');
    });

    it('shows the server error and does not insert text', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/GetServer')
            ? new Response('{}', { status: 200, headers: JSON_HEADERS })
            : new Response(JSON.stringify({ code: 'unavailable', message: 'whisper.cpp was not found.' }), { status: 503, headers: JSON_HEADERS }))));
        const onTranscript = vi.fn();
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} />);
        const btn = screen.getByTestId('t-voice-btn');
        await act(async () => { fireEvent.click(btn); });
        act(() => { processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000) } }); });
        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(screen.getByTestId('t-voice-error').textContent).toMatch(/whisper\.cpp was not found/));
        expect(onTranscript).not.toHaveBeenCalled();
    });

    it('shows model download progress while the first clip waits for the model', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let finish!: (r: Response) => void;
        vi.stubGlobal('fetch', vi.fn((url: string) => (url.endsWith('/GetServer')
            ? Promise.resolve(new Response(JSON.stringify({ server: { voice: { download: { receivedBytes: 42, totalBytes: 100 } } } }), { status: 200, headers: JSON_HEADERS }))
            : new Promise<Response>(r => { finish = r; }))));
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} />);
        const btn = screen.getByTestId('t-voice-btn');
        await act(async () => { fireEvent.click(btn); });
        act(() => { processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000) } }); });
        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(screen.getByTestId('t-voice-download').textContent).toBe('42%'));
        expect(btn.getAttribute('aria-label')).toBe('Downloading speech model 42%…');
        await act(async () => { finish(new Response(JSON.stringify({ text: 'ok' }), { status: 200, headers: JSON_HEADERS })); });
        await waitFor(() => expect(btn.getAttribute('data-state')).toBe('idle'));
        expect(screen.queryByTestId('t-voice-download')).toBeNull();
    });

    it('toasts a failure once even though the toast context changes after each toast', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/GetServer')
            ? new Response('{}', { status: 200, headers: JSON_HEADERS })
            : new Response(JSON.stringify({ code: 'unavailable', message: 'whisper.cpp was not found.' }), { status: 503, headers: JSON_HEADERS }))));
        const added: string[] = [];
        function Host() {
            const [toasts, setToasts] = React.useState<ToastContextValue['toasts']>([]);
            const value: ToastContextValue = {
                toasts,
                removeToast: () => {},
                addToast: (message) => { added.push(message); setToasts(prev => [...prev, { id: String(prev.length), message, type: 'error' }]); },
            };
            return <ToastContext.Provider value={value}><VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} /></ToastContext.Provider>;
        }
        render(<Host />);
        const btn = screen.getByTestId('t-voice-btn');
        await act(async () => { fireEvent.click(btn); });
        act(() => { processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000) } }); });
        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(screen.getByTestId('t-voice-error')).toBeDefined());
        await act(async () => { await new Promise(r => setTimeout(r, 50)); });
        expect(added).toEqual(['whisper.cpp was not found.']);
    });
});

describe('VoiceDictationButton live preview', () => {
    it('streams previews of the phrase, then commits it on a pause, all while recording', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            applyRuntimeConfigPatch({ voiceDictationEnabled: true });
            let n = 0;
            vi.stubGlobal('fetch', vi.fn(async (url: string) => {
                if (url.endsWith('/GetServer')) return new Response(JSON.stringify({ server: { voice: { live: true } } }), { status: 200, headers: JSON_HEADERS });
                n++;
                return new Response(JSON.stringify({ text: n === 1 ? 'hello' : 'hello world' }), { status: 200, headers: JSON_HEADERS });
            }));
            const onPartial = vi.fn();
            const onTranscript = vi.fn();
            render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} onPartial={onPartial} />);
            const btn = screen.getByTestId('t-voice-btn');
            await act(async () => { fireEvent.click(btn); });
            await waitFor(() => expect(btn.getAttribute('data-state')).toBe('recording'));
            const speak = (level: number, chunks: number) => act(() => {
                for (let i = 0; i < chunks; i++) {
                    processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(level) } });
                }
            });
            speak(0.001, 1); // the room before the first word
            speak(0.2, 8); // 800 ms of speech
            await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
            await waitFor(() => expect(onPartial).toHaveBeenCalledWith('hello'));
            expect(onTranscript).not.toHaveBeenCalled();
            speak(0, 8); // pause: the phrase is committed
            await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('hello world'));
            expect(btn.getAttribute('data-state')).toBe('recording');
            await act(async () => { fireEvent.click(btn); });
            await waitFor(() => expect(btn.getAttribute('data-state')).toBe('idle'));
            // Nothing was said after the pause: stopping sends nothing more.
            expect(onTranscript).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows previews even when the server has no warm live engine', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            applyRuntimeConfigPatch({ voiceDictationEnabled: true });
            const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/GetServer') ? { server: { voice: { live: false } } } : { text: 'done' }), { status: 200, headers: JSON_HEADERS }));
            vi.stubGlobal('fetch', fetchMock);
            const onPartial = vi.fn();
            const onTranscript = vi.fn();
            render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} onPartial={onPartial} />);
            const btn = screen.getByTestId('t-voice-btn');
            await act(async () => { fireEvent.click(btn); });
            act(() => {
                for (let i = 0; i < 8; i++) processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(i ? 0.2 : 0.001) } });
            });
            await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
            expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/TranscribeVoice')).length).toBeGreaterThan(0);
            expect(onPartial).toHaveBeenCalledWith('done');
            await act(async () => { fireEvent.click(btn); });
            await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('done'));
        } finally {
            vi.useRealTimers();
        }
    });

    it('stop via controlRef waits for an already transcribing recording', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let resolveTranscribe!: (r: Response) => void;
        vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/GetServer')
            ? Promise.resolve(new Response('{}', { status: 200, headers: JSON_HEADERS }))
            : new Promise<Response>(r => { resolveTranscribe = r; })));
        const onTranscript = vi.fn();
        const onActiveChange = vi.fn();
        const controlRef: { current: { stop: () => Promise<boolean>; isActive: () => boolean } | null } = { current: null };
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} onActiveChange={onActiveChange} controlRef={controlRef} />);
        const btn = screen.getByTestId('t-voice-btn');
        expect(controlRef.current).not.toBeNull();

        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(btn.getAttribute('data-state')).toBe('recording'));
        expect(onActiveChange).toHaveBeenLastCalledWith(true);
        act(() => {
            processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000).fill(0.1) } });
        });
        // Stop: the clip goes to the server and the button waits on it.
        await act(async () => { fireEvent.click(btn); });
        await waitFor(() => expect(btn.getAttribute('data-state')).toBe('transcribing'));

        let completed = false;
        let stopped!: Promise<boolean>;
        act(() => { stopped = controlRef.current!.stop(); void stopped.then(() => { completed = true; }); });
        expect(completed).toBe(false);
        await act(async () => {
            resolveTranscribe(new Response(JSON.stringify({ text: 'late' }), { status: 200, headers: JSON_HEADERS }));
            expect(await stopped).toBe(true);
        });
        expect(onTranscript).toHaveBeenCalledWith('late');
        expect(onActiveChange).toHaveBeenLastCalledWith(false);
    });

    it('waits for the whole-recording pass after the phrases finish', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let finalResponse!: (response: Response) => void;
        let calls = 0;
        vi.stubGlobal('fetch', vi.fn((url: string) => {
            if (!url.endsWith('/TranscribeVoice')) return Promise.resolve(new Response('{}', { headers: JSON_HEADERS }));
            calls++;
            if (calls === 3) return new Promise<Response>(resolve => { finalResponse = resolve; });
            return Promise.resolve(new Response(JSON.stringify({ text: `phrase ${calls}` }), { headers: JSON_HEADERS }));
        }));
        const onTranscript = vi.fn();
        const onFinal = vi.fn();
        const controlRef: { current: { stop: () => Promise<boolean>; isActive: () => boolean } | null } = { current: null };
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={onTranscript} onFinal={onFinal} controlRef={controlRef} />);
        await act(async () => { fireEvent.click(screen.getByTestId('t-voice-btn')); });
        const phrase = () => act(() => {
            for (let i = 0; i < 16; i++) {
                processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(i < 8 ? 0.2 : 0) } });
            }
        });
        phrase();
        phrase();
        await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(2));
        let finished = false;
        let stopped!: Promise<boolean>;
        act(() => { stopped = controlRef.current!.stop(); void stopped.then(() => { finished = true; }); });
        await waitFor(() => expect(finalResponse).toBeDefined());
        expect(finished).toBe(false);
        await act(async () => {
            finalResponse(new Response(JSON.stringify({ text: 'complete transcript' }), { headers: JSON_HEADERS }));
            await stopped;
        });
        expect(onFinal).toHaveBeenCalledWith('complete transcript');
    });

    it('does not open the microphone after send cancels a pending permission request', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let grant!: (stream: MediaStream) => void;
        const trackStop = vi.fn();
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; })) },
        });
        const controlRef: { current: { stop: () => Promise<boolean>; isActive: () => boolean } | null } = { current: null };
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} controlRef={controlRef} />);
        fireEvent.click(screen.getByTestId('t-voice-btn'));
        expect(controlRef.current!.isActive()).toBe(true);
        await act(async () => { expect(await controlRef.current!.stop()).toBe(true); });
        await act(async () => { grant({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream); });
        expect(trackStop).toHaveBeenCalledOnce();
        expect(screen.getByTestId('t-voice-btn').getAttribute('data-state')).toBe('idle');
    });

    it('shows a live waveform while recording, then freezes it until transcription ends', async () => {
        applyRuntimeConfigPatch({ voiceDictationEnabled: true });
        let resolveTranscribe!: (r: Response) => void;
        vi.stubGlobal('fetch', vi.fn((url: string) => (url.endsWith('/GetServer')
            ? Promise.resolve(new Response('{}', { status: 200, headers: JSON_HEADERS }))
            : new Promise<Response>(r => { resolveTranscribe = r; }))));
        render(<VoiceDictationButton testIdPrefix="t" onTranscript={() => {}} />);
        const btn = screen.getByTestId('t-voice-btn');
        expect(screen.queryByTestId('t-voice-waveform')).toBeNull();

        await act(async () => { fireEvent.click(btn); });
        const wave = screen.getByTestId('t-voice-waveform');
        // Before speech: all dots.
        expect(wave.querySelectorAll('[data-bar="bar"]')).toHaveLength(0);
        expect(wave.querySelectorAll('[data-bar="dot"]').length).toBeGreaterThan(0);
        expect(btn.className).not.toContain('animate-pulse');

        act(() => { processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4000).fill(0.1) } }); });
        const bars = wave.querySelectorAll('[data-bar="bar"]');
        expect(bars).toHaveLength(2);
        // Newest bars sit at the right end, beside the mic.
        const dots = wave.querySelectorAll('circle, rect');
        expect(dots[dots.length - 1].getAttribute('data-bar')).toBe('bar');

        await act(async () => { fireEvent.click(btn); });
        expect(btn.getAttribute('data-state')).toBe('transcribing');
        expect(wave.getAttribute('data-frozen')).toBe('true');
        // Audio arriving after the stop does not move the frozen strip.
        act(() => { processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4000).fill(0.1) } }); });
        expect(wave.querySelectorAll('[data-bar="bar"]')).toHaveLength(2);

        await act(async () => { resolveTranscribe(new Response(JSON.stringify({ text: 'hi' }), { status: 200, headers: JSON_HEADERS })); });
        await waitFor(() => expect(screen.queryByTestId('t-voice-waveform')).toBeNull());
    });
});
