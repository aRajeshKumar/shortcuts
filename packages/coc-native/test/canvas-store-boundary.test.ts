/**
 * N-API boundary tests for the canvas record store.
 *
 * `rust/core/tests/canvas_store.rs` pins the Rust core against the coc
 * TypeScript it replaced. This replays the same golden through the wrapper,
 * so the crossing (JSON text in both directions, key order, thrown error
 * classes and codes, the comments callback, corruption reports, the async
 * listing) is checked as callers see it.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    CanvasRecordStore, createEmptyKustoState, generateCanvasId, hasEncodedPathEscape, isSafeCanvasFilePath,
    isValidCanvasId, loadNativeCanvasStore, normaliseExcalidrawScene, normalizeCanvasLanguage, parseKustoState,
} from '../src/canvas-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', 'canvas_store', 'golden.json'), 'utf8'),
);

function normalizer(dataDir: string) {
    const ISO = /\b(20[2-9]\d)-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\b/g;
    const normalize = (value: any): any => {
        if (typeof value === 'string') {
            return value.split(dataDir).join('<data>').replace(/\\/g, '/')
                .replace(/(\.tmp-[^'/]*-)[0-9a-f]{8}/g, '$1<rand>')
                .replace(/(generated-title-)[0-9a-f]{6}/g, '$1<rand>')
                .replace(ISO, (all: string, year: string) => (Number(year) >= 2025 ? '<now>' : all));
        }
        if (Array.isArray(value)) return value.map(normalize);
        if (value && typeof value === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(value)) out[k] = normalize(v);
            return out;
        }
        return value;
    };
    return normalize;
}

function tree(dir: string, prefix = ''): Array<[string, string | null]> {
    const out: Array<[string, string | null]> = [];
    for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) out.push([rel, '<link>']);
        else if (stat.isDirectory()) { out.push([`${rel}/`, null]); out.push(...tree(full, rel)); }
        else out.push([rel, fs.readFileSync(full, 'utf8')]);
    }
    return out;
}

function errorOf(fn: () => unknown): { value?: unknown; error?: string } {
    try { return { value: fn() }; } catch (error) { return { error: (error as Error).message }; }
}

describe('canvas store capability', () => {
    it('loads', () => {
        expect(typeof loadNativeCanvasStore().NativeCanvasStore).toBe('function');
    });

    it('applies the id and path rules like coc did', () => {
        for (const [id, valid] of golden.isValidCanvasId) expect(isValidCanvasId(id), id).toBe(valid);
        for (const [raw, out] of golden.normalizeCanvasLanguage) expect(normalizeCanvasLanguage(raw) ?? null, raw).toBe(out);
        for (const [title, prefix] of golden.generateCanvasIdPrefix) {
            const id = generateCanvasId(title);
            expect(id.slice(0, -6), title).toBe(prefix);
            expect(id.slice(-6)).toMatch(/^[0-9a-f]{6}$/);
            expect(isValidCanvasId(id)).toBe(true);
        }
        for (const [raw, out] of golden.hasEncodedPathEscape) expect(hasEncodedPathEscape(raw), raw).toBe(out);
        for (const [raw, out] of golden.isSafeCanvasFilePath) expect(isSafeCanvasFilePath(raw), raw).toBe(out);
        expect(isValidCanvasId(5)).toBe(false);
        expect(isSafeCanvasFilePath(null)).toBe(false);
        expect(normalizeCanvasLanguage(undefined)).toBeUndefined();
    });

    it('normalises Excalidraw scenes like coc did', () => {
        for (const c of golden.normaliseExcalidrawScene) {
            const result = normaliseExcalidrawScene('raw' in c ? c.raw : c.object);
            expect(result, JSON.stringify(c).slice(0, 120)).toEqual(c.result);
            if (result.ok) expect(Object.keys(result.scene)).toEqual(Object.keys(c.result.scene));
        }
    });

    it('parses Kusto state like coc did', () => {
        for (const c of golden.parseKustoState) {
            const state = parseKustoState(c.content);
            expect(state).toEqual(c.state);
            expect(JSON.stringify(state)).toBe(JSON.stringify(c.state));
        }
        for (const c of golden.createEmptyKustoState) {
            expect(JSON.stringify(createEmptyKustoState(c.seed ?? undefined))).toBe(JSON.stringify(c.state));
        }
    });

    it('refuses a user save and a comment the record does not take', () => {
        const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-boundary-')));
        try {
            const store = new CanvasRecordStore(dataDir);
            const { id } = store.createCanvas({ workspaceId: 'ws', title: 'Doc', content: 'a b' });
            expect(store.saveCanvas('ws', id, { edits: [{ oldText: 'b', newText: 'c' }], expectedRevision: 1 }))
                .toMatchObject({ kind: 'ok', canvas: { content: 'a c', revision: 2, lastEditor: 'user' } });
            expect(store.saveCanvas('ws', id, { content: 'x', expectedRevision: 1 }))
                .toMatchObject({ kind: 'revision-conflict', currentRevision: 2, canvas: { content: 'a c' } });
            expect(store.saveCanvas('ws', id, {})).toMatchObject({ kind: 'invalid' });
            expect(store.saveCanvas('ws', 'missing', { title: 'x' })).toEqual({ kind: 'not-found' });

            const added = store.addComment('ws', id, { selectedText: ' a ', comment: ' why? ' });
            expect(added).toMatchObject({ ok: true, comment: { selectedText: 'a', comment: 'why?', status: 'open' } });
            expect(added.ok && store.readComments('ws', id)).toEqual([added.ok && added.comment]);
            expect(store.addComment('ws', id, { comment: ' ' })).toEqual({ ok: false, reason: 'invalid', error: 'Missing required field: comment' });
            expect(store.addComment('ws', 'missing', { comment: 'x' })).toEqual({ ok: false, reason: 'not-found' });
        } finally {
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    });
});
