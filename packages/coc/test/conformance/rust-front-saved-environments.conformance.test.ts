/**
 * Saved environments: the answers and the files. No answer has a secret value. Runs with
 * COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { waitForChange } from '../helpers/watch-changes';
import { expectLogged } from './answer-log';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const why = rustFrontUnavailable();

type Body = Record<string, unknown>;

const SECRET = 'n0t-to-be-shown';

describe.skipIf(why !== undefined)(`Rust front saved environments${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    /** The ids of the environments made. */
    const ids: string[] = [];
    let log: unknown[];

    beforeAll(async () => { front = await startRustFront(); }, 180_000);
    afterAll(async () => { await front?.close(); });

    /** The environment ids as `<n>`, and no times. */
    const plain = (text: string) => ids.reduce((all, id, n) => all.replaceAll(id, `<${n}>`), text)
        .replace(/"20\d\d-[^"]*Z"/g, '"<now>"');
    const files = () => ['environments.json', 'environments-secrets.json'].map(name => {
        const file = path.join(front.dataDir, name);
        return fs.existsSync(file) ? JSON.parse(plain(fs.readFileSync(file, 'utf8'))) as Body : undefined;
    });
    /** Asks the server. `<n>` in a request is the nth environment. */
    const ask = async (method: string, body: Body, status = 200): Promise<Body> => {
        const res = await fetch(`${front.url}/rpc/coc.v1.ProjectService/${method}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body).replace(/<(\d+)>/g, (_, n: string) => ids[Number(n)]),
        });
        const text = await res.text();
        expect(text).not.toContain(SECRET);
        const made = (JSON.parse(text) as { environment?: { id: string } }).environment?.id;
        if (method === 'CreateSavedEnvironment' && made) {
            expect(made).toMatch(/^env_[0-9a-f]{12}$/);
            ids.push(made);
        }
        const asked = `${method} ${JSON.stringify(body)}`;
        expect(res.status, asked).toBe(status);
        const json = JSON.parse(plain(text)) as Body;
        log.push([asked.slice(0, 200), status, json]);
        return json;
    };

    beforeEach(() => { log = []; });
    afterEach(() => expectLogged([...log, files()]));

    it('creates, lists, changes and deletes them', async () => {
        await ask('ListSavedEnvironments', {});
        await ask('CreateSavedEnvironment', {
            environment: {
                id: 'ignored', name: ' Wéb ', secretNames: ['IGNORED'], variables: { STAGE: 'dev "é"', TOKEN: 'plain', EMPTY: '' },
                repos: [
                    { repoUrl: 'https://github.com/O/App.git', command: ' npm ci ', copy: [' .env ', '', 'b'] }, { repoUrl: 'git@github.com:o/app', command: 'twice' },
                    { repoUrl: ' not a url ', copy: ['x'] }, { repoUrl: 'github.com/o/empty' },
                ],
            },
            secrets: { TOKEN: SECRET, _b: '' },
        });
        for (const name of ['b', 'A', 'á', 'Z', '10', '9']) {await ask('CreateSavedEnvironment', { environment: { name } });}
        await ask('ListSavedEnvironments', {});
        const change = (environment: Body, updateMask: string, more: Body = {}) => ask('UpdateSavedEnvironment', { environment: { id: '<0>', ...environment }, updateMask, ...more });
        await change({ name: 'Not in the mask' }, '');
        await change({ name: ' Renamed ' }, 'name');
        await change({ variables: { STAGE: 'ci', NEW: '1' } }, 'variables');
        await change({ repos: [{ repoUrl: 'https://github.com/o/app', command: 'make' }, { repoUrl: 'https://github.com/o/two', copy: ['c'] }] }, 'repos');
        await change({}, '', { setSecrets: { KEY: SECRET, A1: SECRET }, removeSecrets: ['TOKEN', 'none', 'KEY'] });
        await change({}, 'repos,variables', { removeSecrets: ['KEY', 'A1', '_b'] });
        await ask('DeleteSavedEnvironment', { id: '<1>' });
        await ask('DeleteSavedEnvironment', { id: '<1>' }, 404);
        await ask('ListSavedEnvironments', {});
    });

    it('refuses what does not fit', async () => {
        await ask('CreateSavedEnvironment', { environment: { name: 'Limits' } });
        const id = `<${ids.length - 1}>`;
        const names = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`V${n}`, SECRET]));
        for (const body of [
            {}, { environment: {} }, { environment: { name: '😀'.repeat(41) } }, { environment: { name: 'x', variables: { '1A': '' } } }, { environment: { name: 'x', variables: { ['a'.repeat(129)]: '' } } },
            { environment: { name: 'x', variables: { A: 'é'.repeat(8193) } } }, { environment: { name: 'x', repos: [{ repoUrl: 'r', command: 'x'.repeat(2001) }] } },
            { environment: { name: 'x' }, secrets: { 'a b': SECRET } }, { environment: { name: 'x' }, secrets: { A: SECRET.repeat(600) } },
            { environment: { name: 'x', variables: { A: '' } }, secrets: names(100) },
        ]) {await ask('CreateSavedEnvironment', body, 400);}
        await ask('CreateSavedEnvironment', { environment: { name: '😀'.repeat(40), variables: { A: '' } }, secrets: names(99) });
        await ask('UpdateSavedEnvironment', {}, 400);
        await ask('UpdateSavedEnvironment', { environment: { name: 'x' }, updateMask: 'name' }, 400);
        await ask('UpdateSavedEnvironment', { environment: { id: 'env_000000000000' }, updateMask: 'name' }, 404);
        await ask('UpdateSavedEnvironment', { environment: { id: 'env_000000000000' }, updateMask: 'secretNames,name,id' }, 400);
        await ask('UpdateSavedEnvironment', { environment: { id }, updateMask: 'name' }, 400);
        await ask('UpdateSavedEnvironment', { environment: { id }, setSecrets: { '1': SECRET } }, 400);
    });

    it('detaches the projects of a deleted one, and open pages hear of them', async () => {
        await ask('CreateSavedEnvironment', { environment: { name: 'Shared' } });
        const id = `<${ids.length - 1}>`;
        for (const name of ['One', 'Two']) {
            await ask('CreateProject', { name });
            await ask('UpdateProject', { project: { id: `group-${name.toLowerCase()}`, savedEnvironmentId: id }, updateMask: 'savedEnvironmentId' });
        }
        await ask('UpdateProject', { project: { id: 'group-one', savedEnvironmentId: 'env_000000000000' }, updateMask: 'savedEnvironmentId' }, 400);
        const listed = (await ask('ListSavedEnvironments', {})).environments as Array<{ id: string; projectIds?: string[] }>;
        expect(listed.find(e => e.id === id)?.projectIds).toEqual(['group-one', 'group-two']);
        await ask('UpdateSavedEnvironment', { environment: { id, name: 'Still shared' }, updateMask: 'name' });
        let deleted: Promise<unknown> | undefined;
        await waitForChange(front.url, 'projects', () => (deleted = ask('DeleteSavedEnvironment', { id })), () => true);
        await deleted;
        for (const project of ['group-one', 'group-two']) {
            expect((await ask('GetProject', { id: project })).project).not.toHaveProperty('savedEnvironmentId');
        }
    });
});
