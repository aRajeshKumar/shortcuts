/**
 * Removing a repo and stopping CoC leave no language server behind: a real
 * fixture process runs, and its process id goes away. The host's own rules
 * are tested in Rust (`core/tests/language_server_host.rs`).
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { WebSocket } from 'ws';
import { safeRm } from '../../helpers/safe-rm';
import { createExecutionServer, isWorkspaceWireRequest, workspaceRequest } from '../../helpers/rust-server';
import { waitFor, writeLanguageServers } from './session';

const FIXTURE_SERVER = path.resolve(__dirname, '../../../../coc-native/test/fixtures/lsp/echo-language-server.mjs');

const cleanups: (() => Promise<void> | void)[] = [];
const tempDirs: string[] = [];
/** Pids the fixtures reported, so a failing case cannot leak a process. */
const spawned: number[] = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
    for (const pid of spawned.splice(0)) {
        if (isRunning(pid)) {
            try {
                process.kill(pid, 'SIGKILL');
            } catch {
                // Already gone between the check and the signal.
            }
        }
    }
    for (const dir of tempDirs.splice(0)) {
        await safeRm(dir);
    }
});

function tempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The pid the fixture wrote, once it is up. */
async function readPid(pidFile: string): Promise<number> {
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim().length > 0, 'the pid file');
    const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    expect(Number.isInteger(pid)).toBe(true);
    spawned.push(pid);
    return pid;
}

function pidPath(): string {
    return path.join(tempDir('coc-lsp-teardown-pid-'), 'server.pid');
}

describe('language servers when coc-server lets them go', () => {
    function httpRequest(url: string, options: { method?: string; body?: string } = {}): Promise<{ status: number }> {
    if (isWorkspaceWireRequest(url, options.method)) {return workspaceRequest(url, options) as never;}
        return new Promise((resolve, reject) => {
            const parsed = new URL(url);
            const req = http.request(
                {
                    hostname: parsed.hostname,
                    port: parsed.port,
                    path: parsed.pathname + parsed.search,
                    method: options.method ?? 'GET',
                    headers: options.body ? { 'content-type': 'application/json' } : undefined,
                },
                (res) => {
                    res.resume();
                    res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
                },
            );
            req.on('error', reject);
            if (options.body) {
                req.write(options.body);
            }
            req.end();
        });
    }

    /**
     * A running CoC with language support enabled for one workspace and one
     * document attached, i.e. exactly one fixture process alive.
     */
    async function startServerWithAttachedDocument(workspaceId: string, extraArgs: string[] = []): Promise<{
        url: string;
        pid: number;
        close: () => Promise<void>;
    }> {
        const dataDir = tempDir('coc-lsp-teardown-server-data-');
        const pidFile = pidPath();
        // `--stubborn` ignores `exit`, a closed stdin and SIGTERM.
        writeLanguageServers(dataDir, workspaceId, {
            definitions: [{
                id: 'echo',
                displayName: 'Echo Test Server',
                languageIds: ['plaintext'],
                filePatterns: ['**/*.txt'],
                command: process.execPath,
                args: [FIXTURE_SERVER, '--pid-file', pidFile, ...extraArgs],
                rootMarkers: ['package.json'],
            }],
        });
        const workspaceRoot = tempDir('coc-lsp-teardown-server-repo-');
        fs.writeFileSync(path.join(workspaceRoot, 'notes.txt'), 'hello\n');

        const server = await createExecutionServer({ dataDir });
        let closed = false;
        const close = async (): Promise<void> => {
            if (closed) {
                return;
            }
            closed = true;
            await server.close();
        };
        cleanups.push(close);

        const registered = await httpRequest(`${server.url}/api/workspaces`, {
            method: 'POST',
            body: JSON.stringify({ id: workspaceId, name: 'LSP', rootPath: workspaceRoot }),
        });
        expect(registered.status).toBe(201);

        const socket = new WebSocket(
            `${server.url.replace('http://', 'ws://')}/ws/language-server?workspaceId=${workspaceId}&editingSessionId=session-1`,
        );
        cleanups.push(() => { socket.close(); });
        // Wait for the welcome before attaching. Listen before the socket
        // opens, because the welcome can arrive in the same tick as 'open'.
        const welcomed = new Promise<void>((resolve) => {
            socket.on('message', (raw: Buffer) => {
                if (JSON.parse(raw.toString('utf-8')).type === 'lsp-welcome') {
                    resolve();
                }
            });
        });
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve());
            socket.once('error', reject);
        });
        await welcomed;
        socket.send(JSON.stringify({ type: 'lsp-attach', requestId: 'r1', path: 'notes.txt' }));
        const pid = await readPid(pidFile);
        return { url: server.url, pid, close };
    }

    it('kills the workspace’s language server when the workspace is deleted', async () => {
        const server = await startServerWithAttachedDocument('ws-teardown-1');
        expect(isRunning(server.pid)).toBe(true);

        const deleted = await httpRequest(`${server.url}/api/workspaces/ws-teardown-1`, { method: 'DELETE' });
        expect(deleted.status).toBe(204);

        await waitFor(() => !isRunning(server.pid), 'the removed workspace’s process to exit');
    });

    it('kills every language server left running when CoC shuts down', async () => {
        const server = await startServerWithAttachedDocument('ws-teardown-2');
        expect(isRunning(server.pid)).toBe(true);

        await server.close();

        if (process.platform === 'win32') {
            // Windows kills coc-server outright, and its job then ends the
            // language server, which takes a moment after coc-server is gone.
            await waitFor(() => !isRunning(server.pid), 'the language server to end with coc-server');
        } else {
            // coc-server stops its language servers before it exits.
            expect(isRunning(server.pid)).toBe(false);
        }
    });

    it.runIf(process.platform === 'win32')('ends a language server that ignores a closed stdin when coc-server is killed', async () => {
        const server = await startServerWithAttachedDocument('ws-teardown-3', ['--stubborn']);
        expect(isRunning(server.pid)).toBe(true);

        // A kill on Windows lets coc-server stop nothing, and this server
        // outlives its closed stdin: only coc-server's job can end it.
        await server.close();

        await waitFor(() => !isRunning(server.pid), 'the job to end the language server');
    });
});
