/**
 * Parity with the TypeScript this package used to be: replays coc-native's
 * Dev Tunnels golden (`rust/core/tests/fixtures/devtunnel/golden.json`,
 * generated from the pre-port build of this package) through the public API,
 * which now delegates to Rust. The Rust suite replays the same file natively.
 */

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
    configureDevTunnel, readDevTunnelHttpPort, resolveDevTunnelCliPath, type DevTunnelCliResult,
} from '../../src/devtunnel/cli';
import { readDevTunnelPublicUrl } from '../../src/devtunnel/host';
import { defaultTunnelId, readDevTunnelConfig, writeDevTunnelConfig } from '../../src/devtunnel/config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const golden: any = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, '../../rust/core/tests/fixtures/devtunnel/golden.json'),
    'utf8',
));
const nul = <T>(value: T | undefined): T | null => value ?? null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const result = (r: any): DevTunnelCliResult => ({
    ...r,
    ...(r.spawnError ? { spawnError: Object.assign(new Error('spawn'), r.spawnError) } : {}),
});

describe('golden parity through the wrapper', () => {
    it('reconciles with the same commands and results', async () => {
        for (const c of golden.reconcile) {
            const calls: string[][] = [];
            const got = await configureDevTunnel({
                tunnelId: 'box-coc', port: c.port, cliPath: '/x',
                runner: async (_cli, args) => {
                    calls.push(args);
                    return result(c.responses[calls.length - 1] ?? { exitCode: 0, stdout: '', stderr: '' });
                },
            });
            expect(calls, `${c.name} ${c.port}`).toEqual(c.calls);
            expect(got, `${c.name} ${c.port}`).toEqual(c.result);
        }
        for (const c of golden.singlePort) {
            expect(nul(await readDevTunnelHttpPort({ tunnelId: 'box-coc', cliPath: '/x', runner: async () => result(c.result) }))).toBe(c.port);
        }
        for (const c of golden.portListUrl) {
            const url = await readDevTunnelPublicUrl({
                tunnelId: 'box-coc', port: c.port, cliPath: '/x',
                runner: async () => ({ exitCode: 0, stdout: golden.outputs[c.name], stderr: '' }),
            });
            expect(nul(url), `${c.name} ${c.port}`).toBe(c.url);
        }
    });

    it.skipIf(process.platform === 'win32')('resolves the CLI identically (POSIX path.join)', () => {
        for (const c of golden.resolve) {
            const got = resolveDevTunnelCliPath({
                platform: c.platform, env: { PATH: c.PATH }, homeDir: c.home, fileExists: (p) => c.exists.includes(p),
            });
            expect(nul(got), JSON.stringify(c)).toBe(c.resolved);
        }
    });

    it('reads and writes config files identically', () => {
        for (const c of golden.tunnelIds) {
            expect(defaultTunnelId(c.name, c.suffix ?? undefined), JSON.stringify(c)).toBe(c.id);
        }
        for (const c of golden.configs) {
            if (c.error) {
                expect(() => readDevTunnelConfig('/data', { readText: () => c.text }), c.text).toThrow(c.error);
                if (c.writeError) {
                    expect(() => writeDevTunnelConfig('/data', JSON.parse(c.text), {
                        ensureDir: () => {}, writeText: () => {}, rename: () => {},
                    }), c.text).toThrow(c.writeError);
                }
                continue;
            }
            const parsed = readDevTunnelConfig('/data', { readText: () => c.text });
            expect(parsed, c.text).toEqual(c.parsed);
            let written: string | undefined;
            writeDevTunnelConfig('/data', parsed, { ensureDir: () => {}, writeText: (_p, data) => { written = data; }, rename: () => {} });
            expect(written, c.text).toBe(c.written);
        }
    });
});
