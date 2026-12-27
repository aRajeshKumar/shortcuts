/**
 * The Ralph grilling state, run natively (`rust/core/src/ralph/grilling.rs`):
 * the interview's `grilling.json` beside the session record, and reconciling it
 * with the synthesized `## Goal` artifact under the workspace's managed
 * `notes/Plans`.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { decode, encode, rethrowStoreError } from './ralph-internals';

/** The slice of the addon this capability needs. */
export interface NativeRalphGrillingAddon {
    ralphGrillingGoalRevision: typeof Bindings.ralphGrillingGoalRevision;
    ralphGrillingExtractGoalSpec: typeof Bindings.ralphGrillingExtractGoalSpec;
    ralphGrillingGoalPath: typeof Bindings.ralphGrillingGoalPath;
    ralphGrillingRun: typeof Bindings.ralphGrillingRun;
}

const ADDON_FUNCTIONS: readonly (keyof NativeRalphGrillingAddon)[] = [
    'ralphGrillingGoalRevision',
    'ralphGrillingExtractGoalSpec',
    'ralphGrillingGoalPath',
    'ralphGrillingRun',
];

let cached: NativeRalphGrillingAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeRalphGrilling(): NativeRalphGrillingAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeRalphGrillingAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the Ralph grilling capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

export interface RalphGoalReadiness {
    path: string;
    revision: string;
    turnIndex: number;
}

export interface RalphGrillingState {
    workspaceId: string;
    sessionId: string;
    processId: string;
    goal?: RalphGoalReadiness;
    synthesisTurnIndex?: number;
    start?: {
        taskId: string;
        goalSpec: string;
        status: 'admitting' | 'admitted' | 'rejected';
        targetKey?: string;
        execution?: { workspaceId: string; sessionId: string; processId: string; remote: boolean };
    };
}

/** The process fields the reconcile and projection read. */
export interface RalphGrillingProcessView {
    id: string;
    status?: string;
    pendingAskUser?: unknown;
    conversationTurns?: ReadonlyArray<{
        role?: string;
        turnIndex?: number;
        content?: string;
        streaming?: boolean;
        displayOnly?: boolean;
    }>;
}

/** Rethrows a tagged native failure as the error the TypeScript threw. */
function rethrow(err: unknown): never {
    const message = err instanceof Error ? err.message : String(err);
    const grilling = /^\[ralph-grilling:(json|zod)\] ([\s\S]*)$/.exec(message);
    if (grilling) {
        // JSON.parse throws the engine's own SyntaxError for the file text.
        if (grilling[1] === 'json') {
            JSON.parse(grilling[2]);
            throw new Error('Ralph grilling state is not valid JSON');
        }
        const error = new Error(grilling[2]) as Error & { issues?: unknown };
        error.name = 'ZodError';
        error.issues = JSON.parse(grilling[2]);
        throw error;
    }
    rethrowStoreError(err);
}

async function run<T>(dataDir: string, op: Record<string, unknown>): Promise<T> {
    let raw: string;
    try {
        raw = await loadNativeRalphGrilling().ralphGrillingRun(dataDir, encode(op));
    } catch (err) {
        rethrow(err);
    }
    return decode<T>(raw);
}

function view(process: RalphGrillingProcessView) {
    return {
        id: process.id,
        status: process.status,
        pendingAskUser: !!process.pendingAskUser,
        conversationTurns: process.conversationTurns?.map(turn => ({
            role: turn.role, turnIndex: turn.turnIndex, content: turn.content,
            streaming: turn.streaming, displayOnly: turn.displayOnly,
        })),
    };
}

/** Separate from the execution journal's completion receipt and iteration state. */
export class RalphGrillingStore {
    constructor(private readonly dataDir: string) {}

    goalPath(workspaceId: string, sessionId: string): string {
        try {
            return loadNativeRalphGrilling().ralphGrillingGoalPath(this.dataDir, workspaceId, sessionId);
        } catch (err) {
            rethrow(err);
        }
    }

    async read(workspaceId: string, sessionId: string): Promise<RalphGrillingState | undefined> {
        return run(this.dataDir, { op: 'read', ws: workspaceId, sid: sessionId });
    }

    async write(state: RalphGrillingState): Promise<void> {
        await run(this.dataDir, { op: 'write', state });
    }

    async validatedGoal(state: RalphGrillingState): Promise<string | undefined> {
        return run(this.dataDir, { op: 'validatedGoal', state });
    }
}

/**
 * Persists only a finished synthesis, never an interview turn or pending
 * question. `patch` (null: no update) is the metadata the caller spreads
 * over the process metadata.
 */
export async function reconcileRalphGrillingGoal(dataDir: string, input: {
    workspaceId: string;
    sessionId: string;
    process: RalphGrillingProcessView;
}): Promise<{ state: RalphGrillingState | undefined; patch: { ralphGoal: RalphGoalReadiness | null; goalFilePath?: string } | null }> {
    return run(dataDir, { op: 'reconcile', ws: input.workspaceId, sid: input.sessionId, process: view(input.process) });
}
