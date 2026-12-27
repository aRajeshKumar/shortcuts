/**
 * Real pictures of the dashboard: this checkout's dashboard on a CoC server of
 * its own, with sample data, a scripted agent and its own folders. It never
 * touches a running CoC or its chats.
 *
 *   npm run screenshots -- [options] [address ...]
 *
 * An address is what follows the `#` in the dashboard, such as `projects`;
 * `{project}`, `{repo}`, `{chat}` and `{thread}` stand for the sample ones.
 * Options:
 *   --script <file>  A module that drives the page itself. Its default export
 *                    is `async (tools) => { ... }`, with the tools below.
 *   --size <list>    desktop, tablet, phone or <width>x<height> (default desktop).
 *   --theme <list>   light, dark (default light).
 *   --out <folder>   Where the pictures go (default: a new temp folder).
 *   --no-build       Use the dashboard that is built already.
 *
 * A script's tools: `page` (Playwright), `open(address)`, `shot(name)`,
 * `sample` ({ project, repo, chat, thread, folder }), `api` (coc-api's module) with
 * `client(service)`, `agent.answer` (replace it to choose what the agent
 * says), `url`, `size` and `theme`.
 *
 * The server is `COC_SERVER_BIN`, else the one built in this checkout, else
 * the one that runs this thread (`COC_RUNNING_SERVER`), so that a change to
 * the dashboard needs no Rust build. A change to the server needs its own.
 *
 * Prints each picture's path. More than one are also joined in `all.png`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeFakeProgram } from '../test/helpers/fake-program.ts';

const PACKAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NATIVE = path.join(PACKAGES, 'coc-native');
const FAKE_COPILOT = path.join(NATIVE, 'rust/core/tests/fixtures/copilot/fake-cli.cjs');

export const SIZES = { desktop: [1280, 800], tablet: [820, 1100], phone: [390, 844] };
const THEMES = ['light', 'dark'];
/** How long the server may take to start. */
const START_LIMIT = 30_000;
/** How long a page may keep changing before its picture is taken. */
const SETTLE_LIMIT = 15_000;

export function readOptions(argv) {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            script: { type: 'string' },
            size: { type: 'string', default: 'desktop' },
            theme: { type: 'string', default: 'light' },
            out: { type: 'string' },
            'no-build': { type: 'boolean', default: false },
        },
    });
    if (!values.script && !positionals.length) {throw new Error('Name an address, such as "projects", or a --script');}
    if (values.script && positionals.length) {throw new Error('Give addresses or a --script, not both');}
    const sizes = values.size.split(',').map(name => {
        const [width, height] = SIZES[name] ?? (/^(\d+)x(\d+)$/.exec(name)?.slice(1).map(Number) ?? []);
        if (!width || !height) {throw new Error(`Unknown size "${name}": use ${Object.keys(SIZES).join(', ')} or <width>x<height>`);}
        return { name, width, height };
    });
    const themes = values.theme.split(',');
    const unknown = themes.find(theme => !THEMES.includes(theme));
    if (unknown !== undefined) {throw new Error(`Unknown theme "${unknown}": use ${THEMES.join(' or ')}`);}
    return { script: values.script, addresses: positionals.map(address => address.replace(/^#/, '')), sizes, themes, out: values.out, build: !values['no-build'] };
}

export function pictureName(address) {
    return address.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'home';
}

/** The server to run, and why that one. */
export function chooseServer(env = process.env, places = builtServers()) {
    const named = env.COC_SERVER_BIN?.trim();
    if (named) {return { file: named, why: 'COC_SERVER_BIN' };}
    const built = places.filter(file => fs.existsSync(file)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (built) {return { file: built, why: 'built in this checkout' };}
    const running = env.COC_RUNNING_SERVER?.trim();
    if (running) {return { file: running, why: 'the CoC that runs this thread' };}
    throw new Error('No coc-server to run: build one with "npm run build:coc-server -w packages/coc-native", or name one in COC_SERVER_BIN');
}

function builtServers() {
    const exe = process.platform === 'win32' ? '.exe' : '';
    const beside = fs.readdirSync(NATIVE).filter(name => name.startsWith('coc-server.') && (exe ? name.endsWith(exe) : true));
    return [...['debug', 'release'].map(profile => path.join(NATIVE, 'rust/target', profile, `coc-server${exe}`)), ...beside.map(name => path.join(NATIVE, name))];
}

/** Tells the fake Copilot CLI what `agent.answer` says in a turn. */
async function serveAgent(agent) {
    const server = http.createServer(async (req, res) => {
        const parts = [];
        for await (const part of req) {parts.push(part);}
        const tell = line => res.write(`${JSON.stringify(line)}\n`);
        try {
            const asked = JSON.parse(Buffer.concat(parts).toString('utf8'));
            const response = await agent.answer({ ...asked, chunk: chunk => tell({ chunk }), tool: tool => tell({ tool }) });
            tell({ result: { success: true, response } });
        } catch (error) {
            tell({ result: { success: false, error: error.message } });
        }
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** A CoC in `dir`: its data, its home, this checkout's dashboard and the fake agent. */
async function startServer(binary, dir, agentUrl) {
    const platform = `${process.platform}-${process.arch}`;
    writeFakeProgram(path.join(dir, 'node_modules/@github', `copilot-sdk-${platform}`, 'prebuilds', platform, 'copilot-runtime'), FAKE_COPILOT);
    for (const made of ['home', 'data', 'coc/dist/server', 'coc-dashboard']) {fs.mkdirSync(path.join(dir, made), { recursive: true });}
    fs.mkdirSync(path.join(dir, 'node_modules/@plusplusoneplusplus'));
    fs.symlinkSync(path.join(PACKAGES, 'coc-dashboard/dist'), path.join(dir, 'coc-dashboard/dist'), 'junction');
    fs.symlinkSync(path.join(PACKAGES, 'forge'), path.join(dir, 'node_modules/@plusplusoneplusplus/forge'), 'junction');
    const entry = path.join(dir, 'coc/dist/index.js');
    fs.writeFileSync(entry, '');
    fs.writeFileSync(path.join(dir, 'data/preferences.json'), JSON.stringify({ global: { hasSeenWelcome: true, onboardingProgress: { hasCompletedTour: true, dismissed: true } } }));
    // This computer's free space is no part of the picture.
    fs.writeFileSync(path.join(dir, 'data/config.yaml'), 'sandboxes:\n  diskWarningsEnabled: false\n');
    const home = path.join(dir, 'home');
    // Nothing of a CoC that runs this command, such as its data folder.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('COC_')));
    const child = spawn(binary, ['--port', '0', '--host', '127.0.0.1', '--node', process.execPath, '--entry', entry, '--', '-d', path.join(dir, 'data'), '--no-drain', '--no-color'], {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...env, HOME: home, USERPROFILE: home, COC_SECRET_STORE: 'file', COPILOT_GITHUB_TOKEN: 'sample', FAKE_COPILOT_ASKS: agentUrl },
    });
    let log = '';
    const exited = new Promise(resolve => {
        child.once('error', error => { log += error.message; resolve(); });
        child.once('exit', resolve);
    });
    const close = async () => { child.kill(); await exited; };
    const url = await new Promise(resolve => {
        const timer = setTimeout(resolve, START_LIMIT);
        child.stderr.on('data', part => {
            log += part;
            if (/\[coc-server\] ready\b/.test(log)) {resolve(/\[coc-server\] listening on (http:\/\/\S+)/.exec(log)?.[1]);}
        });
        void exited.then(() => resolve());
        child.once('exit', () => clearTimeout(timer));
    });
    if (!url) {
        await close();
        throw new Error(`${binary} did not start:\n${log}`);
    }
    return { url, close };
}

const SAMPLE_ANSWER = `The forecast now covers **seven days** and uses metric units.

| Day | High | Low |
|---|---|---|
| Mon | 21° | 12° |
| Tue | 19° | 11° |

\`\`\`ts
export const days = 7;
\`\`\`

All 24 tests pass.`;

const SAMPLE_THREAD_ANSWER = 'The forecast page now shows a **rain radar** for the next two hours, below the seven days.';

/** A project with one repo, which has a commit and a change, its project chat and a thread. */
async function addSample(api, client, dir) {
    const folder = path.join(dir, 'weather-app');
    const write = days => fs.writeFileSync(path.join(folder, 'forecast.ts'), `export const days = ${days};\n`);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder });
    fs.mkdirSync(folder);
    write(5);
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'Show a five day forecast');
    write(7);
    const projects = client(api.ProjectService);
    const { repo } = await projects.createRepo({ rootPath: folder, name: 'weather-app' });
    const { project } = await projects.createProject({ name: 'Weather app', repoIds: [repo.id] });
    const chats = client(api.ChatService);
    const chat = await finished(api, chats, { projectId: project.id, title: 'Weather app', text: 'Extend the forecast to seven days' });
    // The project's first chat is the project chat; the next one is a thread.
    const thread = await finished(api, chats, { projectId: project.id, title: 'Add a rain radar', text: 'Add a rain radar to the forecast page' });
    return { project, repo, chat, thread, folder };
}

/** A new chat once its agent has answered. */
async function finished(api, chats, request) {
    let { chat } = await chats.createChat(request);
    const end = Date.now() + SETTLE_LIMIT;
    while (chat.state === api.ChatState.WORKING) {
        if (Date.now() > end) {throw new Error(`The sample chat "${request.title}" did not finish`);}
        await new Promise(resolve => setTimeout(resolve, 100));
        ({ chat } = await chats.getChat({ id: chat.id }));
    }
    if (chat.state === api.ChatState.FAILED) {throw new Error(`The sample chat "${request.title}" failed`);}
    return chat;
}

/** The page's code highlighting comes from a CDN; this is the installed copy, so that no picture depends on the network. */
async function serveHighlighting(page) {
    const { buildSync } = await import('esbuild');
    const source = createRequire(import.meta.url).resolve('highlight.js/package.json');
    const script = buildSync({ entryPoints: [path.dirname(source)], bundle: true, format: 'iife', globalName: 'hljs', platform: 'browser', minify: true, write: false }).outputFiles[0].text;
    await page.route('**://cdnjs.cloudflare.com/**', route => {
        const name = path.posix.basename(new URL(route.request().url()).pathname);
        if (name.endsWith('.css')) {return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(path.join(path.dirname(source), 'styles', name)) });}
        return route.fulfill({ contentType: 'text/javascript', body: name === 'highlight.min.js' ? script : '' });
    });
}

/** Waits until the page looks the same twice in a row. */
async function settle(page) {
    const end = Date.now() + SETTLE_LIMIT;
    let last;
    while (Date.now() < end) {
        const now = await page.screenshot({ scale: 'css', animations: 'disabled' });
        if (last?.equals(now)) {return;}
        last = now;
        await page.waitForTimeout(400);
    }
}

/** All pictures in rows at one height, taken as a picture of a page that holds them. */
async function join(browser, files, out) {
    const HEIGHT = 800;
    const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 2640, height: HEIGHT } });
    const images = files.map(file => `<img src="data:image/png;base64,${fs.readFileSync(file).toString('base64')}">`).join('');
    await page.setContent(`<style>body{margin:0;display:inline-flex;flex-wrap:wrap;justify-content:center;gap:20px;padding:20px;max-width:2640px;box-sizing:border-box;background:#d2d2d6}img{height:${HEIGHT}px}</style>${images}`);
    await page.locator('body').screenshot({ path: out });
    await page.close();
}

/** The pictures of one size and theme, on a server of their own: none shows what another one changed. */
async function takePictures({ api, browser, server, script, addresses, size, theme, out }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-screenshots-server-'));
    const agent = { answer: ({ prompt }) => prompt.includes('Add a rain radar') ? SAMPLE_THREAD_ANSWER : SAMPLE_ANSWER };
    const files = [];
    const closing = [() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })];
    try {
        const turns = await serveAgent(agent);
        closing.unshift(turns.close);
        const { url, close } = await startServer(server, dir, turns.url);
        closing.unshift(close);
        const transport = api.createCocTransport({ baseUrl: url });
        const client = service => api.createCocClient(service, transport);
        const sample = await addSample(api, client, dir);
        const phone = size.name === 'phone';
        const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 2, colorScheme: theme, isMobile: phone, hasTouch: phone });
        closing.unshift(() => page.close());
        page.on('pageerror', error => console.error(`Page error: ${error.message}`));
        await serveHighlighting(page);
        const open = async address => {
            const named = address.replace(/\{(project|repo|chat|thread)\}/g, (_, name) => encodeURIComponent(sample[name].id));
            // A new address alone does not load the page again.
            await page.goto('about:blank');
            await page.goto(`${url}/#${named}`);
            await settle(page);
        };
        const shot = async name => {
            await settle(page);
            const file = path.join(out, `${pictureName(name)}-${size.name}-${theme}.png`);
            await page.screenshot({ path: file, animations: 'disabled' });
            files.push(file);
        };
        if (script) {await script({ page, open, shot, sample, api, client, agent, url, size, theme });}
        for (const address of addresses) {
            await open(address);
            await shot(address);
        }
        return files;
    } finally {
        for (const close of closing) {await close();}
    }
}

async function main() {
    const options = readOptions(process.argv.slice(2));
    if (options.build) {
        for (const name of ['coc-api', 'coc-dashboard']) {
            const built = spawnSync('npm', ['run', 'build', '-w', `packages/${name}`], { cwd: path.dirname(PACKAGES), encoding: 'utf8', shell: process.platform === 'win32' });
            if (built.status !== 0) {throw new Error(`Building ${name} failed:\n${built.stdout}${built.stderr}`);}
        }
    }
    const script = options.script && (await import(pathToFileURL(path.resolve(options.script)).href)).default;
    const out = path.resolve(options.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'coc-screenshots-')));
    fs.mkdirSync(out, { recursive: true });

    const server = chooseServer();
    console.error(`Server: ${server.file} (${server.why})`);

    const { chromium } = await import('@playwright/test');
    const api = await import(pathToFileURL(path.join(PACKAGES, 'coc-api/dist/index.js')).href);
    const browser = await chromium.launch({ executablePath: process.env.COC_SCREENSHOT_BROWSER || undefined });
    const files = [];
    try {
        for (const theme of options.themes) {
            for (const size of options.sizes) {
                files.push(...await takePictures({ api, browser, server: server.file, script, addresses: options.addresses, size, theme, out }));
            }
        }
        if (files.length > 1) {
            const all = path.join(out, 'all.png');
            await join(browser, files, all);
            files.push(all);
        }
    } finally {
        await browser.close();
    }
    if (!files.length) {throw new Error('The script took no picture: call shot(name)');}
    console.log(files.join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
