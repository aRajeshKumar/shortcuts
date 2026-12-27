/**
 * Sandboxes inside a real WSL distribution, made, parked, restored and deleted
 * through coc-server on Windows.
 * Runs where COC_WSL_DISTRO names a distribution (CI's wsl-sandbox-test job)
 * with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MessageInitShape } from '@bufbuild/protobuf';
import { ChatService, createCocClient, createCocTransport, ProjectService, SandboxService, SandboxState, type CreateSandboxRequestSchema } from '@plusplusoneplusplus/coc-api';
import { rustFrontUnavailable, startRustFront, type RustFront } from './targets';
import { DISTRO, inDistro, inWsl } from './wsl';

const why = DISTRO ? rustFrontUnavailable() : 'COC_WSL_DISTRO names no distribution';
const TEST_MS = 240_000;
const HOST = 'https://git.wsl-front.test/acme';
const URL_APP = `${HOST}/app.git`;
const URL_LIB = `${HOST}/lib.git`;

describe.skipIf(why !== undefined)(`Rust front with sandboxes in WSL${why ? ` [skipped: ${why}]` : ''}`, () => {
    let base: string;
    let hostDir: string;
    let front: RustFront;

    /** A server whose sandboxes are in this folder of the distribution. */
    const serve = (location: string, prewarm: boolean) => startRustFront('127.0.0.1', {}, false, undefined,
        ['sandboxes:', '  hostEnabled: true', `  prewarm: ${prewarm}`, '  minFreeGb: 0', '  wslEnabled: true', `  wslDistro: ${DISTRO}`, `  location: ${location}`]);
    const sandboxes = (server = front) => createCocClient(SandboxService, createCocTransport({ baseUrl: server.url }));

    async function settled(id: string, server = front) {
        for (const end = Date.now() + 120_000; Date.now() < end;) {
            const { sandbox } = await sandboxes(server).getSandbox({ id });
            if (sandbox!.state !== SandboxState.PREPARING) {return sandbox!;}
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw new Error('the sandbox is still being prepared');
    }
    /** A sandbox, once it is ready. */
    async function ready(request: MessageInitShape<typeof CreateSandboxRequestSchema>, server = front) {
        const made = (await sandboxes(server).createSandbox({ origin: { server: 'srv', project: 'p' }, ...request })).sandbox!;
        const sandbox = await settled(made.id, server);
        expect(sandbox).toMatchObject({ state: SandboxState.READY, error: '' });
        return sandbox;
    }
    const setState = async (id: string, state: SandboxState) => (await sandboxes().updateSandbox({ sandbox: { id, state }, updateMask: { paths: ['state'] } })).sandbox!;
    /** A sandbox's checkout in the distribution. */
    const checkout = (id: string, name = 'app') => `${base}/boxes/${id}/${name}`;
    const isGone = async (folder: string) => await inDistro('[ -e "$1" ] || echo gone', folder) === 'gone\n';

    beforeAll(async () => {
        base = `${(await inDistro('printf %s "$HOME"')).trim()}/wsl-front-test-${process.pid}`;
        hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsl-front-'));
        // The remotes: bare repos in the distribution behind an https address.
        await inDistro(`set -e
            mkdir -p "$1/remotes"
            for name in app lib; do
                git init -q -b main "$1/work-$name"; cd "$1/work-$name"
                printf '.env\\nenv-link\\nlink\\nnode_modules/\\n' > .gitignore; echo hello > README.md
                printf '#!/bin/sh\\necho ran\\n' > run.sh; chmod +x run.sh; git add -A
                git -c user.name=T -c user.email=t@example.test commit -q -m init
                git clone -q --bare . "$1/remotes/$name.git"
            done
            git config --global "url.file://$1/remotes/.insteadOf" "$2/"`, base, HOST);
        front = await serve(`${base}/boxes`, false);
    }, TEST_MS);

    afterAll(async () => {
        await front?.close();
        await inWsl('git', 'config', '--global', '--remove-section', `url.file://${base}/remotes/`);
        await inWsl('rm', '-rf', base);
        fs.rmSync(hostDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }, TEST_MS);

    it('keeps a sandbox in the distribution', async () => {
        const sandbox = await ready({ title: 'In "WSL" $now', repos: [{ url: URL_APP, setupCommand: 'uname -s > setup.txt && pwd >> setup.txt && ./run.sh >> setup.txt' }, { url: URL_LIB }] });
        const app = checkout(sandbox.id);
        expect(sandbox.repoDetails.find(repo => repo.name === 'app')!.path.replaceAll('\\', '/')).toMatch(new RegExp(`^//wsl(\\.localhost|\\$)/${DISTRO}${app}$`, 'i'));
        expect(await inDistro('cat "$1/README.md" "$1/setup.txt"', app)).toBe(`hello\nLinux\n${app}\nran\n`);
        expect(sandbox.startup!.steps.some(step => step.failed)).toBe(false);
        // Linux paths only, so Git in the distribution and its hooks can use them.
        expect(await inDistro('cat "$1/.git"', app)).toMatch(/^gitdir: \//);
        expect((await inWsl('git', '-C', app, 'branch', '--show-current')).trim()).toBe(sandbox.branch);

        // Links that Windows can't follow, one of them out of the sandbox.
        await inDistro('printf mine > "$1/.env"; chmod 600 "$1/.env"; ln -s .env "$1/env-link"; ln -s /etc "$1/link"; mkdir -p "$1/node_modules/.bin"; ln -s ../../run.sh "$1/node_modules/.bin/run"; echo work > "$1/new.txt"', app);
        expect((await setState(sandbox.id, SandboxState.PARKED)).state).toBe(SandboxState.PARKED);
        expect(await isGone(app)).toBe(true);
        expect((await setState(sandbox.id, SandboxState.READY)).state).toBe(SandboxState.READY);
        expect(await inDistro('cat "$1/env-link" "$1/new.txt"; stat -c %a "$1/.env"; readlink "$1/env-link"', app)).toBe('minework\n600\n.env\n');

        await sandboxes().deleteSandbox({ id: sandbox.id, force: true });
        expect(await isGone(app)).toBe(true);
        expect((await inDistro('ls /etc/passwd')).trim()).toBe('/etc/passwd');
    }, TEST_MS);

    it('reports a failing setup command', async () => {
        const sandbox = await ready({ title: 'Broken setup', repos: [{ url: URL_APP, setupCommand: 'echo "no such tool" >&2; exit 3' }] });
        expect(sandbox.startup!.steps.find(step => step.step === 'setup')).toMatchObject({ failed: true });
        expect(sandbox.repoDetails[0].setup).toMatchObject({ ok: false, output: expect.stringContaining('no such tool') });
        await sandboxes().deleteSandbox({ id: sandbox.id, force: true });
    }, TEST_MS);

    it('copies the project\'s ignored files from its checkout on Windows', async () => {
        const folder = path.join(hostDir, 'app');
        fs.mkdirSync(path.join(folder, 'node_modules', 'a b'), { recursive: true });
        const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args]);
        git('init', '-q', '-b', 'main');
        git('remote', 'add', 'origin', URL_APP);
        fs.writeFileSync(path.join(folder, '.gitignore'), '.env\nnode_modules/\n');
        fs.writeFileSync(path.join(folder, '.env'), 'KEY=1\n');
        fs.writeFileSync(path.join(folder, 'node_modules', 'a b', 'index.js'), 'x');
        const transport = createCocTransport({ baseUrl: front.url });
        // The queues are paused, so the thread's chat doesn't run.
        await createCocClient(ChatService, transport).updateQueue({ controls: { paused: true }, updateMask: { paths: ['paused'] } });
        await createCocClient(ProjectService, transport).createRepo({ id: 'ws-app', rootPath: folder, name: 'app' });
        fs.mkdirSync(path.join(front.dataDir, 'repos', 'group-p'), { recursive: true });
        fs.writeFileSync(path.join(front.dataDir, 'repos', 'group-p', 'group.json'), JSON.stringify({
            name: 'P', members: ['ws-app'], runOn: { serverId: 'local' }, sandboxSetup: { 'ws-app': { copy: ['.env', 'node_modules'] } },
        }));
        const { thread } = await sandboxes().createSandboxThread({ projectId: 'group-p', content: 'Look around' });
        expect(await settled(thread!.sandboxId)).toMatchObject({ state: SandboxState.READY, error: '' });
        expect(await inDistro('cat "$1/.env" "$1/node_modules/a b/index.js"', checkout(thread!.sandboxId))).toBe('KEY=1\nx');
    }, TEST_MS);

    it('parks a sandbox whose folder there was removed', async () => {
        const { id } = await ready({ title: 'Deleted root', repos: [{ url: URL_APP }] });
        await inDistro('rm -rf -- "$1"', `${base}/boxes/${id}`);
        await setState(id, SandboxState.PARKED);
        await sandboxes().deleteSandbox({ id, force: true });
        expect((await sandboxes().listSandboxes({})).sandboxes.map(sandbox => sandbox.id)).not.toContain(id);
    }, TEST_MS);

    it('skips a deleted worktree and brings the other files back', async () => {
        const { id } = await ready({ title: 'Deleted worktree', repos: [{ url: URL_APP }] });
        await inDistro('printf saved > "$1/.env"; git -C "$1" worktree add -q -b deleted ../deleted-worktree; rm -rf "$1/../deleted-worktree"', checkout(id));
        expect((await setState(id, SandboxState.PARKED)).state).toBe(SandboxState.PARKED);
        expect((await setState(id, SandboxState.READY)).state).toBe(SandboxState.READY);
        expect(await inDistro('cat "$1/.env"', checkout(id))).toBe('saved');
        await sandboxes().deleteSandbox({ id, force: true });
    }, TEST_MS);

    it('hands out a warm spare', async () => {
        const server = await serve(`${base}/spares`, true);
        try {
            const repos = [{ url: URL_LIB, setupCommand: 'mkdir -p node_modules' }];
            await ready({ title: 'First', repos }, server);
            await vi.waitFor(async () => expect(await inDistro('cat "$1"/warm/*.json', `${base}/spares`)).toMatch(/"state": *"ready"/), { timeout: 60_000, interval: 500 });
            const second = await ready({ title: 'Second', repos }, server);
            expect(second.startup!.steps.map(step => step.step)).toContain('warm');
            expect(await inWsl('git', '-C', `${base}/spares/${second.id}/lib`, 'status', '--porcelain')).toBe('');
        } finally {
            await server.close();
        }
    }, TEST_MS);

    it('signs Git in with this computer\'s credentials', async () => {
        const store = path.join(hostDir, 'credentials');
        fs.writeFileSync(store, 'https://dev:p%24ss@private.wsl-front.test\n');
        execFileSync('git', ['config', '--global', 'credential.https://private.wsl-front.test.helper', `store --file="${store.replaceAll('\\', '/')}"`]);
        const { id } = await ready({ title: 'Private', repos: [{ url: URL_APP }] });
        const filled = await inDistro('cd "$1" && printf "protocol=https\\nhost=private.wsl-front.test\\n\\n" | GIT_TERMINAL_PROMPT=0 git credential fill', checkout(id));
        expect(filled).toContain('username=dev');
        expect(filled).toContain('password=p$ss');
        await sandboxes().deleteSandbox({ id, force: true });
    }, TEST_MS);
});
