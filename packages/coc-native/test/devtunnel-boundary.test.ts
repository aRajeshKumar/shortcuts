/**
 * The Dev Tunnels capability through the real compiled addon: marshalling of
 * CLI results, the reconcile step machine, config text, and the host child's
 * events. The parsing itself is pinned in Rust (`core/tests/devtunnel.rs`) and
 * through the Node bridge (`test/devtunnel/native-parity.test.ts`).
 */

import { describe, expect, it } from 'vitest';
import { resetNativeAddonCache } from '../src/loader';
import { loadNativeDevTunnel } from '../src/devtunnel';

resetNativeAddonCache();
// Deliberately unguarded: a missing or stale binary fails the suite.
const native = loadNativeDevTunnel();

describe('Dev Tunnels capability', () => {
    it('runs a command and returns a missing binary as data', async () => {
        const missing = await native.runDevTunnelCli('___no_such_devtunnel_binary___', ['create', 'x'], 5_000);
        expect(missing.exitCode).toBe(-1);
        expect(missing.spawnError?.code).toBe('ENOENT');

        const ran = await native.runDevTunnelCli(process.execPath, ['-e', 'process.stdout.write("4000 http"); process.exit(2)'], 10_000);
        expect(ran).toEqual({ exitCode: 2, stdout: '4000 http', stderr: '' });
    });

    it('steps through the reconciliation with caller-run results', () => {
        const ok = { exitCode: 0, stdout: '', stderr: '' };
        expect(native.devTunnelReconcileStep('box', 4000, [])).toEqual({ args: ['create', 'box'] });
        expect(native.devTunnelReconcileStep('box', 4000, [ok])).toEqual({ args: ['port', 'list', 'box'] });
        expect(native.devTunnelReconcileStep('box', 4000, [ok, { ...ok, stdout: '4000 http' }])).toEqual({
            result: { ok: true, port: 4000 },
        });
        expect(native.devTunnelReconcileStep('box', 4000, [{ exitCode: -1, stdout: '', stderr: '', spawnError: { code: 'ENOENT', message: 'x' } }]))
            .toEqual({ result: { ok: false, category: 'cli-missing', message: native.devTunnelErrorMessage('cli-missing'), detail: '' } });
    });

    it('validates and formats config text', () => {
        expect(native.parseDevTunnelConfigText('{')).toEqual({ error: 'desktop-devtunnel.json contains invalid JSON' });
        expect(native.parseDevTunnelConfigValue(undefined)).toEqual({ error: 'desktop-devtunnel.json is not a JSON object' });
        expect(native.formatDevTunnelConfig(JSON.stringify({ tunnelId: ' a ', enabled: true, version: 1 }))).toEqual({
            text: '{\n  "tunnelId": "a",\n  "enabled": true,\n  "version": 1\n}\n',
        });
    });

    it('throws when the host binary cannot be started', () => {
        expect(() => new native.NativeDevTunnelHost('___no_such_devtunnel_binary___', ['host', 'x'], () => {})).toThrow(/spawn/);
    });
});
