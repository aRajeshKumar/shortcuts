'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');
const { buildSync } = require('esbuild');
const { app, BrowserWindow, shell, webContents } = require('electron');
const { createCocClient, createCocTransport, ChatMode, ChatService, ProjectService } = require('@plusplusoneplusplus/coc-api');
const { CanvasRecordStore, NativeDatabase } = require('@plusplusoneplusplus/coc-native');
const coc = path.resolve(__dirname, '../../../coc');
const dist = path.join(__dirname, '..', '..', 'dist');
const { registerExtensionCanvasIpc, disposeExtensionCanvasIpc } = require(path.join(dist, 'extension-canvas-ipc.js'));
const { installBrowserWebviewGuard, registerBrowserEmbedder } = require(path.join(dist, 'browser-webview-guard.js'));

installBrowserWebviewGuard();
const external = [];
const consoleErrors = [];
app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => {
        if (event.level === 'error') consoleErrors.push(event.message);
    });
    contents.on('preload-error', (_event, _path, error) => consoleErrors.push(error.message));
});
shell.openExternal = async url => { external.push(url); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
    const deadline = Date.now() + 10_000;
    while (!await check()) {
        if (Date.now() > deadline) throw new Error('Canvas bridge condition timed out');
        await sleep(25);
    }
}

/** The server helpers of coc's comparison tests, compiled for this process. */
function serverHelpers(root) {
    const vitest = path.join(root, 'vitest.cjs');
    require('node:fs').writeFileSync(vitest, 'exports.afterAll = () => {};\n');
    const file = path.join(coc, 'test/conformance/without-node.ts');
    const { outputFiles } = buildSync({
        entryPoints: [file], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
        alias: { vitest },
    });
    const helpers = new Module(file);
    helpers.filename = file;
    helpers.paths = Module._nodeModulePaths(path.dirname(file));
    // The stand-in programs the helpers make run in Node, not in Electron.
    process.execPath = process.env.COC_E2E_NODE;
    helpers._compile(outputFiles[0].text, file);
    return helpers.exports;
}

/** Serves the page of the views, and passes everything else to coc-server. */
function pageServer(bundle, target) {
    const page = '<!doctype html><title>Canvas bridge</title><body><div id="react-root"></div><script src="/api/extension-view.js"></script></body>';
    return http.createServer((request, response) => {
        const own = { '/': ['text/html', page], '/api/extension-view.js': ['text/javascript', bundle] }[request.url];
        if (own) {
            response.writeHead(200, { 'Content-Type': own[0] });
            response.end(own[1]);
            return;
        }
        const { host, origin, ...headers } = request.headers;
        request.pipe(http.request(new URL(request.url, target()), { method: request.method, headers }, answer => {
            response.writeHead(answer.statusCode, answer.headers);
            answer.pipe(response);
        }).on('error', () => response.destroy()));
    });
}

// A failure closes the window before it is printed.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-bridge-e2e-'));
    let front, server, main;
    try {
        const workspaceId = 'workspace';
        const repo = path.join(root, 'repo');
        const folder = path.join(repo, '.github', 'extensions', 'interactive');
        await fs.mkdir(folder, { recursive: true });
        const source = await fs.readFile(path.join(__dirname, '..', '..', '..', 'coc', 'test', 'fixtures', 'canvas-extensions', 'interactive', 'extension.mjs'), 'utf8');
        const entryPath = path.join(folder, 'extension.mjs');
        const helperPath = path.join(folder, 'page.mjs');
        // The page shows a version from an imported file, and the extension has a second canvas.
        const changes = [
            ["response.end('<!doctype html>", "response.end('<p id=\"version\">' + version + '</p><!doctype html>"],
            ['canvases: [createCanvas({', "canvases: ['counter', 'second'].map(id => createCanvas({"],
            ["id: 'counter',", 'id,'],
            ['    })],', '    })),'],
        ];
        await fs.writeFile(entryPath, "import { version } from './page.mjs';\n" + changes.reduce((text, [from, to]) => {
            assert.ok(text.includes(from), `The fixture has no ${from}`);
            return text.replace(from, to);
        }, source.replaceAll('\r\n', '\n')));
        await fs.writeFile(helperPath, "export const version = 'first';\n");
        const entrySource = await fs.readFile(entryPath, 'utf8');
        // Extensions load the SDK of the coc package.
        await fs.mkdir(path.join(root, 'node_modules/@plusplusoneplusplus'), { recursive: true });
        await fs.symlink(coc, path.join(root, 'node_modules/@plusplusoneplusplus/coc'), 'junction');
        const { startWithoutNode } = serverHelpers(root);
        const start = async () => {
            front = await startWithoutNode(root, workspaceId, { disabledLlmTools: [] }, 'canvasExtensions:\n  enabled: true\n');
        };
        await start();
        const client = service => createCocClient(service, createCocTransport({ baseUrl: front.url }));
        const query = (sql, ...values) => {
            const database = new NativeDatabase(path.join(root, 'data/processes.db'));
            try {
                return database.prepare(sql).all(...values);
            } finally {
                database.close();
            }
        };
        await client(ProjectService).createRepo({ id: workspaceId, rootPath: repo, name: 'Fixture' });
        const made = await client(ChatService).createChat({ repoId: workspaceId, text: 'Hi', mode: ChatMode.ASK, title: 'Canvas', model: { provider: 'copilot' } });
        const chatId = made.chat.id;
        const replies = () => query("SELECT content FROM conversation_turns WHERE process_id = ? AND role = 'assistant' AND streaming = 0 ORDER BY turn_index", chatId);
        const answered = count => until(() => replies().length === count && query('SELECT status FROM processes WHERE id = ?', chatId)[0].status === 'completed');
        await answered(1);
        /** What the chat's agent gets from a call of the tool. */
        async function call(name, args) {
            const before = replies().length;
            await client(ChatService).sendMessage({ chatId, workspaceId, text: `call tool ${name} ${JSON.stringify(args)}` });
            await answered(before + 1);
            const text = replies().at(-1).content;
            return JSON.parse(text.slice(text.indexOf('{')));
        }
        async function tool(name, args) {
            const result = await call(name, args);
            assert.equal(result.success, true, JSON.stringify(result));
            return result;
        }
        const canvases = new CanvasRecordStore(path.join(root, 'data'));
        const saved = id => JSON.parse(canvases.getCanvas(workspaceId, id).content);
        const savedCount = () => canvases.listCanvases(workspaceId).length;
        const opened = await tool('manage_canvas', {
            action: 'open',
            canvasId: 'workspace:interactive/counter', instanceId: 'saved-instance', input: { count: 5 },
        });
        const component = path.resolve(__dirname, '../../../coc-dashboard/src/react/features/canvas/CopilotExtensionCanvasView.tsx');
        const relay = path.resolve(__dirname, '../../../coc-dashboard/src/react/shared/extension-pages/socket-relay.ts');
        const bundle = buildSync({
            stdin: { contents: `
                import React from 'react';
                import { createRoot } from 'react-dom/client';
                import { CopilotExtensionCanvasView, parseExtensionRuntimeReload } from ${JSON.stringify(component)};
                import { createExtensionPageSocketRelay } from ${JSON.stringify(relay)};
                window.connectExtensionPages = url => new Promise(resolve => {
                    const socket = new WebSocket(url);
                    const pages = createExtensionPageSocketRelay({ send: message => socket.send(JSON.stringify(message)) });
                    socket.onmessage = event => pages.onMessage(JSON.parse(event.data));
                    socket.onopen = () => { pages.onOpen(); resolve(); };
                });
                const root = createRoot(document.getElementById('react-root'));
                window.renderExtensionCanvases = records => root.render(records.map(record =>
                    <div key={record.id} data-canvas-id={record.id} style={{height: 320, width: 600}}>
                        <CopilotExtensionCanvasView workspaceId="workspace" canvasId={record.id} routingRef={null}
                            allowDesktopGuest runtimeReload={parseExtensionRuntimeReload(record.content)} />
                    </div>));
            `, resolveDir: path.resolve(__dirname, '../../../..'), loader: 'jsx' },
            bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
            define: { 'process.env.NODE_ENV': JSON.stringify('production') },
        }).outputFiles[0].contents;
        server = pageServer(bundle, () => front.url);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}/`;
        registerExtensionCanvasIpc(() => url);
        main = new BrowserWindow({
            show: true,
            webPreferences: {
                preload: path.join(dist, 'preload.js'), webviewTag: true,
                sandbox: true, contextIsolation: true, nodeIntegration: false,
            },
        });
        registerBrowserEmbedder(main, url);
        await main.loadURL(url);
        async function mount(viewId, reload = false) {
            const result = await main.webContents.executeJavaScript(`window.cocDesktop.extensionCanvas.open(
                ${JSON.stringify(viewId)}, 'workspace', ${JSON.stringify(opened.canvasId)}, ${reload})`);
            assert.equal(result.ok, true, result.message);
            const id = await main.webContents.executeJavaScript(`new Promise((resolve, reject) => {
                const guest = document.createElement('webview');
                guest.id = ${JSON.stringify(viewId)};
                guest.setAttribute('partition', ${JSON.stringify(result.partition)});
                guest.setAttribute('src', ${JSON.stringify(result.src)});
                guest.style.cssText = 'width:600px;height:400px';
                guest.addEventListener('dom-ready', () => resolve(guest.getWebContentsId()), { once: true });
                guest.addEventListener('did-fail-load', event => reject(new Error(event.errorDescription)), { once: true });
                document.body.appendChild(guest);
            })`);
            await main.webContents.executeJavaScript(`window.cocDesktop.extensionCanvas.adopt(${JSON.stringify(viewId)}, ${id})`);
            const guest = webContents.fromId(id);
            await until(async () => await guest.executeJavaScript('document.getElementById("count").textContent') === '5');
            return guest;
        }
        async function close(viewId, guest) {
            await main.webContents.executeJavaScript(`window.cocDesktop.extensionCanvas.close(${JSON.stringify(viewId)});
                document.getElementById(${JSON.stringify(viewId)}).remove()`);
            await until(() => guest.isDestroyed());
        }
        let guest = await mount('first-view');
        const result = await tool('invoke_canvas_action', { instanceId: opened.instanceId, actionName: 'increment' });
        assert.deepEqual(result, { success: true, result: 6 });
        await until(async () => await guest.executeJavaScript('document.getElementById("count").textContent') === '6');
        await guest.executeJavaScript('document.getElementById("external").click()');
        await until(() => external.length === 1);
        assert.deepEqual(external, ['https://example.test/extension']);
        assert.equal(guest.getURL(), opened.url);
        await main.webContents.executeJavaScript(`window.cocDesktop.extensionCanvas.close('first-view');
            document.getElementById('first-view').remove()`);
        await until(() => guest.isDestroyed());
        await front.kill();
        await start();
        guest = await mount('restored-view');
        assert.notEqual(guest.getURL(), opened.url);
        assert.equal(savedCount(), 1);
        assert.equal(saved(opened.canvasId).instanceId, opened.instanceId);
        assert.equal(await guest.executeJavaScript('document.getElementById("version").textContent'), 'first');
        await fs.writeFile(helperPath, "export const version = 'second';\n");
        assert.equal(await fs.readFile(entryPath, 'utf8'), entrySource);
        assert.equal(await guest.executeJavaScript('document.getElementById("version").textContent'), 'first');
        await close('restored-view', guest);
        guest = await mount('unchanged-runtime');
        assert.equal(await guest.executeJavaScript('document.getElementById("version").textContent'), 'first');
        const staleGuestId = guest.id;
        await close('unchanged-runtime', guest);
        guest = await mount('reloaded-view', true);
        assert.notEqual(guest.id, staleGuestId);
        assert.equal(await guest.executeJavaScript('document.getElementById("version").textContent'), 'second');
        await close('reloaded-view', guest);
        await fs.writeFile(helperPath, 'export const version = ;\n');
        const failed = await main.webContents.executeJavaScript(`window.cocDesktop.extensionCanvas.open(
            'invalid-code', 'workspace', ${JSON.stringify(opened.canvasId)}, true)`);
        assert.equal(failed.ok, false);
        assert.ok(failed.message, 'Runtime failure must reach the renderer');
        await fs.writeFile(helperPath, "export const version = 'recovered';\n");
        guest = await mount('recovered-view', true);
        assert.equal(await guest.executeJavaScript('document.getElementById("version").textContent'), 'recovered');
        assert.equal(savedCount(), 1);
        const reopened = saved(opened.canvasId);
        assert.equal(reopened.instanceId, opened.instanceId);
        assert.deepEqual(reopened.input, { count: 5 });
        await close('recovered-view', guest);
        const sibling = await tool('manage_canvas', {
            action: 'open', canvasId: 'workspace:interactive/second', instanceId: 'second-instance', input: { count: 5 },
        });
        const visibleIds = [opened.canvasId, sibling.canvasId];
        let renderFailure;
        let rendered;
        /** Shows the canvases as they are saved now. */
        async function refresh() {
            const records = JSON.stringify(visibleIds.map(id => canvases.getCanvas(workspaceId, id)));
            if (records === rendered) return;
            await main.webContents.executeJavaScript(`window.renderExtensionCanvases(${records})`);
            rendered = records;
        }
        let refreshing = true;
        const refreshes = (async () => {
            while (refreshing) {
                await refresh();
                await sleep(25);
            }
        })().catch(error => { renderFailure = error; });
        async function visibleGuests() {
            const ids = await main.webContents.executeJavaScript(`Array.from(document.querySelectorAll('#react-root webview'))
                .map(guest => { try { return guest.getWebContentsId(); } catch { return null; } }).filter(Boolean)`);
            return ids.map(id => webContents.fromId(id)).filter(Boolean);
        }
        async function renderedVersion(version) {
            if (renderFailure) throw renderFailure;
            try {
                const guests = await visibleGuests();
                return guests.length === 2 && (await Promise.all(guests.map(value => value.executeJavaScript(
                    'document.getElementById("version")?.textContent')))).every(value => value === version);
            } catch { return false; }
        }
        await until(() => renderedVersion('recovered'));
        // The agent is told which canvases are open, and reads what their pages show.
        const unread = await tool('read_canvas', { canvasId: opened.canvasId });
        assert.equal(unread.pageError, 'No CoC desktop window shows this extension page now');
        await main.webContents.executeJavaScript(`window.connectExtensionPages(${JSON.stringify(front.url.replace('http', 'ws') + '/ws')})`);
        const { page } = await tool('read_canvas', { canvasId: opened.canvasId });
        assert.match(page.text, /recovered/);
        assert.match(page.text, /5/);
        assert.equal(page.truncated, false);
        const prompts = await fs.readFile(path.join(root, 'cli.log'), 'utf8');
        assert.ok(prompts.includes('Extension canvases open in this chat'), 'The prompt names the open canvases');
        assert.ok(prompts.includes(`canvasId ${opened.canvasId}`));
        const beforeReload = (await visibleGuests()).map(value => value.id);
        await fs.writeFile(helperPath, "export const version = 'tool-reloaded';\n");
        assert.equal(await fs.readFile(entryPath, 'utf8'), entrySource);
        const reloaded = await tool('manage_canvas', { action: 'reload', instanceId: opened.instanceId });
        assert.deepEqual([...reloaded.refreshedCanvasIds].sort(), [...visibleIds].sort());
        await until(() => renderedVersion('tool-reloaded'));
        assert.ok((await visibleGuests()).every(value => !beforeReload.includes(value.id)));
        const markers = visibleIds.map(saved).map(value => value.runtimeReload.id);
        assert.equal(markers[0], markers[1]);
        const settledGuests = (await visibleGuests()).map(value => value.id);
        // Ordinary opens publish revisions but keep the reload marker and current guests.
        await tool('manage_canvas', { action: 'open', canvasId: 'workspace:interactive/counter', instanceId: opened.instanceId });
        await refresh();
        assert.deepEqual((await visibleGuests()).map(value => value.id), settledGuests);
        await fs.writeFile(helperPath, 'export const version = ;\n');
        const failure = await call('manage_canvas', { action: 'reload', instanceId: opened.instanceId });
        assert.equal(failure.success, false);
        for (const id of visibleIds) {
            assert.ok(saved(id).runtimeReload.error);
        }
        const reloadError = failure.error.message;
        await until(async () => await main.webContents.executeJavaScript(
            `(() => { const alerts = Array.from(document.querySelectorAll('#react-root [role="alert"]'));
                return alerts.length === 2 && alerts.every(value => value.textContent === ${JSON.stringify(reloadError)}); })()`));
        assert.equal((await visibleGuests()).length, 0);
        await fs.writeFile(helperPath, "export const version = 'tool-recovered';\n");
        await tool('manage_canvas', { action: 'reload', instanceId: opened.instanceId });
        await until(() => renderedVersion('tool-recovered'));
        assert.equal(savedCount(), 2);
        for (const id of visibleIds) {
            const record = saved(id);
            assert.deepEqual(record.input, { count: 5 });
            assert.equal(record.runtimeReload.error, undefined);
        }
        refreshing = false;
        await refreshes;
        assert.equal(renderFailure, undefined);
        assert.deepEqual(consoleErrors, [], `Renderer console/page errors: ${consoleErrors.join('\n')}`);
        console.log('E2E::' + JSON.stringify({
            sdk: true, preload: true, savedReopen: true, agentActionSse: true, external: true, restoredAfterRestart: true,
            pageRead: true, importedCodeReload: true, freshGuest: true, invalidCodeRecovery: true, consoleErrors: 0,
            toolReload: true, multipleVisibleInstances: true, reloadMarkerNoLoop: true,
        }));
    } finally {
        disposeExtensionCanvasIpc();
        if (main && !main.isDestroyed()) main.destroy();
        if (server) {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
        await front?.kill();
        await fs.rm(root, { recursive: true, force: true });
    }
}).then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
});
