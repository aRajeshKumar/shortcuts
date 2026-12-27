/**
 * Replays `rust/core/tests/fixtures/{plugins,plugin_store}/golden.json` (what
 * coc's pre-port plugin store TypeScript did) through the coc-native wrappers. Path-shaped
 * and folder cases run on POSIX only: the golden's paths use `/` and the
 * trees hold symlinks.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { extractGitHubTarball, isPluginEnabled, PluginService, readPluginsState } from '../src/plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Case = Record<string, any>;
const golden: { trees: Record<string, Record<string, unknown>>; cases: Case[] } = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../rust/core/tests/fixtures/plugins/golden.json'), 'utf-8'));
const cases = (op: string) => golden.cases.filter(c => c.op === op);
const posix = process.platform !== 'win32';

/** Key order counts: compare JSON text. */
const text = (value: unknown) => JSON.stringify(value === undefined ? null : value);

async function outcome(fn: () => unknown): Promise<unknown> {
    try {
        return { ok: await fn() };
    } catch (error) {
        return { error: (error as Error).message, name: (error as Error).name };
    }
}

function build(root: string, tree: Record<string, any>): void {
    for (const [rel, spec] of Object.entries(tree)) {
        const full = path.join(root, ...rel.split('/'));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        if (typeof spec === 'string') fs.writeFileSync(full, spec);
        else if (spec?.dir) fs.mkdirSync(full, { recursive: true });
        else if (spec?.link) fs.symlinkSync(spec.link, full);
        else fs.writeFileSync(full, JSON.stringify(spec));
    }
}

function snapshot(dir: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const walk = (abs: string, rel: string) => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
        if (entries.length === 0 && rel) out[rel] = { dir: true };
        for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const childAbs = path.join(abs, e.name);
            const childRel = rel ? `${rel}/${e.name}` : e.name;
            if (e.isSymbolicLink()) out[childRel] = { link: fs.readlinkSync(childAbs) };
            else if (e.isDirectory()) walk(childAbs, childRel);
            else out[childRel] = { text: fs.readFileSync(childAbs, 'utf-8'), exec: (fs.statSync(childAbs).mode & 0o111) !== 0 };
        }
    };
    walk(dir, '');
    return out;
}

async function withRoot<T>(fn: (root: string) => Promise<T>): Promise<T> {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-plugins-boundary-')));
    try { return await fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const unsub = (value: unknown, root: string) => JSON.parse(text(value).split(root).join('<ROOT>'));

describe('plugins boundary: state', () => {
    it('reads and normalizes state.json, and looks up enablement', async () => {
        for (const c of cases('state')) {
            await withRoot(async root => {
                if (c.raw !== null) fs.writeFileSync(path.join(root, 'state.json'), c.raw);
                expect(text(await readPluginsState(root)), String(c.raw)).toBe(text(c.result));
            });
        }
        for (const c of cases('setEnabled')) {
            for (const [id, projectId, chatId, expected] of c.checks) {
                expect(isPluginEnabled(c.enablement, id, { projectId: projectId ?? undefined, chatId: chatId ?? undefined })).toBe(expected);
            }
        }
    });
});

describe.skipIf(!posix)('plugins boundary: folders', () => {
    it('extracts GitHub tarballs', async () => {
        for (const c of cases('extractGitHubTarball')) {
            await withRoot(async root => {
                const actual = await outcome(() => extractGitHubTarball(Buffer.from(c.gz, 'base64'), path.join(root, 'out'), { subdir: c.subdir ?? undefined }));
                expect(unsub(actual, root), c.name).toEqual(c.result);
                expect(snapshot(root), c.name).toEqual(c.snapshot);
            });
        }
    });
});

/** How each recorded operation is called. */
const calls: Record<string, (s: PluginService, a: any) => Promise<unknown>> = {
    addMarketplace: (s, a) => s.addMarketplace(a.spec), refreshMarketplace: (s, a) => s.refreshMarketplace(a.name),
    removeMarketplace: (s, a) => s.removeMarketplace(a.name, a), setMarketplaceAutoUpdate: (s, a) => s.setMarketplaceAutoUpdate(a.name, a.autoUpdate),
    browse: (s, a) => s.browse(a.marketplace), preview: (s, a) => s.preview(a.id), install: (s, a) => s.install(a.spec),
    checkUpdates: (s, a) => s.checkUpdates(a), update: (s, a) => s.update(a.id), remove: (s, a) => s.remove(a.id, a),
    setAutoUpdate: (s, a) => s.setAutoUpdate(a.autoUpdate), setEnabled: (s, a) => s.setEnabled(a.id, a.scope, a.enabled, a.key, a.allowUninstalled),
};

const scenarios: Case[] = JSON.parse(fs.readFileSync(path.join(__dirname, '../rust/core/tests/fixtures/plugin_store/golden.json'), 'utf-8'));

describe.skipIf(!posix)('plugins boundary: the store', () => {
    it.each(scenarios.map(s => [s.name, s]))('replays %s', async (_name, scenario) => {
        await withRoot(async root => {
            build(root, scenario.files);
            let requests: Case[] = [];
            const service = new PluginService(root, {
                tokenFor: async url => scenario.tokens[url] ?? {},
                now: () => new Date('2026-12-12T00:00:00Z'),
                fetch: async (url, { headers }) => {
                    const found = requests.find(r => r.url === url);
                    expect(headers, url).toEqual(found?.headers);
                    return { status: found!.status, body: Buffer.from(found!.body, 'base64') };
                },
            });
            for (const step of scenario.steps) {
                requests = step.requests;
                const args = JSON.parse(text(step.args).split('<ROOT>').join(root));
                const what = `${step.op} ${text(step.args)}`;
                expect(text(unsub(await outcome(() => calls[step.op](service, args)), root)), what).toBe(text(step.result));
                const state = path.join(root, 'plugins', 'state.json');
                expect(fs.existsSync(state) ? fs.readFileSync(state, 'utf8').split(root).join('<ROOT>') : null, what).toBe(step.state);
            }
        });
    });
});

describe('plugins boundary: the store\'s host functions', () => {
    it('throws what they threw, and runs the next change', async () => {
        await withRoot(async root => {
            const signedOut = new TypeError('sign in first');
            const offline = new Error('offline');
            let token = async (): Promise<object> => { throw signedOut; };
            const service = new PluginService(root, { tokenFor: () => token(), fetch: async () => { throw offline; } });
            const refused = service.install('acme/x').catch(e => e);
            const next = service.setAutoUpdate(true);
            expect(await refused).toBe(signedOut);
            await next;
            token = async () => ({});
            expect(await service.install('acme/x').catch(e => e)).toBe(offline);
            expect(await service.settings()).toEqual({ autoUpdate: true });
        });
    });
});
