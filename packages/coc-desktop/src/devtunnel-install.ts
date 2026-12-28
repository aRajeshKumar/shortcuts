import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { resolveDevTunnelCliPath } from '@plusplusoneplusplus/coc-native/devtunnel';
import { tr } from './i18n';

export const DEVTUNNEL_CLI_STATE_CHANNEL = 'coc-desktop:devtunnel-cli-state';
export const DEVTUNNEL_CLI_INSTALL_CHANNEL = 'coc-desktop:devtunnel-cli-install';

export interface DevTunnelInstaller {
    state(): { installed: boolean; installing: boolean; loginCommand?: string };
    install(): Promise<void>;
}

// Paths travel through the environment, never through PowerShell source.
const INSTALL_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest -UseBasicParsing -Uri 'https://aka.ms/TunnelsCliDownload/win-x64' -OutFile $env:COC_DEVTUNNEL_INSTALL_FILE
$signature = Get-AuthenticodeSignature -LiteralPath $env:COC_DEVTUNNEL_INSTALL_FILE
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(,|$)') {
    throw 'The Dev Tunnel download does not have a valid Microsoft signature.'
}
& $env:COC_DEVTUNNEL_INSTALL_FILE --version
if ($LASTEXITCODE -ne 0) { throw 'The downloaded Dev Tunnel CLI could not run.' }
`;

export function createDevTunnelInstaller(options: {
    fallbackDirectory?: readonly string[];
    homeDir?: string;
    platform?: NodeJS.Platform;
    resolve?: () => string | undefined;
    run?: (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<unknown>;
    onChange?: () => void;
} = {}): DevTunnelInstaller {
    const platform = options.platform ?? process.platform;
    const homeDir = options.homeDir ?? os.homedir();
    const fallbackDirectory = options.fallbackDirectory ?? ['.coc', 'bin'];
    const resolve = options.resolve ?? (() => resolveDevTunnelCliPath({ platform, homeDir, fallbackDirectory }));
    const run = options.run ?? ((file, args, env) => promisify(execFile)(file, args, { env, windowsHide: true, timeout: 180_000, maxBuffer: 256 * 1024 }));
    let pending: Promise<void> | undefined;

    return {
        state: () => {
            const file = resolve();
            return { installed: !!file, installing: !!pending, ...(file ? { loginCommand: `& '${file.replace(/'/g, "''")}' user login` } : {}) };
        },
        install() {
            if (platform !== 'win32') return Promise.reject(new Error(tr('devTunnel.installWindowsOnly')));
            if (pending) return pending;
            if (resolve()) return Promise.resolve();
            pending = (async () => {
                const directory = path.join(homeDir, ...fallbackDirectory);
                await mkdir(directory, { recursive: true });
                const temporary = await mkdtemp(path.join(directory, '.devtunnel-install-'));
                try {
                    const file = path.join(temporary, 'devtunnel.exe');
                    try {
                        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', INSTALL_SCRIPT],
                            { ...process.env, COC_DEVTUNNEL_INSTALL_FILE: file });
                    } catch (cause) {
                        const failure = typeof cause === 'object' && cause !== null ? cause : {};
                        const reason = 'stderr' in failure && typeof failure.stderr === 'string' ? failure.stderr.trim() : '';
                        const code = 'code' in failure && typeof failure.code === 'string' ? failure.code : undefined;
                        const timedOut = ('killed' in failure && failure.killed === true) || code === 'ETIMEDOUT';
                        throw new Error(reason || (timedOut
                            ? tr('devTunnel.installTimedOut')
                            : code ? tr('devTunnel.installCouldNotStart', { code }) : tr('devTunnel.installCommandFailed')), { cause });
                    }
                    await rename(file, path.join(directory, 'devtunnel.exe'));
                    if (!resolve()) throw new Error(tr('devTunnel.installNotFound'));
                } finally {
                    await rm(temporary, { recursive: true, force: true });
                }
            })().finally(() => { pending = undefined; options.onChange?.(); });
            options.onChange?.();
            return pending;
        },
    };
}
