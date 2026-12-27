/**
 * Small features around a chat (`rust/core/src/chat_tools`): Quick Ask side
 * notes and the images of a chat.
 */

import { randomUUID } from 'node:crypto';
import type { AttachmentPayload } from './attachments';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const EXPORTS = ['chatToolRun', 'chatImageIdsBlock', 'chatImageAttachments', 'sideNoteFileName', 'NativeSideNotes'] as const;

/** The exact addon slice this capability requires. */
export type NativeChatToolsAddon = Pick<typeof Bindings, typeof EXPORTS[number]>;

let cached: NativeChatToolsAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeChatTools(): NativeChatToolsAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && EXPORTS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeChatToolsAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the chat tools capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

function run<T>(op: { op: string } & Record<string, unknown>): T {
    return JSON.parse(loadNativeChatTools().chatToolRun(JSON.stringify(op))) as T;
}

/** The selection a side note is about, with the text around it to find it again. */
export interface ChatSideNoteAnchor {
    selectedText: string;
    contextBefore: string;
    contextAfter: string;
    /** Identifies the selected text. */
    fingerprint: string;
}

export interface ChatSideNoteTurn {
    /** Absent on a first turn that only asked for an explanation. */
    question?: string;
    answer: string;
}

/** A short AI answer about a selection in a chat turn; never part of the chat. */
export interface ChatSideNote {
    id: string;
    processId: string;
    turnIndex: number;
    anchor: ChatSideNoteAnchor;
    question?: string;
    answer: string;
    /** Chip label: the start of the selection. */
    label: string;
    model?: string;
    /** The whole thread, once it has a follow-up; turn 0 repeats `question` and `answer`. */
    turns?: ChatSideNoteTurn[];
    createdAt: string;
}

/** The chip label of a selection. */
export function buildSideNoteLabel(selectedText: string): string {
    return run({ op: 'sideNoteLabel', text: selectedText });
}

/** Identifies the selected text when its turn renders again. */
export function fingerprintSelection(selectedText: string): string {
    return run({ op: 'fingerprint', text: selectedText });
}

/** A note's turns; one without a thread is its own question and answer. */
export function threadTurns(note: ChatSideNote): ChatSideNoteTurn[] {
    return note.turns?.length ? note.turns : [{ question: note.question, answer: note.answer }];
}

/** Name of a chat's side note file in {@link CHAT_SIDENOTES_DIR_NAME}. */
export function sidenoteFileName(processId: string): string {
    return loadNativeChatTools().sideNoteFileName(processId);
}

/** The side notes of every chat, one JSON file each; the newest 200 are kept. */
export class ChatSideNotesManager {
    constructor(private readonly dataDir: string) {}

    private of(workspaceId: string, processId: string): Bindings.NativeSideNotes {
        return new (loadNativeChatTools().NativeSideNotes)(this.dataDir, workspaceId, processId);
    }

    /** A chat's notes, oldest first; none when the file is missing or unreadable. */
    async list(workspaceId: string, processId: string): Promise<ChatSideNote[]> {
        return JSON.parse(await this.of(workspaceId, processId).list()) as ChatSideNote[];
    }

    async add(workspaceId: string, processId: string, note: Omit<ChatSideNote, 'id' | 'processId' | 'createdAt'>): Promise<ChatSideNote> {
        return JSON.parse(await this.of(workspaceId, processId).add(JSON.stringify(note), randomUUID(), new Date().toISOString())) as ChatSideNote;
    }

    /** Add an answered follow-up; null when the note is gone or its thread is full. */
    async appendTurn(workspaceId: string, processId: string, id: string, turn: ChatSideNoteTurn): Promise<ChatSideNote | null> {
        return JSON.parse(await this.of(workspaceId, processId).appendTurn(id, JSON.stringify(turn))) as ChatSideNote | null;
    }

    /** Whether there was a note to delete. */
    async delete(workspaceId: string, processId: string, id: string): Promise<boolean> {
        return this.of(workspaceId, processId).delete(id);
    }
}

// ============================================================================
// Chat images
// ============================================================================

const strings = (values: readonly unknown[]) => values.filter((value): value is string => typeof value === 'string');

/** The line that names a turn's images in its prompt; empty without images. */
export function chatImageIdsBlock(images: readonly unknown[] | undefined): string {
    return images?.length ? loadNativeChatTools().chatImageIdsBlock(strings(images)) : '';
}

/**
 * The chat's images with the given ids, as wire attachments. One unknown id
 * refuses them all, so a thread never starts with some of its images missing.
 */
export function chatImageAttachments(ids: readonly unknown[], images: readonly unknown[]): { attachments: AttachmentPayload[] } | { error: string } {
    const known = strings(images);
    const { attachments, error } = loadNativeChatTools().chatImageAttachments(JSON.stringify(ids), known);
    if (!attachments) return { error: error! };
    return { attachments: attachments.map(({ image, ...attachment }) => ({ ...attachment, dataUrl: known[image] })) };
}
