/**
 * A second, independent CoC server, standing in for a
 * machine reached over SSH or a tunnel.
 *
 * Direct remote clones are routed by origin, not by transport: the browser
 * talks straight to the owning server's `baseUrl`. A second server on its own
 * port and data dir is therefore a faithful remote host for anything that has
 * to prove a request landed on the right machine, and it needs no real network.
 *
 * Used by the remote removal-routing suite and by the direct-remote language
 * cases in explorer-lsp.spec.ts.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect } from '@playwright/test';
import { safeRmSync } from '../../helpers/safe-rm';
import { E2E_SERVER_CONFIG_YAML } from './e2e-server-config';
import { createE2EMockAI } from './mock-ai';
import { request } from './seed';
import { startSeededServer } from './server-fixture';

/** A second, independent CoC server standing in for the remote host. */
export interface SecondaryServer {
    url: string;
    dataDir: string;
    /** Stop the HTTP server (the temp dir stays until `cleanup`). */
    stop(): Promise<void>;
    /** Stop if still running, then remove the temp dir. */
    cleanup(): Promise<void>;
}

/**
 * Boot a second CoC server on its own port + data dir, set up as the primary
 * one: mock AI, isolated config, pre-dismissed onboarding.
 */
export async function startSecondaryServer(configYaml = E2E_SERVER_CONFIG_YAML): Promise<SecondaryServer> {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-e2e-remote-'));
    fs.writeFileSync(
        path.join(dataDir, 'preferences.json'),
        JSON.stringify({ global: { hasSeenWelcome: true } }),
    );
    fs.writeFileSync(path.join(dataDir, 'config.yaml'), configYaml);
    const server = await startSeededServer(dataDir, createE2EMockAI());
    return {
        url: server.url,
        dataDir,
        stop: server.close,
        cleanup: async () => {
            await server.close();
            safeRmSync(dataDir);
        },
    };
}

/** Register `remoteUrl` on `serverUrl` as a `url`-kind remote server (ServerService). */
export async function registerRemoteServer(
    serverUrl: string,
    label: string,
    remoteUrl: string,
): Promise<{ id: string; status?: string }> {
    const res = await request(`${serverUrl}/rpc/coc.v1.ServerService/CreateRemoteServer`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'REMOTE_SERVER_KIND_URL', label, address: remoteUrl }),
    });
    expect(res.status, `AddRemoteServer -> ${res.body}`).toBe(200);
    const { server } = JSON.parse(res.body) as { server: { id: string; status?: string } };
    return { id: server.id, status: statusWord(server.status) };
}

/** Remove a registered remote server; missing ones are ignored. */
export async function removeRemoteServer(serverUrl: string, id: string): Promise<void> {
    await request(`${serverUrl}/rpc/coc.v1.ServerService/DeleteRemoteServer`, { method: 'POST', body: JSON.stringify({ id }) });
}

/** `REMOTE_SERVER_STATUS_ONLINE` -> `online`. */
const statusWord = (status: string | undefined) => (status ?? '').replace(/^REMOTE_SERVER_STATUS_/, '').toLowerCase();

/** Runtime status the primary server currently reports for a registered remote. */
export async function remoteServerStatus(serverUrl: string, id: string): Promise<string> {
    const res = await request(`${serverUrl}/rpc/coc.v1.ServerService/ListRemoteServers`, { method: 'POST', body: '{}' });
    if (res.status !== 200) return '';
    const { servers = [] } = JSON.parse(res.body) as { servers?: Array<{ id: string; status?: string }> };
    return statusWord(servers.find(s => s.id === id)?.status);
}
