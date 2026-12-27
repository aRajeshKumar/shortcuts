/** ChatService.CreateChat with a task generation (the Generate Task dialog). */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { isQueueWireRequest, queueRequest } from '../helpers/queue-rpc-request';
import { createExecutionServer, isWorkspaceWireRequest, workspaceRequest, type RustServer } from '../helpers/rust-server';
import { safeRmSync } from '../helpers/safe-rm';
import { Code, ConnectError } from '@connectrpc/connect';
import { ChatService, createCocClient, createCocTransport, taskGenerationTask } from '@plusplusoneplusplus/coc-api';
import { toTaskId } from '@plusplusoneplusplus/forge';

// ============================================================================
// Helpers
// ============================================================================

function request(
    url: string,
    options: { method?: string; body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    if (isWorkspaceWireRequest(url, options.method)) {return workspaceRequest(url, options) as never;}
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
                headers: options.headers,
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => {
                    resolve({
                        status: res.statusCode || 0,
                        headers: res.headers,
                        body: Buffer.concat(chunks).toString('utf-8'),
                    });
                });
            }
        );
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

function postJSON(url: string, data: unknown) {
    return request(url, {
        method: 'POST',
        body: JSON.stringify(data),
        headers: { 'Content-Type': 'application/json' },
    });
}


function removeDirSafe(dir: string): void {
    try {
        safeRmSync(dir);
    } catch (error: any) {
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTEMPTY') {
            throw error;
        }
    }
}

// ============================================================================
// Queue Endpoint Tests
// ============================================================================

/**
 * The Generate Task dialog's old `POST /api/workspaces/:id/queue/generate`
 * body, sent as ChatService.CreateChat with a task-generation `task`. Answers the old
 * `{ status, body: { taskId, queuedAt } }` shape so the assertions stay put.
 */
async function generate(srv: RustServer, wsId: string, body: Record<string, any>): Promise<{ status: number; body: string }> {
    const client = createCocClient(ChatService, createCocTransport({ baseUrl: srv.url }));
    const images = Array.isArray(body.images) ? body.images.filter((i: unknown) => typeof i === 'string') as string[] : [];
    try {
        const res = await client.createChat({ task: taskGenerationTask(wsId, { ...body, images } as never) as never });
        return { status: 201, body: JSON.stringify({ taskId: toTaskId(res.chat!.id), queuedAt: Date.now() }) };
    } catch (error) {
        if (!(error instanceof ConnectError)) {return { status: 400, body: JSON.stringify({ error: (error as Error).message }) };}
        const e = error;
        const status = e.code === Code.InvalidArgument ? 400 : e.code === Code.NotFound ? 404 : 500;
        return { status, body: JSON.stringify({ error: e.rawMessage }) };
    }
}

describe('ChatService.CreateChat task (Generate Task dialog)', () => {
    let server: RustServer | undefined;
    let dataDir: string;
    let workspaceDir: string;

    beforeEach(() => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-queue-test-'));
        workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-queue-ws-'));
    });

    afterEach(async () => {
        if (server) {
            await server.close();
            server = undefined;
        }
        removeDirSafe(dataDir);
        removeDirSafe(workspaceDir);
    });

    async function startServer(): Promise<RustServer> {
        const store = new SqliteProcessStore({ dbPath: path.join(dataDir, 'processes.db') });
        server = await createExecutionServer({ port: 0, host: 'localhost', store, dataDir, queue: { autoStart: false } });
        return server;
    }

    async function registerWorkspace(srv: RustServer, rootPath: string): Promise<string> {
        const id = 'test-ws-' + Date.now();
        const res = await postJSON(`${srv.url}/api/workspaces`, {
            id,
            name: 'Test Workspace',
            rootPath,
        });
        expect(res.status).toBe(201);
        return id;
    }

    it('should enqueue a task of type task-generation', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Create a caching layer',
            name: 'cache-feature',
            model: 'gpt-4',
            depth: 'simple',
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        // Verify the task appears in the queue
        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.type).toBe('chat');
        expect(task.payload.kind).toBe('chat');
        expect(task.payload.mode).toBe('ask');
        expect(task.payload.prompt).toBe('Create a caching layer');
        expect(task.payload.context.taskGeneration.name).toBe('cache-feature');
    });

    it('should pass provider, model, and reasoning effort through queued chat tasks', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Create a caching layer',
            provider: 'codex',
            model: 'gpt-5.3-codex',
            reasoningEffort: 'high',
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.payload.provider).toBe('codex');

        const detailRes = await request(`${srv.url}/api/queue/${body.taskId}`);
        const detailBody = JSON.parse(detailRes.body);
        expect(detailBody.task.payload.model).toBe('gpt-5.3-codex');
        expect(detailBody.task.payload.reasoningEffort).toBe('high');
        expect(detailBody.task.config.model).toBe('gpt-5.3-codex');
        expect(detailBody.task.config.reasoningEffort).toBe('high');
    });

    it('should omit provider, model, and reasoning effort when no override is submitted', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Create a caching layer',
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.payload.provider).toBeUndefined();

        const detailRes = await request(`${srv.url}/api/queue/${body.taskId}`);
        const detailBody = JSON.parse(detailRes.body);
        expect(detailBody.task.payload.model).toBeUndefined();
        expect(detailBody.task.payload.reasoningEffort).toBeUndefined();
        expect(detailBody.task.config.model).toBeUndefined();
        expect(detailBody.task.config.reasoningEffort).toBeUndefined();
    });

    it('should reject invalid provider using queue validation', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Create a caching layer',
            provider: 'not-a-provider',
        });

        expect(res.status).toBe(400);
        const body = JSON.parse(res.body);
        expect(body.error).toContain('Invalid provider');
    });

    it('should return 400 for missing prompt', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {});

        expect(res.status).toBe(400);
        const body = JSON.parse(res.body);
        expect(body.error).toContain('prompt is required');
    });

    it('should return 400 for empty prompt', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: '   ',
        });

        expect(res.status).toBe(400);
    });

    it('should use displayName from name field when provided', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Very long prompt that should be truncated if no name is provided because displayName falls back to prompt',
            name: 'short-name',
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.displayName).toBe('short-name');
    });

    it('should enqueue task with image metadata in payload', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const images = ['data:image/png;base64,iVBOR', 'data:image/jpeg;base64,/9j/4'];
        const res = await generate(srv, wsId, {
            prompt: 'Create a caching layer',
            images,
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.payload.context.taskGeneration.images).toHaveLength(images.length);
        // serializeTask strips top-level images and replaces with imagesCount/hasImages
        expect(task.payload.imagesCount).toBe(images.length);
        expect(task.payload.hasImages).toBe(true);
    });

    it('should filter non-string images and cap at 10', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const images = Array.from({ length: 12 }, (_, i) => `data:image/png;base64,img${i}`);
        (images as any[]).push(123, null);
        const res = await generate(srv, wsId, {
            prompt: 'Create a task',
            images,
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task).toBeDefined();
        expect(task.payload.context.taskGeneration.images).toHaveLength(10);
        expect(task.payload.imagesCount).toBe(10);
        expect(task.payload.hasImages).toBe(true);
    });

    it('should not include images field when images array is empty', async () => {
        const srv = await startServer();
        const wsId = await registerWorkspace(srv, workspaceDir);

        const res = await generate(srv, wsId, {
            prompt: 'Create a task',
            images: [],
        });

        expect(res.status).toBe(201);
        const body = JSON.parse(res.body);

        const queueRes = await request(`${srv.url}/api/queue?repoId=${wsId}`);
        const queueBody = JSON.parse(queueRes.body);
        const allTasks = [...(queueBody.queued || []), ...(queueBody.running || [])];
        const task = allTasks.find((t: any) => t.id === body.taskId);
        expect(task.payload.context.taskGeneration.images).toBeUndefined();
        expect(task.payload.imagesCount).toBe(0);
        expect(task.payload.hasImages).toBe(false);
    });
});
