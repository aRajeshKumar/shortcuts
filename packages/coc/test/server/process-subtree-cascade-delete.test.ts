/**
 * Deleting a chat from the history removes its whole subtree, not just its direct children.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { createExecutionServer, type RustServer } from '../helpers/rust-server';
import { safeRmSync } from '../helpers/safe-rm';
import { isQueueWireRequest, queueRequest } from '../helpers/queue-rpc-request';

function request(
    url: string,
    options: { method?: string; body?: string } = {}
): Promise<{ status: number; body: string }> {
    // The queue read/control routes are gone: run the old wire over ChatService.
    if (isQueueWireRequest(url, options.method)) {return queueRequest(url, url, options).then(r => Object.assign({ headers: {} }, r));}
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const req = http.request(
            {
                hostname: parsed.hostname,
                port: parsed.port,
                path: parsed.pathname + parsed.search,
                method: options.method || 'GET',
                headers: { 'Content-Type': 'application/json' },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (c: Buffer) => chunks.push(c));
                res.on('end', () =>
                    resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf-8') })
                );
            }
        );
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

describe('Recursive subtree cascade-delete (AC-02)', () => {
    let server: RustServer;
    let store: SqliteProcessStore;
    let tmpDir: string;
    let baseUrl: string;

    const wsId = 'ws-cascade-1';

    beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-cascade-'));
        store = new SqliteProcessStore({ dbPath: path.join(tmpDir, 'processes.db') });
        await store.registerWorkspace({ id: wsId, name: 'WS', rootPath: '/tmp/test-repo' });
        server = await createExecutionServer({ port: 0, dataDir: tmpDir, store });
        baseUrl = server.url;
    });

    afterEach(async () => {
        await server.close();
        store.close();
        safeRmSync(tmpDir);
    });

    async function addProcess(id: string, parentProcessId?: string) {
        await store.addProcess({
            id,
            type: 'pipeline-execution' as any,
            promptPreview: `preview-${id}`,
            fullPrompt: `full-${id}`,
            status: 'completed' as any,
            startTime: new Date('2024-06-01T10:00:00Z'),
            endTime: new Date('2024-06-01T10:05:00Z'),
            parentProcessId,
            metadata: { type: 'pipeline-execution' as any, workspaceId: wsId },
        });
    }

    // ------------------------------------------------------------------
    // Helper unit tests
    // ------------------------------------------------------------------

    it('DELETE /api/queue/history/:id recursively removes the whole subtree', async () => {
        // 3-level chain: root → child → grandchild (+ sibling child).
        await addProcess('q_root');
        await addProcess('q_child', 'q_root');
        await addProcess('q_child_sib', 'q_root');
        await addProcess('q_grand', 'q_child');

        const res = await request(`${baseUrl}/api/queue/history/q_root`, { method: 'DELETE' });
        expect(res.status).toBe(200);

        expect(await store.getProcess('q_root')).toBeUndefined();
        expect(await store.getProcess('q_child')).toBeUndefined();
        expect(await store.getProcess('q_child_sib')).toBeUndefined();
        expect(await store.getProcess('q_grand')).toBeUndefined();
    });
});
