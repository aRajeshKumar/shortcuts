/**
 * The account methods of SettingService in both codecs: the answers and files are those of the
 * snapshots. No request here reaches a real provider: the Azure CLI is a script, and the GitHub hosts
 * do not exist. rust/server/tests/account_sign_in.rs has the rest. Runs with
 * COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectLogged, loggedAnswer } from './answer-log';
import { fromJsonString, toBinary, type DescMessage } from '@bufbuild/protobuf';
import { SettingService } from '@plusplusoneplusplus/coc-api';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front' : rustFrontUnavailable();

type Method = 'listAccounts' | 'updateAccount' | 'createAccount' | 'deleteAccount' | 'checkAccountAccess' | 'getAccountSignIn' | 'deleteAccountSignIn';

const ACCOUNTS = {
    version: 1,
    accounts: [
        // Every field, unknown ones too, in no order.
        { login: 'Mé', id: 'github:github.com:mé', provider: 'github', host: 'github.com', source: 'oauth', later: { b: 1, a: [2] }, displayName: 'M 😀', avatarUrl: 'https://x/y.png', scopes: ['repo', 'read:org'], addedAt: 't' },
        { id: 'pat', provider: 'github', host: 'github.com', login: 'you', source: 'pat', needsSignIn: true, addedAt: 't' },
        { id: 'cli', provider: 'github', host: 'ghe.example.com', login: 'you', source: 'gh-cli', displayName: null, addedAt: 't' },
        { id: 'ado', provider: 'ado', host: 'dev.azure.com', login: 'me@example.com', source: 'azure-cli', tenant: 'T', subscription: 'S', addedAt: 't' },
        { id: 'odd', provider: 'gitlab', host: 'gitlab.com', login: 'x', source: 'magic', addedAt: 't' },
    ],
    defaults: { 'github.com': 'MÉ', 'dev.azure.com': 'me@example.com' },
    rules: [{ pattern: 'github.com/acme/*', login: 'you' }],
    bindings: [{ scope: 'repo', key: 'r1', host: 'github.com', login: 'you' }, { scope: 'project', key: 'p1', host: 'github.com', login: 'Mé' }],
};
const AZ_LIST = JSON.stringify([
    { id: 'sub-a', tenantId: 'T1', name: 'Dev', isDefault: true, user: { name: 'Alice@contoso.test', type: 'user' } },
    { id: 'T2', tenantId: 'T2', isDefault: false, user: { name: 'bob@fabrikam.test', type: 'user' } },
]);
const DEFAULT = (id: string) => ({ account: { id, isDefault: true }, updateMask: 'isDefault' });

describe.skipIf(why !== undefined)(`Rust front accounts${why ? ` [skipped: ${why}]` : ''}`, () => {
    let front: RustFront;
    let log: unknown[];
    let kept = 'none';
    beforeEach(() => { log = []; });
    afterEach(() => { expectLogged(log); });
    const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-accounts-tools-'));
    beforeAll(async () => {
        fs.writeFileSync(path.join(tools, 'az'), `#!/bin/sh\n[ -f '${tools}/broken' ] && { echo 'please log in' >&2; exit 1; }\n[ "$1" = login ] && { echo 'open the page https://microsoft.com/devicelogin and enter the code XYZ789 to authenticate.' >&2; exec sleep 1; }\ncat <<'END'\n${AZ_LIST}\nEND\n`, { mode: 0o755 });
        fs.writeFileSync(path.join(tools, 'hosts.yml'), 'ghe.invalid:\n  users:\n    dana: {}\n    "../x": {}\n  user: erin\n');
        front = await startRustFront('127.0.0.1', {
            COC_SECRET_STORE: 'file', COC_GITHUB_CLIENT_ID: '', GH_CONFIG_DIR: tools,
            ...(process.platform === 'win32' ? {} : { PATH: `${tools}:${process.env.PATH}` }),
        });
    }, 180_000);
    afterAll(async () => {
        await front?.close();
        fs.rmSync(tools, { recursive: true, force: true });
    });

    const file = (name = 'accounts.json') => path.join(front.dataDir, name);
    const store = (content: string | undefined, name?: string) => {
        if (content === undefined) fs.rmSync(file(name), { force: true }); else fs.writeFileSync(file(name), content);
    };

    /** One request in both codecs: the answers, and the file afterwards. */
    async function send(method: Method, request: object, types = ['application/json', 'application/proto']): Promise<unknown[]> {
        const input = SettingService.method[method].input as DescMessage;
        const proto = Buffer.from(toBinary(input, fromJsonString(input, JSON.stringify(request))));
        const answers: unknown[] = [];
        for (const type of types) {
            const body = type === 'application/json' ? JSON.stringify(request) : proto;
            const res = await fetch(new URL(`/rpc/coc.v1.SettingService/${SettingService.method[method].name}`, front.url), {
                method: 'POST', headers: { 'content-type': type, 'accept-encoding': 'identity' }, body,
            });
            answers.push(res.status, res.headers.get('content-type'), Buffer.from(await res.arrayBuffer()).toString('latin1'));
        }
        return [...answers, fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8').replace(/"addedAt": "\d{4}-[^"]+Z"/g, '"addedAt": "now"') : 'none'];
    }

    async function ask(method: Method, request: object, status = 200): Promise<unknown[]> {
        const answer = await send(method, request);
        const name = `${method} ${JSON.stringify(request)}`;
        expect([answer[0], answer[3]], `${name}: ${String(answer[2])}`).toEqual([status, status]);
        const written = String(answer[6]);
        log.push([loggedAnswer(name, status, String(answer[2]), { [tools]: '<tools>' }), ...(written === kept ? [] : [written])]);
        kept = written;
        return answer;
    }

    it('lists the same accounts', async () => {
        await ask('listAccounts', {});
        for (const providers of ['{"providers":{"github":{"token":"old"}}}', '{"providers":{"github":{"token":""}}}', '{}', 'null', '{']) {
            store(providers, 'providers.json');
            await ask('listAccounts', {});
        }
        store('{"providers":{"github":{"token":"old"}}}', 'providers.json');
        store(JSON.stringify(ACCOUNTS));
        const [, , json] = await ask('listAccounts', {});
        expect(json).toContain('"isDefault":true');
        expect(json).not.toContain('legacyGithubToken');
        store('{"accounts":[],"rules":[{"pattern":5}]}');
        await send('listAccounts', {});
    }, 60_000);

    it('makes the same changes', async () => {
        store(JSON.stringify(ACCOUNTS));
        const [, , , , , , written] = await ask('updateAccount', DEFAULT('pat'));
        expect(JSON.parse(written as string)).toMatchObject({ defaults: { 'github.com': 'you' }, accounts: [{ later: { b: 1, a: [2] } }, {}, {}, {}, {}] });
        await ask('updateAccount', DEFAULT('ado'));
        await ask('updateAccount', DEFAULT('none'), 404);
        await ask('updateAccount', { ...DEFAULT('pat'), updateMask: undefined }, 400);
        await ask('updateAccount', { ...DEFAULT('pat'), updateMask: 'login' }, 400);
        await ask('updateAccount', { ...DEFAULT('') }, 400);
        await ask('updateAccount', { account: { id: 'pat' }, updateMask: 'isDefault' }, 400);
        await ask('listAccounts', {});
    }, 60_000);

    it('refuses a damaged file the same, and recovers once it is repaired', async () => {
        for (const damaged of ['{', '{"accounts":[{"id":"x","host":"h"}],"defaults":{"h":"me"}}']) {
            store(damaged);
            await ask('listAccounts', {}, 500);
        }
        store('{');
        await ask('updateAccount', DEFAULT('pat'), 500);
        store(JSON.stringify(ACCOUNTS));
        await ask('listAccounts', {});
        await ask('listAccounts', {});
        store(undefined);
        await ask('listAccounts', {});
    }, 60_000);

    it('refuses the same requests to connect, check and remove', async () => {
        store(JSON.stringify(ACCOUNTS));
        await ask('createAccount', {}, 400);
        await ask('createAccount', { githubToken: { token: ' ' } }, 400);
        await ask('createAccount', { azureCli: { upn: 'x' } }, 400);
        await ask('createAccount', { githubSignIn: {} }, 503);
        await ask('createAccount', { githubLegacyImport: {} }, 400);
        if (process.platform !== 'win32') {
            // The refusal names the made-up file, so the import below can't read a real sign-in.
            const hosts = path.join(tools, 'hosts.yml');
            fs.renameSync(hosts, `${hosts}.kept`);
            fs.mkdirSync(hosts);
            const [, , refused] = await ask('createAccount', { githubCliImport: {} }, 503);
            expect(JSON.parse(refused as string)).toMatchObject({ message: `Could not read the GitHub CLI's ${hosts}: EISDIR` });
            fs.rmdirSync(hosts);
            fs.renameSync(`${hosts}.kept`, hosts);
        }
        const [, , imported] = await ask('createAccount', { githubCliImport: {} });
        expect(JSON.parse(imported as string)).toEqual({ failed: ['dana', 'erin'].map(login => ({ host: 'ghe.invalid', login, error: 'Could not read its token from the GitHub CLI sign-in.' })) });
        for (const id of ['none', 'ado']) {await ask('checkAccountAccess', { id }, 404);}
        await ask('checkAccountAccess', { id: 'pat' }, 400);
        await ask('getAccountSignIn', { id: 'none' }, 404);
        await ask('deleteAccountSignIn', { id: 'none' }, 404);
        await ask('deleteAccount', { id: 'none' }, 404);
        // The words of the network failure differ between runs.
        const [offline, , body] = await send('createAccount', { githubToken: { token: 'ghp_x', host: 'ghe.invalid' } });
        expect([offline, JSON.parse(body as string).code]).toEqual([503, 'unavailable']);
    }, 120_000);

    it('marks accounts without a token, and removes them', async () => {
        store(JSON.stringify(ACCOUNTS));
        await ask('listAccounts', { verify: true });
        const remove = (id: string) => fetch(new URL('/rpc/coc.v1.SettingService/DeleteAccount', front.url), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
        });
        for (const id of ['github:github.com:mé', 'ado']) {expect(await (await remove(id)).json()).toEqual({});}
        await ask('listAccounts', {});
        store('{');
        // No token is sent to GitHub while the file is damaged.
        for (const [method, request] of [['createAccount', { githubToken: { token: 'ghp_x', host: 'ghe.invalid' } }], ['listAccounts', { verify: true }], ['deleteAccount', { id: 'pat' }]] as const) {
            const answer = await send(method, request);
            expect([answer[0], answer[6]], method).toEqual([500, '{']);
        }
        store(undefined);
        await ask('listAccounts', {});
        await ask('listAccounts', {});
    }, 120_000);

    it.skipIf(process.platform === 'win32')('lists and connects the same Azure CLI accounts', async () => {
        store(undefined);
        const [, , listed] = await ask('listAccounts', { azureCli: true });
        expect(JSON.parse(listed as string).azureCliAccounts).toHaveLength(2);
        const [, , added] = await ask('createAccount', { azureCli: { upn: 'alice@CONTOSO.test', tenant: 't1' } });
        expect(JSON.parse(added as string).account).toMatchObject({ id: 'ado:dev.azure.com:alice@contoso.test:t1', source: 'ACCOUNT_SOURCE_AZURE_CLI' });
        await ask('createAccount', { azureCli: { upn: 'carol@x.test', tenant: 't' } }, 500);
        // Runs `az login` and connects the account that is active then.
        const signIn = async (method: Method, request: object) => JSON.parse((await send(method, request, ['application/json']))[2] as string).signIn;
        const { id } = await signIn('createAccount', { azureCliSignIn: {} });
        await expect.poll(() => signIn('getAccountSignIn', { id }), { timeout: 10_000 }).toMatchObject({ state: 'ACCOUNT_SIGN_IN_STATE_WAITING', userCode: 'XYZ789', verificationUri: 'https://microsoft.com/devicelogin' });
        await expect.poll(() => signIn('getAccountSignIn', { id }), { timeout: 10_000 }).toMatchObject({ state: 'ACCOUNT_SIGN_IN_STATE_DONE' });
        expect((await signIn('getAccountSignIn', { id })).account).toMatchObject({ login: 'Alice@contoso.test' });
        fs.writeFileSync(path.join(tools, 'broken'), '');
        const broken = JSON.parse((await send('listAccounts', { azureCli: true }))[2] as string).azureCliError;
        expect(broken).toBe('Could not run the Azure CLI: Command failed: az account list --all --output json\nplease log in');
        fs.rmSync(path.join(tools, 'broken'));
    }, 60_000);
});
