/**
 * N-API boundary tests for what the Teams and WhatsApp bridges save.
 *
 * `rust/core/tests/messaging_state.rs` pins the Rust to the TypeScript it
 * replaced; this checks what the wrapper adds: live user states, the images
 * behind each batch, error classes, and missing fields.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboundImage } from '../src/inbound-image-download';
import { loadNativeAddon } from '../src/loader';
import {
    MAX_MESSAGING_IMAGES, MAX_PENDING_IMAGE_CONTEXTS, PENDING_IMAGE_TTL_MS, PendingImages, PendingImagesError,
    type PendingImageScope, TeamsAttemptStore,
} from '../src/messaging-state';
import type * as Bindings from '../src/native-bindings';
import { NativeDatabase } from '../src/sqlite';

let dir: string;
const at = (name: string) => path.join(dir, name);
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'messaging-state-')); });
afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
});

const golden = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../rust/core/tests/fixtures/messaging_state/golden.json'), 'utf8'));

describe('Teams state', () => {
    it('keeps attempts in the shared database', () => {
        const db = new NativeDatabase(':memory:');
        const store = new TeamsAttemptStore(db, () => new Date('2026-01-01T00:00:00Z'));
        const id = store.start();
        store.phase(id, 'connected');
        store.event(id, 'inbound-skipped', 'own');
        store.poll(id, 'failure');
        store.finish(id, 'failed', 'polling');
        store.send(id, 'accepted');
        expect(new TeamsAttemptStore(db, () => new Date('2026-01-01T00:00:00Z')).list()).toEqual([expect.objectContaining({
            id, stage: 'connected', result: 'failed', failureCategory: 'polling', degraded: true,
            totals: { 'inbound-skipped': 1, 'poll-failed': 1 },
        })]);
        db.close();
    });
});

describe('PendingImages', () => {
    const scope: PendingImageScope = { platform: 'teams', conversationId: 'c', senderId: 's', workspaceId: 'ws', chatId: null };
    const image = () => ({}) as InboundImage;
    const refusal = (run: () => unknown) => {
        try { run(); } catch (error) { return error instanceof PendingImagesError ? error.code : error; }
        return undefined;
    };

    it('hands over the images themselves, in order, once', () => {
        const pending = new PendingImages();
        const [a, b, c] = [image(), image(), image()];
        expect(pending.add(scope, 'm1', [a, b])).toEqual({ duplicate: false });
        expect(pending.add(scope, 'm1', [a, b])).toEqual({ duplicate: true });
        pending.add(scope, 'm2', [c]);
        expect([pending.has(scope), pending.count(scope)]).toEqual([true, 3]);
        const taken = pending.take(scope)!;
        expect([taken[0] === a, taken[1] === b, taken[2] === c, taken.length]).toEqual([true, true, true, 3]);
        expect([pending.has(scope), pending.take(scope)]).toEqual([false, undefined]);
    });

    it('drops the images of every batch that ends', () => {
        vi.useFakeTimers();
        const pending = new PendingImages();
        const held = () => (pending as unknown as { images: Map<number, unknown> }).images.size;
        pending.add(scope, 'm1', [image()]);
        expect(refusal(() => pending.take({ ...scope, chatId: 'p' }))).toBe('binding-changed');
        expect(held()).toBe(0);
        pending.add(scope, 'm2', [image()]);
        vi.advanceTimersByTime(PENDING_IMAGE_TTL_MS);
        expect(refusal(() => pending.add(scope, 'm3', [image()]))).toBe('expired');
        expect(held()).toBe(0);
        pending.add(scope, 'm4', [image()]);
        pending.discardConversation(scope);
        expect(held()).toBe(0);
        pending.add(scope, 'm5', [image()]);
        pending.dispose();
        expect(held()).toBe(0);
        expect(refusal(() => pending.add(scope, 'm6', [image()]))).toBe('cancelled');
    });

    it('states the limits Rust applies', () => {
        const rules = (loadNativeAddon() as unknown as typeof Bindings).pendingImageRules();
        expect([rules.maxImages, rules.ttlMs, rules.maxContexts]).toEqual([MAX_MESSAGING_IMAGES, PENDING_IMAGE_TTL_MS, MAX_PENDING_IMAGE_CONTEXTS]);
        for (const { code, message } of golden.pending.messages) expect(new PendingImagesError(code).message).toBe(message);
    });
});
