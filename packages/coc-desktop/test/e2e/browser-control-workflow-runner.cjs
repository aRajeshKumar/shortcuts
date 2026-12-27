'use strict';

// Only the agent is a stand-in: each turn's calls are scripted here. Every browser
// command crosses a real coc-server, SPA handler, preload, main and CDP.
const { app, BrowserWindow, Menu, nativeImage } = require('electron');
const { buildSync } = require('esbuild');
const { createServer, request: forward } = require('node:http');
const childProcess = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

process.on('uncaughtException', error => {
    console.error(error);
    app.exit(1);
});

const data = process.env.COC_BROWSER_WORKFLOW_DATA;
const engine = process.env.COC_BROWSER_E2E_ENGINE;
const frameWorkflow = process.env.COC_BROWSER_E2E_FRAMES === '1';
const coc = require('@plusplusoneplusplus/coc-native');
const nativeBinary = engine === 'webview2' ? coc.loadWebView2Binary() : engine === 'wkwebview' ? coc.loadWkWebViewBinary() : undefined;
let nativeHelperPid;
// macOS has no UI Automation peer for the helper's native chrome, so the runner reads it from
// the real helper over the same stdio: it taps main's `control-activity` writes and the
// helper's `popup-opened` events, and sends its own `view-state` requests with ids far above
// main's sequence (main ignores replies it never asked for).
const wkWebView = { child: undefined, popups: [], activity: new Map(), replies: new Map(), sequence: 2 ** 40 };
const spawn = childProcess.spawn;
childProcess.spawn = function (binary, ...args) {
    const child = spawn.call(this, binary, ...args);
    if (nativeBinary && binary === nativeBinary) nativeHelperPid = child.pid;
    if (engine === 'wkwebview' && binary === nativeBinary) tapWkWebView(child);
    return child;
};
function tapWkWebView(child) {
    wkWebView.child = child;
    const write = child.stdin.write;
    child.stdin.write = function (chunk, ...rest) {
        for (const line of String(chunk).split('\n')) {
            const command = line ? JSON.parse(line) : undefined;
            if (command?.op === 'control-activity') wkWebView.activity.set(command.viewId, command.turnId);
        }
        return write.call(this, chunk, ...rest);
    };
    let buffer = '';
    child.stdout.on('data', chunk => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
            const message = JSON.parse(buffer.slice(0, end));
            buffer = buffer.slice(end + 1);
            if (message.event === 'popup-opened') wkWebView.popups.push(message);
            wkWebView.replies.get(message.id)?.(message);
        }
    });
}
function wkWebViewState(viewId) {
    const id = ++wkWebView.sequence;
    return new Promise(resolve => {
        wkWebView.replies.set(id, message => { wkWebView.replies.delete(id); resolve(message.result); });
        wkWebView.child.stdin.write(JSON.stringify({ id, op: 'view-state', viewId }) + '\n');
    });
}
app.setPath('userData', data);
if (frameWorkflow) {
    app.commandLine.appendSwitch('site-per-process');
    app.commandLine.appendSwitch('host-resolver-rules', 'MAP localhost 127.0.0.1');
}
const { registerBrowserViewIpc, registerBrowserEmbedder, disposeBrowserViews } = require('../../dist/browser-view-host');
const conformance = path.resolve(__dirname, '../../../coc/test/conformance');
// The server and agent of coc's conformance tests, whose cleanup there is the test runner's.
const { startWithoutNode, ScriptedAgent, api } = (() => {
    const code = buildSync({
        stdin: {
            contents: `export { startWithoutNode } from './without-node'; export { ScriptedAgent } from './scripted-agent'; export * as api from '@plusplusoneplusplus/coc-api';`,
            resolveDir: conformance,
        },
        bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
    }).outputFiles[0].text;
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', '__dirname', code)(
        name => name === 'vitest' ? { afterAll() {} } : require(name), loaded, loaded.exports, conformance);
    return loaded.exports;
})();
const renderer = buildSync({
    entryPoints: [path.join(__dirname, 'browser-control-workflow-renderer.tsx')],
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;
const page = `<!doctype html><title>Workflow fixture</title>
    <label>Message<input aria-label="Message"></label><button>Publish</button><p id="result">Waiting</p>
    <button id="popup">Open popup</button><button id="sibling">Open sibling</button>
    <script>
        window.events = [];
        document.querySelector('input').addEventListener('input', e => events.push({type:e.type,trusted:e.isTrusted}));
        document.querySelector('button').addEventListener('click', e => {
            events.push({type:e.type,trusted:e.isTrusted});
            document.getElementById('result').textContent = 'Published: ' + document.querySelector('input').value;
        });
        for (const id of ['popup', 'sibling']) {
            document.getElementById(id).addEventListener('click', () => {
                window.open('/page?native=' + id, id, 'width=480,height=560');
            });
        }
    </script>`;
// Large, but within the 1,000,000 characters one read or snapshot may walk.
const largePage = `<!doctype html><title>Large bounded fixture</title><h1>Large content</h1>
    <pre></pre><button id="large-name">Large name</button><div id="many"></div><button>After large name</button>
    <script>
        document.querySelector('pre').textContent = '0123456789'.repeat(40000) + 'TAIL_MARKER';
        for (let i = 0; i < 60; i++) document.getElementById('many').append(Object.assign(document.createElement('button'), { title: 'long '.repeat(50) + i }));
        document.getElementById('large-name').setAttribute('aria-label', 'quoted"slash\\\\'.repeat(30000));
    </script>`;
const cancellations = [];
let agent;
let cocServer;
const server = createServer((req, res) => {
    // The dashboard's API calls go on to the CoC server.
    if (req.url.includes('/rpc/')) {
        if (req.url.endsWith('/coc.v1.ChatService/StopChat')) {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => cancellations.push(JSON.parse(body).id));
        }
        const { host: _host, ...headers } = req.headers;
        req.pipe(forward(cocServer.url + req.url.slice(req.url.indexOf('/rpc/')), { method: req.method, headers }, answer => {
            res.writeHead(answer.statusCode, answer.headers);
            answer.pipe(res);
        }).on('error', () => res.destroy()));
        return;
    }
    if (req.url.startsWith('/large')) res.setHeader('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'; require-trusted-types-for 'script'");
    res.setHeader('content-type', req.url === '/renderer.js' ? 'application/javascript' : req.url === '/style.css' ? 'text/css' : 'text/html');
    res.end(req.url === '/renderer.js' ? renderer : req.url === '/style.css'
        ? readFileSync(path.join(__dirname, '../../../coc-dashboard/dist/bundle.css'))
        : frameWorkflow && req.url.startsWith('/route-frame')
            ? '<!doctype html><title>Synthetic route frame</title><p>Route frame sentinel</p><input aria-label="Route frame input"><button onclick="document.querySelector(\'p\').textContent=document.querySelector(\'input\').value">Route frame save</button>'
        : req.url.startsWith('/large') ? largePage : req.url.startsWith('/page') ? page
            : `<!doctype html><link rel="stylesheet" href="/style.css"><script>window.__DASHBOARD_CONFIG__={features:{browserControlEnabled:true},apiBasePath:"/api"};window.cocServerUrl=${JSON.stringify(cocServer.url)}</script><div id="root"></div><script src="/renderer.js"></script>`);
});
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
    for (let i = 0; i < 200; i++) {
        const value = await check();
        if (value) return value;
        await pause(25);
    }
    throw new Error(`Timed out: ${label}`);
}
const client = service => api.createCocClient(service, api.createCocTransport({ baseUrl: cocServer.url }));
async function startCoc() {
    agent = await ScriptedAgent.start();
    const { execPath } = process;
    // The fake agent is a script for the Node that runs the tests.
    process.execPath = process.env.COC_BROWSER_E2E_NODE;
    cocServer = await startWithoutNode(path.join(data, 'coc'), 'workspace-a', {}, 'browserControl:\n  enabled: true\n', agent.env)
        .finally(() => { process.execPath = execPath; });
    for (const id of ['workspace-a', 'workspace-b']) {
        const rootPath = path.join(data, id);
        mkdirSync(rootPath);
        await client(api.ProjectService).createRepo({ id, rootPath, name: id });
    }
}
/** The chats by the names they have here, each with the turn that runs. */
const chats = new Map();
const chatId = name => chats.get(name).id;
async function idle(id) {
    await until(async () => (await client(api.ChatService).getChat({ id })).chat.state !== api.ChatState.WORKING, 'the end of the turn before');
}
/** The next turn of a chat: what its agent was asked, and its calls of the browser tool. */
async function turn(workspaceId, name, text) {
    const chat = chats.get(name);
    if (chat) {
        chat.running.end();
        await idle(chat.id);
        await client(api.ChatService).sendMessage({ chatId: chat.id, text });
    } else {
        const made = await client(api.ChatService).createChat({ repoId: workspaceId, text, mode: api.ChatMode.ASK, title: name });
        chats.set(name, { id: made.chat.id });
    }
    const running = await agent.turn(text.replace(/^\/browser /, ''));
    chats.get(name).running = running;
    return { prompt: running.prompt, browser: command => running.call('browser', command), end: () => running.end() };
}
const BROWSER_MODE = 'Browser mode is active';
function driver(context) {
    return async command => {
        const { text, isError } = await context.browser(command);
        assert(!isError, `${command.action}: ${text}`);
        return text;
    };
}
async function finish(windows) {
    await disposeBrowserViews();
    for (const win of windows) win.destroy();
    agent.close();
    await cocServer.close();
    server.close();
    app.exit(0);
}

app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    await startCoc();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    registerBrowserViewIpc(path.join(data, 'desktop'));
    const windows = [];
    async function windowFor(workspaceId) {
        const win = new BrowserWindow({
            width: 900, height: 700, show: true,
            webPreferences: { preload: path.resolve(__dirname, '../../dist/preload.js'),
                contextIsolation: true, sandbox: true, webviewTag: true },
        });
        windows.push(win);
        const url = `${origin}/?workspace=${workspaceId}`;
        registerBrowserEmbedder(win, url);
        win.webContents.on('console-message', event => console.error('Renderer:', event.message));
        await win.loadURL(url);
        const js = code => win.webContents.executeJavaScript(code);
        await until(() => js('window.workflow?.ready'), `${workspaceId} capability handshake`);
        const selected = await js(`window.cocDesktop.browser.setDefaultEngine(${JSON.stringify(engine)})`);
        assert(selected.ok, `Engine ${engine} is unavailable: ${JSON.stringify(selected)}`);
        return { win, js };
    }

    const owner = await windowFor('workspace-a');
    assert(!await owner.js('window.workflow.panelOpen'), 'Fixture panel must begin collapsed');
    const parsed = await owner.js(`window.workflow.parse('/browser publish the fixture message', true)`);
    assert(parsed.metaCommands.includes('browser') && parsed.prompt === 'publish the fixture message', 'Actual slash parser failed');
    const context = await turn('workspace-a', 'conversation-a', `/browser ${parsed.prompt}`);
    assert(context.prompt.includes(BROWSER_MODE), 'Actual turn activation prompt missing');
    let call = driver(context);
    const opened = await call({ action: 'open', url: origin + '/page?owner=a' });
    assert(opened.includes('Workflow fixture'), 'Open did not wait for actual fixture document');
    await until(() => owner.js('window.workflow.panelOpen && window.workflow.tabs.length === 1'), 'closed panel reveal');
    const tab = (await owner.js('window.workflow.tabs'))[0];
    assert(tab.ownerWorkspaceId === 'workspace-a' && tab.ownerRoutingRef === 'workspace-a'
        && (await owner.js('window.workflow.reveals')).every(event => event.processId === chatId('conversation-a')
            && event.workspaceId === 'workspace-a' && event.viewId === tab.resourceId), 'Reveal lost workspace/conversation ownership');
    const snapshot = await call({ action: 'snapshot' });
    const input = snapshot.match(/^(e\d+) textbox "Message"/m)?.[1];
    const button = snapshot.match(/^(e\d+) button "Publish"/m)?.[1];
    assert(input && button, `No input/button refs in live snapshot: ${snapshot}`);
    await call({ action: 'type', ref: input, text: 'isolated relay works' });
    await call({ action: 'click', ref: button });
    const read = await call({ action: 'read' });
    const parseEvaluation = text => JSON.parse(text.slice(text.indexOf('\n') + 1));
    const report = parseEvaluation(await call({ action: 'eval', js: '({events:window.events, bridge:typeof window.cocDesktop, require:typeof require})' }));
    assert(read.includes('Published: isolated relay works'), `Live page read failed: ${read}; ${JSON.stringify(report)}`);
    assert(report.events.length >= 2 && report.events.every(event => event.trusted), 'Input was not trusted CDP input');
    assert(report.bridge === 'undefined' && report.require === 'undefined', 'Guest exposed privileged bridge');
    if (frameWorkflow) {
        await call({ action: 'eval', js: `document.body.insertAdjacentHTML('beforeend',${JSON.stringify(
            `<iframe src="${origin.replace('127.0.0.1', 'localhost')}/route-frame" name="route-child" style="width:500px;height:200px;border:5px solid teal"></iframe>`)})` });
        const frameSnapshot = await until(async () => {
            // A frame committing during the snapshot asks for a re-snapshot, as the agent would retry.
            const result = await context.browser({ action: 'snapshot' });
            if (result.isError && result.text.includes('re-snapshot')) return false;
            assert(result.isError === false, `snapshot: ${result.text}`);
            return result.text.includes('Route frame input') && result.text;
        }, 'frame-enabled cross-site relay snapshot');
        const frameInput = frameSnapshot.match(/^\s*(e\d+) textbox "Route frame input"/m)?.[1];
        const frameSave = frameSnapshot.match(/^\s*(e\d+) button "Route frame save"/m)?.[1];
        const frames = await call({ action: 'frames' });
        const frame = frames.match(/\[frame ([^\s|]+) \| name "route-child" \|/)?.[1];
        assert(frame && frameInput && frameSave, `Frame metadata/refs lost in relay: ${frameSnapshot}\n${frames}`);
        await call({ action: 'type', ref: frameInput, text: 'frame relay value' });
        await call({ action: 'click', ref: frameSave });
        const frameRead = await call({ action: 'read', frame });
        assert(frameRead.includes('frame relay value') && frameRead.includes('[frame '), 'Frame read lost scoped output');
        assert(parseEvaluation(await call({ action: 'eval', frame, js: 'document.querySelector("p").textContent' })) === 'frame relay value',
            'Explicit frame eval did not cross the production route');
        assert(parseEvaluation(await call({ action: 'eval', js: 'document.title' })) === 'Workflow fixture', 'Explicit frame eval changed the default context');
        const foreign = await windowFor('workspace-b');
        const foreignContext = await turn('workspace-b', 'frame-foreign', '/browser synthetic isolation');
        const foreignCall = driver(foreignContext);
        await foreignCall({ action: 'open', url: origin + '/page?owner=foreign-frame' });
        const foreignHandle = await foreignContext.browser({ action: 'read', frame });
        assert(foreignHandle.isError && /stale frame/.test(foreignHandle.text),
            'Foreign workspace reused a frame handle');
        const foreignRef = await foreignContext.browser({ action: 'click', ref: frameInput });
        assert(foreignRef.isError && /stale ref/.test(foreignRef.text),
            'Another view reused a returned frame ref');
        const ownerTabId = `t${owner.win.webContents.id}:${tab.resourceId}`;
        await foreign.js(`window.cocDesktop.browser.control.bindScope('workspace-a','remote:synthetic:workspace-a')`);
        const cloneIsolation = await foreign.js(`window.cocDesktop.browser.control.execute({
            id:'frame-clone-isolation',workspaceId:'workspace-a',processId:'frame-foreign',framesEnabled:true,
            selectedTab:${JSON.stringify(ownerTabId)},command:{action:'read',frame:${JSON.stringify(frame)}}
        }).then(() => '',error => error.message)`);
        assert(cloneIsolation.includes('not found in this workspace'), 'Clone with the same raw workspace controlled the local frame');
        const wrongScope = await owner.js(`window.cocDesktop.browser.control.execute({
            id:'frame-workspace-isolation',workspaceId:'workspace-b',processId:'conversation-a',framesEnabled:true,
            selectedTab:${JSON.stringify(ownerTabId)},command:{action:'read',frame:${JSON.stringify(frame)}}
        }).then(() => '',error => error.message)`);
        assert(wrongScope.includes('workspace scope changed'), 'Frame command crossed the bound workspace');
        const file = path.join(data, 'frame-excluded.html');
        writeFileSync(file, '<!doctype html><title>Frame excluded preview</title><p>Synthetic preview</p>');
        await owner.js(`window.workflow.setFile(${JSON.stringify(file)})`);
        await until(() => owner.js(`window.workflow.states.some(state=>state.title==='Frame excluded preview'&&!state.loading)`), 'frame-mode excluded file preview');
        assert(!(await call({ action: 'tabs' })).includes('Frame excluded preview'), 'Frame mode exposed a file preview');
        const fileRejected = await context.browser({
            action: 'select', tab: `t${owner.win.webContents.id}:html-page:excluded-file`,
        });
        assert(fileRejected.isError, 'Frame mode selected a file preview');
        await owner.js(`window.cocDesktop.browser.control.releaseFrames('workspace-a')`);
        const releasedFrame = await context.browser({ action: 'read', frame });
        assert(releasedFrame.isError && releasedFrame.text.includes('stale frame'),
            'Idle frame release retained a usable context handle');
        console.log('E2E::' + JSON.stringify({ engine, frameRoute: true, automaticSnapshot: true,
            frameReadEval: true, frameOwnedInput: true, defaultContext: true,
            frameOwnerIsolation: true, frameCloneIsolation: true, frameFileExcluded: true }));
        await finish(windows);
        return;
    }
    owner.win.setSize(1800, 1000);
    await owner.js('window.workflow.resizePanel(1600, 800)');
    await until(() => owner.js(`document.getElementById('panel').getBoundingClientRect().width === 1600`), 'expanded browser panel');
    const zoomed = await owner.js('window.cocDesktop.browser.setPageZoom(200)');
    assert(zoomed.ok, 'Actual page-zoom IPC failed');
    // 200% zoom halves the 1600 DIP panel to 800 CSS pixels; at least 2 device pixels each exceed the
    // 1280 px budget. Measure the width: WebKit before macOS 26 leaves page zoom out of devicePixelRatio.
    // Only a width just under 800 means both applied: the old view is at most 640 (100%) or 320 (200%)
    // CSS pixels, the resized one about 1600 before the zoom lands.
    const highDpiViewport = await until(async () => {
        const viewport = parseEvaluation(await call({ action: 'eval', js: '({width:innerWidth})' }));
        return viewport.width > 700 && viewport.width <= 800 ? viewport : false;
    }, 'high-DPI viewport exceeding the unscaled screenshot budget');
    // Screenshots always save to a workspace-scoped file; pixels attach only on request.
    const nativeScreenshot = await context.browser({ action: 'screenshot', view: true });
    const image = nativeScreenshot.content.find(part => part.type === 'image');
    assert(!nativeScreenshot.isError && image?.mimeType === 'image/jpeg', `Native tool screenshot failed: ${nativeScreenshot.text}`);
    const pixels = Buffer.from(image.data, 'base64');
    const savedScreenshot = nativeScreenshot.text.match(/saved: !\[screenshot\]\(<([^>]+)>\)/)?.[1];
    assert(savedScreenshot && existsSync(savedScreenshot) && readFileSync(savedScreenshot).equals(pixels), 'Native screenshot file was not saved');
    const screenshot = nativeImage.createFromBuffer(pixels).getSize();
    assert(screenshot.width > 0 && screenshot.width <= 1280, 'Screenshot exceeded its budget');
    const resetZoom = await owner.js('window.cocDesktop.browser.setPageZoom(100)');
    assert(resetZoom.ok, 'Page zoom reset failed');
    await owner.js('window.workflow.resizePanel(640, 520)');
    owner.win.setSize(900, 700);
    const ownerTabs = await call({ action: 'tabs' });
    assert(ownerTabs.includes(`t${owner.win.webContents.id}:`) && ownerTabs.includes(engine), 'Tab did not belong to actual owner/engine');

    const followUp = await turn('workspace-a', 'conversation-a', 'read the result again');
    assert(followUp.prompt.includes(BROWSER_MODE), 'Follow-up lost sticky activation');
    assert((await driver(followUp)({ action: 'read' })).includes('Published: isolated relay works'), 'Follow-up lost selected live tab');
    call = driver(followUp);
    const independent = await turn('workspace-a', 'conversation-independent', 'inspect browser');
    const unselected = await independent.browser({ action: 'read' });
    assert(!independent.prompt.includes(BROWSER_MODE) && unselected.isError
        && unselected.text.includes('No browser tab selected'), 'Selected tab leaked across conversations');

    const foreign = await windowFor('workspace-b');
    const foreignContext = await turn('workspace-b', 'conversation-b', '/browser other workspace');
    const foreignCall = driver(foreignContext);
    await foreignCall({ action: 'open', url: origin + '/page?owner=b' });
    const foreignTabs = await foreignCall({ action: 'tabs' });
    const foreignId = foreignTabs.split(' ')[0];
    assert(!(await call({ action: 'tabs' })).includes('owner=b'), 'Another workspace URL leaked into tabs');
    const rejected = await followUp.browser({ action: 'select', tab: foreignId });
    assert(rejected.isError && rejected.text.includes('not found in this workspace'), 'Foreign tab selection succeeded');
    const wrongScope = await owner.js(`window.cocDesktop.browser.control.execute({
        id:'wrong-workspace', workspaceId:'workspace-b', processId:'conversation-a', command:{action:'tabs'}
    }).then(() => '', error => error.message)`);
    assert(wrongScope.includes('workspace scope changed'), 'Main IPC accepted a request outside its bound owner scope');

    const largeContext = await turn('workspace-a', 'conversation-large', '/browser large results');
    const largeCall = driver(largeContext);
    await largeCall({ action: 'open', url: origin + '/large', newTab: true });
    const lastResult = () => owner.js('window.workflow.lastResult');
    const largeTab = (await lastResult()).tab;
    const largeRead = await largeCall({ action: 'read' });
    const firstPage = await lastResult();
    assert(largeRead.length <= 8000 && firstPage.text.length === 8000 && firstPage.textTotal > 400000, 'Large read was not paged before transport');
    const nextOffset = Number(largeRead.match(/offset=(\d+)/)?.[1]);
    assert(nextOffset === largeRead.slice(largeRead.indexOf('\n') + 1).split('\n[/frame ')[0].length, 'Read continuation skips characters');
    await largeCall({ action: 'read', offset: nextOffset });
    assert((await lastResult()).text.startsWith(firstPage.text.slice(nextOffset)), 'Large read applied its offset twice');
    const largeTail = await largeCall({ action: 'read', offset: firstPage.textTotal - 200 });
    assert(largeTail.includes('TAIL_MARKER'), `Large read tail is inaccessible: ${largeTail.slice(0, 500)}`);
    const largeSnapshot = await largeCall({ action: 'snapshot', all: true });
    assert(largeSnapshot.length <= 6000 && largeSnapshot.includes('truncated'), 'Large snapshot exceeded its display budget');
    const { interactiveElements } = await lastResult();
    assert(interactiveElements.some(element => element.name === 'After large name')
        && interactiveElements.length >= 62
        && interactiveElements.every(element => element.name.length <= 160), 'Snapshot lost interactive baselines or sent unbounded names');
    // Nothing has focused this page yet: a key press must not need an earlier click.
    const quietDelta = await largeCall({ action: 'press', key: 'Escape' });
    assert(quietDelta.split('\n').length === 2 && quietDelta.split('\n')[1].startsWith('[frame '), `Paged snapshot lost the delta baseline: ${quietDelta.slice(0, 500)}`);
    const largeEval = await largeCall({ action: 'eval', js: "'x'.repeat(1100000)" });
    assert(largeEval.length === 4000 && largeEval.endsWith('truncated - return a smaller result'), 'Large eval was not bounded before transport');
    await largeCall({ action: 'eval', js: "document.title = 'x'.repeat(1100000); true" });
    await largeCall({ action: 'wait', ms: 50 });
    await largeCall({ action: 'eval', js: 'document.title = "Large bounded fixture"; true' });
    const largeViewId = /^t\d+:(.+)$/.exec(largeTab)[1];
    await owner.js(`window.cocDesktop.browser.close(${JSON.stringify(largeViewId)})`);
    assert((await call({ action: 'read' })).includes('Published: isolated relay works'), 'Large results disrupted another shared view');

    // Exercise the same native popup lifecycle through both engines, including Windows CI.
    const rootId = ownerTabs.split('\n').find(line => line.includes('owner=a')).split(' ')[0];
    await call({ action: 'select', tab: rootId });
    const openerSnapshot = await call({ action: 'snapshot' });
    const popupButton = openerSnapshot.match(/^(e\d+) button "Open popup"/m)?.[1];
    const siblingButton = openerSnapshot.match(/^(e\d+) button "Open sibling"/m)?.[1];
    assert(popupButton && siblingButton, 'Missing native-popup opener refs');
    await call({ action: 'click', ref: popupButton });
    await call({ action: 'click', ref: siblingButton });
    const popupTabs = await until(async () => {
        const tabs = await call({ action: 'tabs' });
        return tabs.includes('native=popup') && tabs.includes('native=sibling') ? tabs : false;
    }, 'owner-scoped native popup discovery');
    const popupId = popupTabs.split('\n').find(line => line.includes('native=popup')).split(' ')[0];
    const siblingId = popupTabs.split('\n').find(line => line.includes('native=sibling')).split(' ')[0];
    assert(popupId.startsWith(`t${owner.win.webContents.id}:browser-popout-`)
        && siblingId.startsWith(`t${owner.win.webContents.id}:browser-popout-`), 'Popup lost opener ownership');
    assert(!(await foreignCall({ action: 'tabs' })).includes('native='), 'Native popup leaked to another workspace');
    const foreignPopup = await foreignContext.browser({ action: 'select', tab: popupId });
    assert(foreignPopup.isError && foreignPopup.text.includes('not found'), 'Foreign workspace controlled native popup');
    await call({ action: 'select', tab: popupId });
    const popupSnapshot = await call({ action: 'snapshot' });
    const popupInput = popupSnapshot.match(/^(e\d+) textbox "Message"/m)?.[1];
    const popupPublish = popupSnapshot.match(/^(e\d+) button "Publish"/m)?.[1];
    assert(popupInput && popupPublish, 'Popup did not expose its own page refs');
    await call({ action: 'type', ref: popupInput, text: 'popup relay works' });
    await call({ action: 'click', ref: popupPublish });
    assert((await call({ action: 'read' })).includes('Published: popup relay works'), 'Native popup trusted input/read failed');
    const popupReport = parseEvaluation(await call({ action: 'eval',
        js: '({events:window.events, bridge:typeof window.cocDesktop, require:typeof require})' }));
    assert(popupReport.events.length >= 2 && popupReport.events.every(event => event.trusted)
        && popupReport.bridge === 'undefined' && popupReport.require === 'undefined', 'Native popup input or attachment policy failed');
    await call({ action: 'eval', js: 'setTimeout(() => window.close(), 250); true' });
    await until(async () => !(await call({ action: 'tabs' })).includes(popupId), 'page-requested native popup close');
    const stalePopup = await followUp.browser({ action: 'read' });
    assert(stalePopup.isError && stalePopup.text.includes('not found'), 'Closed popup retained a usable selection');
    await call({ action: 'select', tab: siblingId });
    assert((await call({ action: 'read' })).includes('Waiting'), 'Closing one popup destroyed its sibling');
    await call({ action: 'select', tab: rootId });
    assert((await call({ action: 'read' })).includes('Published: isolated relay works'), 'Popup state overwrote the root page');
    await owner.js(`window.cocDesktop.browser.close(${JSON.stringify(tab.resourceId)})`);
    await until(async () => !(await call({ action: 'tabs' })).includes(siblingId), 'opener close removes native popup descendants');

    const file = path.join(data, 'preview.html');
    writeFileSync(file, '<!doctype html><title>Excluded file preview</title><p>Local preview</p>');
    await owner.js(`window.workflow.setFile(${JSON.stringify(file)})`);
    await until(() => owner.js(`window.workflow.states.some(state =>
        state.viewId === 'html-page:excluded-file' && state.title === 'Excluded file preview' && !state.loading)`), 'local preview load');
    assert(!(await call({ action: 'tabs' })).includes('Excluded file preview'), 'File preview leaked into URL tabs');

    const unregistered = new BrowserWindow({
        show: false, webPreferences: { preload: path.resolve(__dirname, '../../dist/preload.js'),
            contextIsolation: true, sandbox: true },
    });
    windows.push(unregistered);
    await unregistered.loadURL(origin + '/page?unregistered');
    const unauthorized = await unregistered.webContents.executeJavaScript(`window.cocDesktop.browser.control
        .bindScope('workspace-a', 'workspace-a').then(() => '', error => error.message)`);
    assert(unauthorized.includes('registered SPA main frame'), 'Unregistered window could bind browser control');

    // A follow-up routed through another SPA still drives, reveals and badges the original owner.
    owner.win.focus();
    await pause(150);
    const visibleContext = await turn('workspace-a', 'conversation-visible', '/browser visibility');
    const visibleCall = driver(visibleContext);
    await visibleCall({ action: 'open', url: origin + '/page?visibility' });
    await until(() => owner.js('!!document.querySelector("[data-testid=browser-control-badge]")'), 'owner controlling badge');
    const routing = await windowFor('workspace-a');
    routing.win.focus();
    await pause(150);
    const visibleFollowUp = await turn('workspace-a', 'conversation-visible', 'read the remembered tab');
    const followCall = driver(visibleFollowUp);
    await owner.js('window.workflow.collapse()');
    await followCall({ action: 'read' });
    assert((await routing.js('window.workflow.messages')).includes('read'), 'Follow-up did not route through the other SPA');
    await until(() => owner.js('window.workflow.panelOpen && !!document.querySelector("[data-testid=browser-control-badge]")'), 'cross-window remembered-tab reveal/badge');
    assert(await owner.js('window.workflow.activity?.processId === ' + JSON.stringify(chatId('conversation-visible'))), 'Follow-up badge lost conversation');
    const activeTurn = await owner.js('window.workflow.activity.turnId');
    followUp.end();
    await idle(chatId('conversation-a'));
    await pause(50);
    assert(await owner.js(`window.workflow.activity?.turnId === ${JSON.stringify(activeTurn)}`), 'Previous conversation clear erased new badge');
    await owner.js('document.querySelector("[aria-label=\\"Stop AI browser control\\"]").click()');
    await until(() => cancellations.includes(chatId('conversation-visible')), 'owner SPA Stop cancellation');
    await until(() => owner.js('!document.querySelector("[data-testid=browser-control-badge]")'), 'owner Stop clears badge');

    const nativeContext = await turn('workspace-a', 'conversation-visible', 'control a popup');
    const nativeCall = driver(nativeContext);
    const visibleSnapshot = await nativeCall({ action: 'snapshot' });
    const visiblePopup = visibleSnapshot.match(/^(e\d+) button "Open popup"/m)?.[1];
    await nativeCall({ action: 'click', ref: visiblePopup });
    const chromePopupId = await until(async () => {
        const tabs = await nativeCall({ action: 'tabs' });
        return tabs.split('\n').find(line => line.includes('native=popup'))?.split(' ')[0];
    }, 'trusted-chrome native popup discovery');
    await nativeCall({ action: 'select', tab: chromePopupId });
    let stoppedWait;
    const beginNativeWait = async () => {
        stoppedWait = nativeContext.browser({ action: 'wait', ms: 30000 });
        await until(async () => {
            const last = await Promise.all([owner, routing].map(({ js }) => js('window.workflow.messages.at(-1)')));
            return last.includes('wait');
        }, 'pending native control wait');
    };
    if (engine === 'electron') {
        const popup = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && win.webContents.getURL().includes('native=popup'));
        const chrome = await until(() => popup.contentView.children.find(view => view.webContents?.getURL().startsWith('data:text/html')), 'trusted popup toolbar');
        assert(await chrome.webContents.executeJavaScript('document.body.textContent.includes("AI controlling")'), 'Popup badge is missing');
        assert(await popup.webContents.executeJavaScript('typeof window.cocDesktop === "undefined"'), 'Popup page obtained privileged IPC');
        assert(popup.contentView.children[0] !== chrome && popup.contentView.children[0].getBounds().y === 40, 'Popup page covers trusted chrome');
        await owner.js('window.workflow.setBrowserEnabled(false)');
        await routing.js('window.workflow.setBrowserEnabled(false)');
        await until(() => !chrome.getVisible(), 'live-disable hides popup chrome');
        await owner.js('window.workflow.setBrowserEnabled(true)');
        await routing.js('window.workflow.setBrowserEnabled(true)');
        await until(() => chrome.getVisible(), 'live-enable restores current popup chrome');
        await routing.js('window.workflow.exerciseInactiveCloneRelay()');
        assert(chrome.getVisible(), 'Inactive clone relay hid another source popup chrome');
        assert(popup.contentView.children[0].getBounds().y === 40, 'Inactive clone relay cleared another source activity');
        const stopBounds = await chrome.webContents.executeJavaScript('(() => { const r=document.querySelector("button").getBoundingClientRect(); return { x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2) }; })()');
        await beginNativeWait();
        chrome.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...stopBounds });
        chrome.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...stopBounds });
        await until(() => cancellations.filter(id => id === chatId('conversation-visible')).length === 2, 'native trusted Stop cancellation');
        await until(() => !chrome.getVisible() && popup.contentView.children[0].getBounds().y === 0, 'native terminal chrome cleanup');
    } else if (engine === 'wkwebview') {
        const popupView = wkWebView.popups.filter(popup => popup.url.includes('native=popup')).at(-1)?.viewId;
        assert(popupView, 'Helper reported no native popup');
        const bar = async () => (await wkWebViewState(popupView)).controlBar;
        const shown = await until(async () => { const state = await wkWebViewState(popupView); return state.controlBar && state; },
            'macOS native controlling bar and Stop button');
        await owner.js('window.workflow.setBrowserEnabled(false)');
        await routing.js('window.workflow.setBrowserEnabled(false)');
        await until(async () => !await bar(), 'macOS live-disable hides native chrome');
        await owner.js('window.workflow.setBrowserEnabled(true)');
        await routing.js('window.workflow.setBrowserEnabled(true)');
        await until(bar, 'macOS live-enable restores native chrome');
        await routing.js('window.workflow.exerciseInactiveCloneRelay()');
        assert(await bar(), 'Inactive clone relay hid another source popup chrome');
        await beginNativeWait();
        // A click on the Stop NSButton needs Accessibility permission, which CI lacks; the helper
        // test covers the button, so this delivers the exact event its action emits.
        const turnId = wkWebView.activity.get(popupView);
        assert(typeof turnId === 'string', 'Main did not send the popup its control turn');
        wkWebView.child.stdout.emit('data', JSON.stringify({ event: 'control-stop', viewId: popupView, turnId }) + '\n');
        await until(() => cancellations.filter(id => id === chatId('conversation-visible')).length === 2, 'macOS native Stop cancellation');
        await until(async () => { const state = await wkWebViewState(popupView); return !state.controlBar && state.pageHeight === shown.pageHeight + 40; },
            'macOS terminal clears native chrome');
    } else {
        const { inspectNativeChrome } = require('./browser-control-native-chrome.cjs');
        await until(async () => {
            const chrome = await inspectNativeChrome(nativeHelperPid);
            return chrome.badge && chrome.stop;
        }, 'Windows native controlling badge and Stop button');
        await owner.js('window.workflow.setBrowserEnabled(false)');
        await routing.js('window.workflow.setBrowserEnabled(false)');
        await until(async () => !(await inspectNativeChrome(nativeHelperPid)).stop, 'Windows live-disable hides native chrome');
        await owner.js('window.workflow.setBrowserEnabled(true)');
        await routing.js('window.workflow.setBrowserEnabled(true)');
        await until(async () => (await inspectNativeChrome(nativeHelperPid)).stop, 'Windows live-enable restores native chrome');
        await beginNativeWait();
        assert((await inspectNativeChrome(nativeHelperPid, true)).clicked, 'Windows native Stop did not receive a click');
        await until(() => cancellations.filter(id => id === chatId('conversation-visible')).length === 2, 'Windows native Stop cancellation');
        await until(async () => !(await inspectNativeChrome(nativeHelperPid)).stop, 'Windows terminal clears native chrome');
    }
    const cancelledWait = await stoppedWait;
    assert(cancelledWait.isError && cancelledWait.text.includes('The turn has ended'), `Native Stop did not abort the controlling turn command: ${JSON.stringify(cancelledWait)}`);

    await client(api.SettingService).updateSettings({
        scope: { kind: api.SettingScopeKind.SERVER }, values: { 'browserControl.enabled': { kind: { case: 'boolValue', value: false } } },
    });
    const disabled = await turn('workspace-a', 'conversation-a', '/browser disabled');
    assert(!disabled.prompt.includes(BROWSER_MODE), 'Live disable did not affect next turn');
    const disabledCall = await independent.browser({ action: 'tabs' });
    assert(disabledCall.isError && disabledCall.text.includes('disabled'), 'Relay ignored the setting');
    const disabledParsed = await owner.js(`window.workflow.parse('/browser literal', false)`);
    assert(!disabledParsed.metaCommands.includes('browser') && disabledParsed.prompt === '/browser literal', 'Disabled slash parser consumed browser');

    console.log('E2E::' + JSON.stringify({
        engine, read, report, screenshot, highDpiViewport, screenshotSaved: true,
        activation: parsed.metaCommands, sticky: true, panelRevealed: true,
        ownerScoped: true, workspaceScoped: true, conversationScoped: true, fileExcluded: true,
        exactSourceGuard: true, liveDisabled: true, nativePopups: true, popupReport,
        crossOwnerFollowUp: true, ownerBadgeStop: true, nativeChromeStop: true, nativeStopCancelledWait: true, largePayloadsBounded: true,
        actions: await owner.js('window.workflow.messages'),
    }));
    await finish(windows);
}).catch(error => {
    console.error(error);
    // Its folder goes with the test's.
    return cocServer?.kill().finally(() => app.exit(1)) ?? app.exit(1);
});
