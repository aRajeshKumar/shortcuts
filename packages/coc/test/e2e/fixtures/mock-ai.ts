/**
 * The scripted agent of the browser tests: the fake Copilot CLI asks it what happens in each turn
 * (`serveTurns` in without-node.ts). It answers "AI response text" unless a test scripts the turn, with
 * helpers for streamed text and tool calls.
 */


/** What a provider reports about one tool call. */
interface ToolEvent {
    type: 'tool-start' | 'tool-complete' | 'tool-failed' | 'tool-progress';
    toolCallId: string;
    toolName?: string;
    parentToolCallId?: string;
    parameters?: Record<string, unknown>;
    result?: string;
    error?: string;
    progressMessage?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TurnScript = (...args: any[]) => unknown;

/** A function whose answers a test sets. */
export interface MockFnHandle {
    (...args: unknown[]): unknown;
    calls: unknown[][];
    mockResolvedValue(value: unknown): MockFnHandle;
    mockResolvedValueOnce(value: unknown): MockFnHandle;
    mockImplementation(impl: TurnScript): MockFnHandle;
    mockImplementationOnce(impl: TurnScript): MockFnHandle;
    /** Back to the first answer. */
    mockReset(): MockFnHandle;
}

/** Prompts for a title: they don't use up an answer that a test set for its own next turn. */
function isBackgroundPrompt(prompt: string | undefined): boolean {
    return !!prompt && (prompt.startsWith('Summarise the following conversation as a short title') || prompt.startsWith('Generate a title for:'));
}

function createTurnMock(initial: TurnScript): MockFnHandle {
    let current = initial;
    const once: TurnScript[] = [];
    const fn = ((...args: unknown[]) => {
        fn.calls.push(args);
        const { prompt } = (args[0] ?? {}) as { prompt?: string };
        return (once.length > 0 && !isBackgroundPrompt(prompt) ? once.shift()! : current)(...args);
    }) as MockFnHandle;
    fn.calls = [];
    fn.mockResolvedValue = value => fn.mockImplementation(() => Promise.resolve(value));
    fn.mockResolvedValueOnce = value => fn.mockImplementationOnce(() => Promise.resolve(value));
    fn.mockImplementation = impl => { current = impl; return fn; };
    fn.mockImplementationOnce = impl => { once.push(impl); return fn; };
    fn.mockReset = () => {
        fn.calls = [];
        once.length = 0;
        current = initial;
        return fn;
    };
    return fn;
}

// ---------------------------------------------------------------------------
// Chunk Gate (for intermediate streaming verification)
// ---------------------------------------------------------------------------

export interface ChunkGate {
    /**
     * Unblocks the next pending chunk, then yields so onStreamingChunk fires
     * before returning. The Playwright expect() timeout handles SSE propagation.
     */
    releaseNext(): Promise<void>;
    /** Release all remaining chunks at once (cleanup / error paths). */
    releaseAll(): void;
    /** Number of chunks released so far. */
    readonly released: number;
}

// ---------------------------------------------------------------------------
// Mock Tool Event
// ---------------------------------------------------------------------------

/** A tool that CoC gives the agent in a turn. */
export interface MockTool {
    name: string;
    description?: string;
    handler(args: object): Promise<any>;
}

/** A tool event of a turn, sent after an optional wait. */
export type MockToolEvent = ToolEvent & {
    /** Optional milliseconds to wait before firing this event */
    delayMsBefore?: number;
};

// ---------------------------------------------------------------------------
// Mock AI Service
// ---------------------------------------------------------------------------

export interface E2EMockAIControls {
    mockSendMessage: MockFnHandle;
    /** Reset all mocks to their default state */
    resetAll: () => void;
    /**
     * Returns a turn that calls
     * onStreamingChunk for each chunk with an optional inter-chunk delay,
     * then resolves with a success result.
     */
    createStreamingResponse(
        chunks: string[],
        options?: { delayMs?: number; finalResponse?: string; sessionId?: string },
    ): (...args: unknown[]) => Promise<unknown>;
    /**
     * Returns a turn that fires
     * onToolEvent for each MockToolEvent (with optional per-event delay),
     * then resolves with a success result.
     */
    createToolCallResponse(
        events: MockToolEvent[],
        options?: { finalResponse?: string; sessionId?: string },
    ): (...args: unknown[]) => Promise<unknown>;
    /**
     * Returns a gated streaming implementation where each chunk is held
     * until the test explicitly calls `gate.releaseNext()`. This allows
     * asserting exact DOM state after each individual chunk.
     */
    createGatedStreamingResponse(
        chunks: string[],
        options?: { finalResponse?: string; sessionId?: string },
    ): { implementation: (...args: unknown[]) => Promise<unknown>; gate: ChunkGate };
}

export function createE2EMockAI(): E2EMockAIControls {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const mockSendMessage = createTurnMock(() => Promise.resolve({ success: true, response: 'AI response text', sessionId: 'session-123' }));
    let activeGate: ChunkGate | null = null;

    const resetAll = () => {
        activeGate?.releaseAll();
        activeGate = null;
        mockSendMessage.mockReset();
    };

    function createStreamingResponse(
        chunks: string[],
        streamOpts?: { delayMs?: number; finalResponse?: string; sessionId?: string },
    ): (...args: unknown[]) => Promise<unknown> {
        return async (...args: unknown[]) => {
            const opts = args[0] as Record<string, unknown> | undefined;
            const onChunk = opts?.onStreamingChunk as ((chunk: string) => void) | undefined;
            const delayMs = streamOpts?.delayMs ?? 0;

            for (const chunk of chunks) {
                if (delayMs > 0) await sleep(delayMs);
                onChunk?.(chunk);
            }

            return {
                success: true,
                response: streamOpts?.finalResponse ?? chunks.join(''),
                sessionId: streamOpts?.sessionId ?? 'session-123',
            };
        };
    }

    function createToolCallResponse(
        events: MockToolEvent[],
        toolOpts?: { finalResponse?: string; sessionId?: string },
    ): (...args: unknown[]) => Promise<unknown> {
        return async (...args: unknown[]) => {
            const opts = args[0] as Record<string, unknown> | undefined;
            const onEvent = opts?.onToolEvent as ((event: Record<string, unknown>) => void) | undefined;

            for (const evt of events) {
                if (evt.delayMsBefore && evt.delayMsBefore > 0) await sleep(evt.delayMsBefore);
                const { delayMsBefore: _dropped, ...eventPayload } = evt;
                onEvent?.(eventPayload as Record<string, unknown>);
            }

            return {
                success: true,
                response: toolOpts?.finalResponse ?? '',
                sessionId: toolOpts?.sessionId ?? 'session-123',
            };
        };
    }

    function createGatedStreamingResponse(
        chunks: string[],
        gatedOpts?: { finalResponse?: string; sessionId?: string },
    ): { implementation: (...args: unknown[]) => Promise<unknown>; gate: ChunkGate } {
        const gates = chunks.map(() => {
            let resolve!: () => void;
            const promise = new Promise<void>((r) => { resolve = r; });
            return { promise, resolve };
        });
        let releasedCount = 0;

        const implementation = async (...args: unknown[]) => {
            const opts = args[0] as Record<string, unknown> | undefined;
            const onChunk = opts?.onStreamingChunk as ((chunk: string) => void) | undefined;

            for (let i = 0; i < chunks.length; i++) {
                await gates[i].promise;
                onChunk?.(chunks[i]);
            }

            return {
                success: true,
                response: gatedOpts?.finalResponse ?? chunks.join(''),
                sessionId: gatedOpts?.sessionId ?? 'session-123',
            };
        };

        const gate: ChunkGate = {
            releaseNext: async () => {
                if (releasedCount < gates.length) {
                    gates[releasedCount].resolve();
                    releasedCount++;
                    await sleep(0);
                }
            },
            releaseAll: () => {
                for (let i = releasedCount; i < gates.length; i++) {
                    gates[i].resolve();
                }
                releasedCount = gates.length;
            },
            get released() { return releasedCount; },
        };

        activeGate = gate;
        return { implementation, gate };
    }

    return {
        mockSendMessage,
        resetAll,
        createStreamingResponse,
        createToolCallResponse,
        createGatedStreamingResponse,
    };
}
