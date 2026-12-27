import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { once } from 'events';
import { WebSocket } from 'ws';
import { describe, expect, it } from 'vitest';
import { createCocClient, createCocTransport, ProjectService } from '@plusplusoneplusplus/coc-api';
import { damagedFrames, invalidAddresses, rawRequest, resetUpgrade, sendDamagedFrame } from '../server/request-address-fixture';
import { rustFrontUnavailable, startRustFront } from './targets';

async function checkAddresses(url: string): Promise<void> {
    for (const [target, upgrade] of invalidAddresses) {
        const result = await rawRequest(url, target, upgrade);
        expect([400, 404], `${target} ${upgrade ? 'upgrade' : 'HTTP'}`).toContain(result.status);
        const health = await rawRequest(url, '/api/health');
        expect(health.status, `health after ${target}`).toBe(200);
        expect(JSON.parse(health.body).status).toBe('ok');
    }
    for (const [target, headers] of [
        ['/%ZZ', {}],
        ['/ws', { Origin: 'https://example.invalid' }],
        [`/remote/${encodeURIComponent('https://unregistered.invalid')}/ws`, {}],
    ] as const) {
        for (let attempt = 0; attempt < 15; attempt++) {
            await resetUpgrade(url, target, headers);
            expect((await rawRequest(url, '/api/health')).status, `health after resetting ${target}`).toBe(200);
        }
    }
}

async function checkFrames(url: string, targets: string[]): Promise<void> {
    for (const target of targets) {
        for (const query of ['', '?workspaceId=missing&editingSessionId=missing']) {
            for (const [name, frame] of damagedFrames) {
                await sendDamagedFrame(url, target + query, frame);
                expect((await rawRequest(url, '/api/health')).status, `health after ${name} on ${target}${query}`).toBe(200);
            }
        }
    }
}

async function checkTerminalMessages(url: string, dataDir: string): Promise<void> {
    const rootPath = path.join(dataDir, 'terminal-workspace');
    fs.mkdirSync(rootPath);
    execFileSync('git', ['init', '-q', rootPath]);
    const projects = createCocClient(ProjectService, createCocTransport({ baseUrl: url }));
    const { repo } = await projects.createRepo({ rootPath, name: 'Terminal message test' });
    expect(repo?.id).toBeTruthy();
    const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/ws/terminal?workspaceId=${encodeURIComponent(repo!.id)}`);
    try {
        await once(socket, 'open');
        const messages = [
            null,
            ...['terminal-attach', 'terminal-close'].flatMap(type => [
                { type }, { type, sessionId: null }, { type, sessionId: {} },
            ]),
        ];
        for (const message of messages) {
            const response = once(socket, 'message');
            socket.send(JSON.stringify(message));
            const [data] = await response;
            expect(JSON.parse(String(data))).toEqual({
                type: 'terminal-error', sessionId: null, message: 'Invalid terminal message',
            });
            expect(socket.readyState).toBe(WebSocket.OPEN);
            expect((await rawRequest(url, '/api/health')).status, `health after ${JSON.stringify(message)}`).toBe(200);
        }
        const response = once(socket, 'message');
        socket.send(JSON.stringify({ type: 'terminal-attach', sessionId: 'missing' }));
        const [data] = await response;
        expect(JSON.parse(String(data))).toMatchObject({ type: 'terminal-error', message: 'Terminal session not found' });
    } finally {
        socket.terminate();
    }
}

const why = rustFrontUnavailable();
describe.skipIf(why !== undefined)(`malformed addresses${why ? ` [skipped: ${why}]` : ''}`, () => {
    it('are refused without stopping the server', async () => {
        const front = await startRustFront('127.0.0.1', {}, true);
        try {
            await checkAddresses(front.url);
            await checkFrames(front.url, ['/ws/terminal', '/ws/language-server']);
            await checkTerminalMessages(front.url, front.dataDir);
        } finally {
            await front.close();
        }
    }, 120_000);
});
