import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDevTunnelInstaller } from '../src/devtunnel-install';

vi.mock('@plusplusoneplusplus/coc-native/devtunnel', () => ({ resolveDevTunnelCliPath: vi.fn() }));

const homes: string[] = [];
afterEach(async () => {
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function setup() {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'coc-tunnel-test-'));
    homes.push(homeDir);
    const target = path.join(homeDir, '.coc', 'bin', 'devtunnel.exe');
    const run = vi.fn(async (_file: string, _args: string[], env: NodeJS.ProcessEnv) => {
        await writeFile(env.COC_DEVTUNNEL_INSTALL_FILE!, 'sample executable');
    });
    const onChange = vi.fn();
    const installer = createDevTunnelInstaller({
        homeDir, platform: 'win32', resolve: () => existsSync(target) ? target : undefined, run, onChange,
    });
    return { homeDir, target, run, onChange, installer };
}

describe('Windows Dev Tunnel installer', () => {
    it('installs atomically, checks the Microsoft signature, and cleans temporary files', async () => {
        const { target, run, installer, onChange } = await setup();
        expect(installer.state()).toEqual({ installed: false, installing: false });
        await installer.install();
        expect(existsSync(target)).toBe(true);
        expect(installer.state()).toEqual({ installed: true, installing: false, loginCommand: `& '${target.replace(/'/g, "''")}' user login` });
        const [program, args, env] = run.mock.calls[0];
        expect(program).toBe('powershell.exe');
        expect(args).toContain('-NonInteractive');
        expect(args[args.length - 1]).toMatch(/Get-AuthenticodeSignature/);
        expect(args[args.length - 1]).toMatch(/Status -ne 'Valid'/);
        expect(args[args.length - 1]).toMatch(/\$ProgressPreference = 'SilentlyContinue'\s+Invoke-WebRequest/);
        expect(args[args.length - 1]).not.toContain(env.COC_DEVTUNNEL_INSTALL_FILE!);
        expect(await readdir(path.dirname(target))).toEqual(['devtunnel.exe']);
        await installer.install();
        expect(run).toHaveBeenCalledOnce();
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('deduplicates concurrent installs', async () => {
        const { installer, run } = await setup();
        const first = installer.install();
        const second = installer.install();
        expect(first).toBe(second);
        expect(installer.state().installing).toBe(true);
        await Promise.all([first, second]);
        expect(run).toHaveBeenCalledOnce();
    });

    it('reports a download/signature failure without installing and permits retry', async () => {
        const { installer, run, target } = await setup();
        let original: Error | undefined;
        run.mockImplementationOnce(async (program, args) => {
            original = Object.assign(new Error(`Command failed: ${program} ${args.join(' ')}\ninvalid signature`), { stderr: '  invalid signature\n' });
            throw original;
        });
        const failure = await installer.install().catch(error => error);
        expect(failure).toBeInstanceOf(Error);
        expect(failure.message).toBe('invalid signature');
        expect(failure.message).not.toContain('Invoke-WebRequest');
        expect(failure.message).not.toContain('powershell.exe');
        expect(failure.cause).toBe(original);
        expect(original?.message).toContain('Invoke-WebRequest');
        expect(installer.state()).toEqual({ installed: false, installing: false });
        expect(existsSync(target)).toBe(false);
        expect(await readdir(path.dirname(target))).toEqual([]);
        await installer.install();
        expect(installer.state().installed).toBe(true);
    });

    it.each([
        [{ killed: true, code: null }, 'Dev Tunnel CLI installation timed out.'],
        [{ code: 'ETIMEDOUT' }, 'Dev Tunnel CLI installation timed out.'],
        [{ code: 'ENOENT' }, 'Could not start the Dev Tunnel CLI installer (ENOENT).'],
        [{ code: 1 }, 'The Dev Tunnel CLI installer failed.'],
    ])('sanitizes an empty-stderr failure with %j and preserves its cause', async (properties, message) => {
        const { installer, run } = await setup();
        const cause = Object.assign(new Error('Command failed: powershell.exe -Command <full script>'), { stderr: ' \n', ...properties });
        run.mockRejectedValueOnce(cause);
        await expect(installer.install()).rejects.toMatchObject({ message, cause });
    });

    it('refuses installation off Windows', async () => {
        const run = vi.fn();
        const installer = createDevTunnelInstaller({ platform: 'linux', resolve: () => undefined, run });
        await expect(installer.install()).rejects.toThrow(/Windows/);
        expect(run).not.toHaveBeenCalled();
    });
});
