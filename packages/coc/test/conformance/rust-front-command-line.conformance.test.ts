/**
 * The `coc` command line: help, mistakes, output on both streams, exit codes and
 * the files it leaves. Each scenario runs the built `coc` in folders of its own.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import { execFile, spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { NativeDatabase } from '@plusplusoneplusplus/coc-native';
import { SqliteProcessStore } from '@plusplusoneplusplus/forge';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { builtCocServer, rustFrontUnavailable } from './targets';

const selected = (process.env.COC_CONFORMANCE_TARGET ?? '').split(',').map(n => n.trim().toLowerCase()).includes('rust-front');
const why = !selected ? 'COC_CONFORMANCE_TARGET does not include rust-front' : rustFrontUnavailable();
const COC = path.resolve(__dirname, '../../dist/index.js');

interface Ended { stdout: string; stderr: string; code: number }

function run(file: string, args: string[], { input, ...options }: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<Ended> {
    return new Promise((resolve, reject) => {
        const child = execFile(file, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
            if (error && typeof error.code !== 'number') {reject(error); return;}
            resolve({ stdout, stderr, code: error ? Number(error.code) : 0 });
        });
        child.stdin!.on('error', () => { /* It ended without reading. */ }).end(input);
    });
}

/** What a command gets besides its words; the folder is one of its side's. */
interface Extra { input?: string; env?: NodeJS.ProcessEnv; cwd?: string }

/** A home and a workspace. */
class Side {
    readonly root: string;
    constructor() {
        this.root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-cli-')));
        for (const folder of ['home/.coc', 'work', 'source']) {fs.mkdirSync(path.join(this.root, folder), { recursive: true });}
    }
    write(file: string, text: string): void {
        const target = path.join(this.root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
    }
    env(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
        const home = path.join(this.root, 'home');
        const { COC_DATA_DIR: _dataDir, ...rest } = process.env;
        return { ...rest, HOME: home, USERPROFILE: home, COC_SECRET_STORE: 'file', COC_SERVER_BIN: builtCocServer(), ...extra };
    }
    /** What `coc <args>` did, without the folder and times in it. */
    async coc(args: string[], { input, env = {}, cwd = 'work' }: Extra = {}): Promise<Ended> {
        const ended = await run(process.execPath, [COC, ...args], { input, cwd: path.join(this.root, cwd), env: this.env(env) });
        return { ...ended, stdout: this.plain(ended.stdout), stderr: this.plain(ended.stderr) };
    }
    /** Every file with its content. */
    files(): Record<string, string> {
        const names = (fs.readdirSync(this.root, { recursive: true }) as string[]).sort();
        return Object.fromEntries(names
            .filter(name => !/\.lock$|\.db/.test(name) && fs.statSync(path.join(this.root, name)).isFile())
            .map(name => [name, this.plain(fs.readFileSync(path.join(this.root, name), 'utf8'))]));
    }
    private plain(text: string): string {
        const escaped = JSON.stringify(this.root).slice(1, -1);
        return text.split(escaped).join('<root>').split(this.root).join('<root>')
            .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/^\d+\.\d+\.\d+(-[\w.]+)?(\+\w+)?$/m, '<version>');
    }
    remove(): void { fs.rmSync(this.root, { recursive: true, force: true }); }
}

async function freePort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as AddressInfo;
    await new Promise(resolve => { server.close(resolve); });
    return port;
}

/** Every command, the program first. */
const COMMANDS = [
    '', 'serve', 'git-credential', 'queue', ...['submit', 'list', 'cancel', 'status'].map(name => `queue ${name}`),
    'admin', ...['wipe-data', 'compact-db', 'move-db'].map(name => `admin ${name}`),
    'skills', ...['list', 'install-bundled', 'install', 'delete', 'check-updates'].map(name => `skills ${name}`),
    'plugin', ...['browse', 'install', 'list', 'update', 'remove', 'enable', 'disable', 'marketplace'].map(name => `plugin ${name}`),
    ...['add', 'list', 'refresh', 'remove'].map(name => `plugin marketplace ${name}`),
];

describe.skipIf(why !== undefined)(`Rust front command line${why ? ` [skipped: ${why}]` : ''}`, () => {
    it.each([undefined, 50, 140])('has the help of every command, %s columns wide', async width => {
        const wide = width ? ['--stdout-columns', String(width)] : [];
        const helps = await Promise.all(COMMANDS.map(async words => {
            const help = await run(builtCocServer(), ['coc', '--coc-version', '0', ...wide, '--', ...words.split(' ').filter(Boolean), '--help']);
            expect(help, words).toMatchObject({ stderr: '', code: 0 });
            return help.stdout;
        }));
        expect(helps.join('\n')).toMatchSnapshot();
    });

    describe('coc serve through coc-server', () => {
        const CANNOT_START = /coc serve: coc-server can't start: /;
        let side: Side;
        beforeAll(() => { side = new Side(); });
        afterAll(() => { side.remove(); });
        const serve = (...words: string[]) => side.coc(['serve', ...words]);

        it('answers help and mistakes, and starts nothing', async () => {
            side.write('broken.yaml', 'serve: [');
            side.write('wrong.yaml', 'serve:\n  port: many\n');
            for (const words of [['--help'], ['--prot', '1'], ['--port'], ['extra', '-x'], ['--config', '../broken.yaml'], ['--config', '../wrong.yaml']]) {
                expect(await serve(...words)).toMatchSnapshot(words.join(' '));
            }
        }, 120_000);

        it('ends with 78 and says why when it cannot listen', async () => {
            const taken = http.createServer();
            await new Promise<void>(resolve => { taken.listen(0, '127.0.0.1', resolve); });
            try {
                for (const port of [String((taken.address() as AddressInfo).port), 'none', '70000']) {
                    const ended = await serve('--port', port);
                    expect(ended.code, port).toBe(78);
                    expect(ended.stderr, port).toMatch(CANNOT_START);
                }
            } finally {
                await new Promise(resolve => { taken.close(resolve); });
            }
        }, 120_000);

        it.skipIf(process.platform === 'win32')('listens where the config file says, hands on the other options and stops when asked', async () => {
            // A free port can be taken again before coc-server binds it: then try another.
            for (let attempt = 1; ; attempt++) {
                const port = await freePort();
                side.write('chosen/config.yaml', `serve:\n  host: 0.0.0.0\n  port: ${port}\n`);
                const child = spawn(process.execPath, [COC, 'serve', '--no-open', '--data-dir', '../chosen'], { cwd: path.join(side.root, 'work'), env: side.env({}) });
                let printed = '';
                child.stdout.on('data', chunk => { printed += String(chunk); });
                child.stderr.on('data', chunk => { printed += String(chunk); });
                const ended = new Promise<number | null>(resolve => { child.once('exit', resolve); });
                try {
                    await expect.poll(() => printed, { timeout: 90_000, interval: 100 }).toMatch(/coc serve: started through coc-server \(|cannot listen on .*Address already in use/);
                    if (!printed.includes('coc serve: started through coc-server (') && attempt < 3) {
                        await ended;
                        continue;
                    }
                    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
                    expect(fs.existsSync(path.join(side.root, 'chosen', 'processes.db'))).toBe(true);
                    child.kill('SIGTERM');
                    expect(await ended).toBe(0);
                    return;
                } finally {
                    child.kill('SIGTERM');
                }
            }
        }, 120_000);
    });

    describe('scenarios', () => {
        let side: Side;
        /** Every file as the last command left it. */
        let files: Record<string, string> = {};
        beforeAll(() => { side = new Side(); });
        afterAll(() => { side.remove(); });

        /** What `coc <line>` does; `<root>` is the side's folder. */
        const coc = (line: string, extra?: Extra) => side.coc(line.split(' ').filter(Boolean).map(word => word.replace('<root>', side.root)), extra);
        /** The same as recorded, with the files it changed: a small one's content, another's hash. */
        async function recorded(line: string, extra?: Extra): Promise<Ended> {
            files = side.files();
            const ended = await coc(line, extra);
            const now = side.files();
            const changed = Object.fromEntries([...new Set([...Object.keys(files), ...Object.keys(now)])].sort().filter(name => files[name] !== now[name])
                .map(name => [name, now[name] === undefined ? 'gone' : now[name].length < 4000 ? now[name] : createHash('sha256').update(now[name]).digest('hex')]));
            expect({ ...ended, changed }).toMatchSnapshot(line);
            return ended;
        }

        it('words mistakes', async () => {
            for (const line of [
                '', '--help', 'help', 'nothing', 'skill list', '--version', 'help queue submit', 'queue', 'queue submit --mod ask', 'queue cancel', 'admin wipe', 'git-credential',
                'skills', 'skills help', 'skills help list', 'skills help nothing', 'skills lst', 'skills zzzzzz', 'skills --gobal', 'skills list --gobal',
                'skills list --verison', 'skills list -x', 'skills list extra', 'skills list -w', 'skills install', 'skills install a b', 'skills list --version', 'skills -V',
                'skills list -- --all', 'plugin', 'plugins instal x', 'plugin marketplace', 'plugin marketplace ad', 'plugin enable', 'plugin remove --force x',
                'plugin list -h', 'plugins uninstall --help',
            ]) {await recorded(line);}
        });

        it('manages skills', async () => {
            const skill = (name: string, version?: string) => `---\nname: ${name}\ndescription: Does ${name} things — 你好\n${version ? `metadata:\n  version: ${version}\n` : ''}---\n\n# ${name}\n`;
            for (const name of ['alpha', 'a-much-longer-name', 'gamma']) {side.write(`source/skills/${name}/SKILL.md`, skill(name, '1.2.0'));}
            side.write('source/skills/alpha/scripts/run.sh', 'echo hi\n');
            side.write('source/none/readme.md', 'nothing');

            expect((await recorded('skills list')).stdout).toContain('No skills installed in');
            for (const line of ['skills list -g', 'skills list --all', 'skills check-updates', 'skills delete alpha', 'skills delete ../../x']) {await recorded(line);}
            expect((await recorded('skills install <root>/source/skills')).stdout).toContain('✔ Installed: a-much-longer-name');
            for (const line of [
                'skills install <root>/source/skills', 'skills install ../source/skills --replace --select=alpha,gamma', 'skills install <root>/source/skills --select nope',
                'skills install <root>/source/none', 'skills install <root>/missing', 'skills install what', 'skills install https://github.com/x', 'skills install https://clawhub.ai/x',
                'skills install <root>/source/skills -g --select alpha', 'skills install-bundled nope', 'skills list', 'skills list -w <root>/source',
            ]) {await recorded(line);}

            const bundled = (await coc('skills install-bundled -g')).stdout.match(/Installed: (\S+)/g)!.map(line => line.split(' ')[1]);
            expect(bundled.length).toBeGreaterThan(2);
            // What they hold changes with CoC, so it is not recorded.
            expect((await coc(`skills install-bundled ${bundled[0]} -g`)).stdout).toContain(bundled[0]);
            expect((await coc(`skills install-bundled ${bundled[0]} ${bundled[1]} --replace -g`)).stdout).toContain(bundled[1]);
            expect((await coc('skills check-updates')).code).toBe(0);
            for (const [name, version] of [[bundled[0], '0.0.0'], [bundled[1], undefined], [bundled[2], '999.0.0']] as const) {
                side.write(`home/.coc/skills/${name}/SKILL.md`, skill(name, version));
            }
            expect((await coc('skills check-updates')).code).toBe(1);
            expect((await coc('skills list -g')).stdout).toContain('available');
            expect((await coc('skills list --all')).stdout).toContain('repo');
            expect((await recorded('skills delete alpha')).stdout).toBe('✔ Deleted skill: alpha\n');
            expect((await coc(`skills delete ${bundled[0]} --global`)).stdout).toBe(`✔ Deleted skill: ${bundled[0]}\n`);
            expect((await coc('skills list --all')).code).toBe(0);
        });

        it('fails when a folder cannot be made', async () => {
            fs.rmSync(path.join(side.root, 'home/.coc/skills'), { recursive: true });
            side.write('home/.coc/skills', 'a file');
            expect((await recorded('skills install-bundled -g')).code).toBe(1);
        });

        it('manages plugins', async () => {
            const plugin = (version: string, more = '') => `{"name":"tools","version":"${version}","description":"Tools"${more}}`;
            side.write('source/market/.claude-plugin/marketplace.json', JSON.stringify({
                name: 'local-market', owner: { name: 'me' },
                plugins: [
                    { name: 'tools', source: './tools', description: 'Some tools', version: '1.0.0' },
                    { name: 'plain', source: './plain' },
                    { name: 'odd', source: { source: 'npm', package: 'odd' } },
                ],
            }));
            side.write('source/market/tools/.claude-plugin/plugin.json', plugin('1.0.0'));
            side.write('source/market/tools/.mcp.json', '{"mcpServers":{"one":{"command":"x"},"two":{"command":"y"}}}');
            side.write('source/market/tools/hooks/hooks.json', '{"hooks":{}}');
            side.write('source/market/tools/bin/tool', '#!/bin/sh\n');
            side.write('source/market/plain/skills/p/SKILL.md', '# p\n');
            side.write('source/direct/.claude-plugin/plugin.json', '{"name":"direct-one"}');
            side.write('source/direct/skills/d/SKILL.md', '# d\n');

            for (const line of [
                'plugin list', 'plugin marketplace list', 'plugin browse', 'plugin browse nope', 'plugin update', 'plugin marketplace refresh',
                'plugin marketplace add <root>/missing', 'plugin marketplace add not-a-spec',
            ]) {await recorded(line);}
            expect((await recorded('plugin marketplace add ../source/market')).stdout).toBe('Added marketplace local-market (3 plugins)\n');
            for (const line of ['plugin marketplace list', 'plugins browse', 'plugin browse local-market', 'plugin install nope@local-market', 'plugin install odd@local-market']) {await recorded(line);}
            expect((await recorded('plugin install tools@local-market')).stdout).toContain('Runs on this machine: hooks, MCP servers (one, two)');
            for (const line of [
                'plugin install plain@local-market', 'plugin install <root>/source/direct', 'plugin install tools@local-market', 'plugin browse', 'plugin list',
                'plugin disable tools@local-market', 'plugin enable tools@local-market --project p1', 'plugin disable plain@local-market --chat c1 --project p1',
                'plugin enable nope@nowhere', 'plugin list', 'plugin marketplace remove local-market', 'plugin marketplace remove nope',
            ]) {await recorded(line);}
            side.write('source/market/tools/.claude-plugin/plugin.json', plugin('2.0.0'));
            for (const line of ['plugin marketplace refresh', 'plugin marketplace refresh local-market', 'plugin update', 'plugin update --all', 'plugin update tools@local-market', 'plugin update nope@x', 'plugin list']) {await recorded(line);}
            for (const line of ['plugin remove plain@local-market --delete-data', 'plugin uninstall nope@x', 'plugin marketplace remove local-market --force', 'plugin list']) {await recorded(line);}
        });

        it('lists plugins from GitHub, and stops at an account that is not signed in', async () => {
            const components = { skills: [], agents: [], commands: [], mcpServers: [], hooks: false, lspServers: false, bin: false };
            const installed = (name: string, more: object) => ({
                id: `${name}@far`, name, marketplace: 'far', source: { kind: 'github', host: 'github.com', owner: 'o', repo: name, sha: 'a'.repeat(40) }, dir: `/x/${name}`,
                installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', manifest: { name, format: 'claude', components, providers: ['claude', 'copilot'] }, ...more,
            });
            side.write('home/.coc/plugins/state.json', JSON.stringify({
                version: 1,
                marketplaces: [
                    { name: 'far', source: { kind: 'github', host: 'github.com', owner: 'o', repo: 'r', ref: 'dev' }, sha: '0123456789abcdef', fetchedAt: '2026-01-01T00:00:00.000Z', catalog: [] },
                    { name: 'far2', source: { kind: 'github', host: 'github.com', owner: 'o', repo: 'r2' }, fetchedAt: '2026-01-01T00:00:00.000Z', catalog: [] },
                ],
                plugins: [
                    installed('one', { version: '1.0', update: { version: '2.0', needsConfirm: true } }),
                    installed('two', { update: { sha: 'b'.repeat(40) } }),
                    installed('three', { manifest: { name: 'three', format: 'codex', components, providers: [] } }),
                ],
                enablement: { global: { 'two@far': false }, projects: {}, chats: {} }, settings: { autoUpdate: false },
            }));
            expect((await recorded('plugin marketplace list')).stdout).toBe('far  o/r#dev  0 plugins  @0123456\nfar2  o/r2  0 plugins\n');
            expect((await recorded('plugin list')).stdout).toContain('one@far 1.0  enabled  claude, copilot  update available (2.0), adds hooks or servers');

            side.write('home/.coc/accounts.json', JSON.stringify({
                version: 1, accounts: [{ id: 'gh-me', provider: 'github', host: 'github.com', login: 'me', source: 'pat', addedAt: '2026-01-01T00:00:00Z' }],
                defaults: { 'github.com': 'me' }, rules: [], bindings: [],
            }));
            expect(await side.coc(['plugin', 'marketplace', 'add', 'acme/private'])).toEqual({
                stdout: '', code: 1,
                stderr: 'Error: This repo uses the github.com account "me" (its token is missing or has ended), which is not signed in on this server. Sign in under Settings > Accounts.\n',
            });
        });

        it('asks a server for its queue tasks', async () => {
            // Stands in for a CoC server: it keeps what it was asked and gives the answer it was told.
            const asked: { url?: string; body: unknown }[] = [];
            let answer: (url: string) => { status?: number; type?: string; body: unknown } = () => ({ body: {} });
            const server = http.createServer((req, res) => {
                let body = '';
                req.on('data', chunk => { body += chunk; }).on('end', () => {
                    asked.push({ url: req.url, body });
                    const { status = 200, type = 'application/json', body: said } = answer(req.url!);
                    res.writeHead(status, { 'content-type': type }).end(typeof said === 'string' ? said : JSON.stringify(said));
                });
            });
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const env = { COC_SERVER_URL: `${url}/` };
            /** What a command asks the server, as recorded, and how it ends. */
            async function queue(line: string, extra: Extra = {}): Promise<Ended & { asked: string[] }> {
                asked.length = 0;
                const ended = await recorded(`queue ${line}`, { env, ...extra });
                const calls = asked.map(call => `${call.url} ${call.body}`.split(side.root).join('<root>')).sort();
                expect(calls).toMatchSnapshot(`${line}: asked`);
                return { ...ended, asked: calls };
            }
            const task = (id: string, more: object = {}) => ({
                id, type: 'chat', status: 'queued', details: { zeta: 1, id, type: 'chat', status: 'queued', priority: 'normal', createdAt: 1790000000123, 10: 'ten', 2: 'two', payload: { half: 0.5, none: null }, ...more },
            });
            const rows = {
                queued: [{ task: task('a', { displayName: 'Näme 你好 🙂' }) }, { pauseMarker: { id: 'p' } }, { task: task('b-longer', { createdAt: 'soon', priority: 7 }) }],
                running: [task('c', { status: 'running', displayName: 'x' }), { id: 'bare' }],
                history: [task('d', { status: 'completed' }), task('e', { status: 'failed' })],
            };
            try {
                answer = path => path.endsWith('/GetQueue') ? { body: { queue: rows } }
                    : path.endsWith('/ListRepos') ? { body: { repos: [{ id: 'ws-work', name: 'w', rootPath: `${side.root}/work/` }, { id: 'ws-root', rootPath: side.root }, { id: 'none' }] } }
                        : path.endsWith('/StopChat') ? { body: {} }
                            : { body: { chat: { id: 'queue_t1', queue: task('t1', { displayName: 'Mine' }) } } };

                expect((await queue('list')).stdout).toContain('Display Name');
                for (const line of [
                    'list -o json', 'list --limit 1', 'list --limit 0', 'list --limit x', 'list --limit 0x2', 'list --limit=', 'list --status running', 'list --status completed --limit 1', 'list --status failed -o json',
                    'list --status nope', 'list --workspace-id w', 'list --repo-id r --status queued', 'list --repo-id r --workspace-id w', 'list -o xml',
                    'status t1', 'status queue_t1 -o json', 'status t1 -o table', 'cancel t1', 'cancel t1 --reason why', 'cancel',
                    'submit', 'submit hello --mode plan', 'submit hello --priority urgent', 'submit hello --provider other', 'submit hello --effort-tier max', 'submit hello --reasoning-effort none', 'submit hello -o xml',
                ]) {await queue(line);}
                expect((await queue('submit hello')).asked.join()).toContain('"workspaceId":"ws-work"');
                expect((await queue('submit hello', { cwd: 'home' })).asked.join()).toContain('"workspaceId":"ws-root"');
                expect((await queue('submit --workspace-id w', { input: ' two\nlines \n\n' })).asked.join()).toContain('"prompt":" two\\nlines"');
                await queue('submit hello --workspace-id w -o json --mode ask --provider freehand --priority high --effort-tier high --reasoning-effort xhigh --model m --display-name Name');
                for (const blank of ['', ' \n']) {expect((await queue('submit', { input: blank })).stderr).toContain('Prompt is required');}

                answer = path => path.endsWith('/ListRepos') ? { body: {} } : { body: { chat: { id: 'queue_t2' } } };
                for (const line of ['submit hello', 'submit hello --workspace-id w -o json', 'submit hello --workspace-id w', 'status t2', 'list', 'list -o json', 'list --status failed']) {await queue(line);}

                for (const [status, type, body] of [
                    [404, 'application/json', { code: 'not_found', message: 'no chat' }], [503, 'application/json', { code: 'unavailable', message: 'starting' }], [401, 'text/html', '<p>'], [502, 'text/html', '<p>'],
                    [500, 'application/json', { code: 'internal', message: 'broke' }], [500, 'application/json', {}], [200, 'text/html', '<p>'],
                ] as const) {
                    answer = () => ({ status, type, body });
                    for (const line of ['status t1', 'list', 'cancel t1']) {expect((await queue(line)).code).toBe(1);}
                }
            } finally {
                await new Promise(resolve => server.close(resolve));
            }
            expect((await queue('list')).stderr).toBe('fetch failed. Is the CoC server running?\n');
            await queue('list --server-url nonsense');
        });

        /** What a wipe or a compaction leaves of the database. */
        const rowsOf = (file: string) => {
            const db = new NativeDatabase(path.join(side.root, file));
            try {
                return ['processes', 'workspaces', 'queue_repo_state', 'conversation_turns', 'process_results', 'schedule_runs']
                    .map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()]);
            } finally {db.close();}
        };
        async function fill(file: string): Promise<void> {
            fs.mkdirSync(path.dirname(path.join(side.root, file)), { recursive: true });
            const store = new SqliteProcessStore({ dbPath: path.join(side.root, file) });
            const at = new Date('2026-05-04T03:02:01.000Z');
            const toolCalls = [{ id: 't1', name: 'bash', args: { command: 'ls '.repeat(300) }, status: 'completed', startTime: at, result: 'x'.repeat(3000) }];
            await store.addProcess({
                id: 'chat-1', type: 'chat', promptPreview: 'Hi', fullPrompt: 'Hi', status: 'completed', startTime: at, result: 'done', metadata: { type: 'chat', workspaceId: 'ws' },
                conversationTurns: [
                    { turnIndex: 0, role: 'user', content: 'Hi', timestamp: at, timeline: [] },
                    { turnIndex: 1, role: 'assistant', content: 'Hello', timestamp: at, toolCalls, timeline: [{ type: 'tool-complete', timestamp: at, toolCall: toolCalls[0] }] },
                ],
            } as never);
            await store.registerWorkspace({ id: 'ws', name: 'W', rootPath: '/work/w' });
            const db = store.getDatabase();
            db.prepare("INSERT INTO queue_repo_state (repo_id) VALUES ('ws')").run();
            // As stored before tool output was kept once.
            const call = JSON.stringify(toolCalls[0]);
            db.prepare('UPDATE conversation_turns SET tool_calls = ?, timeline = ? WHERE turn_index = 1').run(`[${call}]`, `[{"type":"tool-complete","toolCall":${call}}]`);
            store.close();
        }

        it('compacts the chat database', async () => {
            const data = 'home/.coc/processes.db';
            const timeless = (text: string) => text.replace(/in \d+\.\d s/g, 'in 0 s');
            /** The same but for how long it took. */
            async function compact(line: string, extra?: Extra): Promise<Ended> {
                const ended = await side.coc(['admin', 'compact-db', ...line.split(' ').filter(Boolean)], extra);
                const timed = { ...ended, stderr: timeless(ended.stderr) };
                expect(timed).toMatchSnapshot(`compact-db ${line}`);
                return timed;
            }
            expect((await compact('')).code).toBe(2);
            await fill(data);
            const open = new NativeDatabase(path.join(side.root, data));
            open.prepare('SELECT COUNT(*) FROM processes').all();
            expect((await compact('--vacuum')).stderr).toContain('open in another process');
            open.close();
            expect((await compact('--batch-size 1')).stderr).toContain('1/2 turns');
            expect(rowsOf(data)).toMatchSnapshot();
            for (const line of ['--no-color --batch-size x', '--batch-size', '--vacuum', '--vacuum --no-color']) {await compact(line);}
            expect(fs.readdirSync(path.join(side.root, 'home/.coc')).filter(name => name.includes('.db'))).toEqual(['processes.db', 'processes.db.pre-vacuum.bak']);
            expect(rowsOf(data)).toMatchSnapshot();

            side.write('home/.coc/config.yaml', 'serve:\n  dataDir: ~/other\nstore:\n  backend: file\n');
            expect((await compact('')).stderr).toContain('other/processes.db');
            side.write('home/.coc/config.yaml', 'serve: [');
            expect((await compact('--no-color')).code).toBe(1);
            fs.rmSync(path.join(side.root, 'home/.coc/config.yaml'));
        });

        it('wipes all data', async () => {
            await fill('data/processes.db');
            side.write('data/config.yaml', 'store:\n  backend: file\nagentProviderRouting:\n  auto:\n    fallbackProvider: opencode\n');
            for (const file of [
                'preferences.json', 'skills/a/SKILL.md', 'repos/ws/preferences.json', 'repos/ws/git-ops.json', 'repos/ws/queues.json', 'repos/ws/schedules/a.yaml', 'repos/ws/notes/kept.md',
                'sandbox-local-files/a/b', 'blobs/t.images.json', 'processes.db.before-rust',
            ]) {side.write(`data/${file}`, 'id: a');}
            const wipe = (more = '', extra?: Extra) => recorded(`admin wipe-data -d ../data ${more}`, extra);
            expect((await wipe('--dry-run')).stderr).toContain('Would delete');
            await wipe('--dry-run --no-color');
            await wipe('--dry-run', { env: { NO_COLOR: '' } });
            expect((await wipe('', { input: 'yes\n' })).stderr).toContain('Aborted');
            expect((await wipe('', { input: ' DELETE ALL DATA \n' })).stderr).toContain('All runtime data wiped successfully.');
            expect(Object.keys(side.files()).filter(name => name.startsWith('data/'))).toEqual(['data/config.yaml', 'data/repos/ws/notes/kept.md', 'data/skills/a/SKILL.md']);
            expect(rowsOf('data/processes.db')).toMatchSnapshot();
            expect((await wipe('--confirm')).stderr).toContain('already clean');
            // From the environment, on a folder that has no database yet.
            fs.mkdirSync(path.join(side.root, 'empty'));
            await recorded('admin wipe-data --confirm', { env: { COC_DATA_DIR: '../empty' } });
        });

        it('gives Git the sign-in of the repo it runs in', async () => {
            const account = (login: string) => ({ id: `github:github.com:${login}`, provider: 'github', host: 'github.com', login, source: 'pat', addedAt: '2026-01-01T00:00:00Z' });
            side.write('git/accounts.json', JSON.stringify({
                version: 1, accounts: [account('me'), account('work'), account('gone'), { id: 'ado', provider: 'ado', host: 'dev.azure.com', login: 'a@b.c', source: 'azure-cli', addedAt: '2026-01-01T00:00:00Z' }],
                defaults: { 'github.com': 'me', 'dev.azure.com': 'a@b.c' }, rules: [{ pattern: 'github.com/lost', login: 'gone' }], bindings: [{ scope: 'repo', key: 'ws-repo', host: 'github.com', login: 'work' }],
            }));
            side.write('git/accounts-secrets.json', JSON.stringify({ 'github:github.com:me': 'ghp_me', 'github:github.com:work': 'ghp_work' }));
            const repo = path.join(side.root, 'work/repo');
            fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
            await run('git', ['init', '-q', repo]);
            side.write('git/accounts-git-roots.json', JSON.stringify([{ root: `${repo}/`, repoId: 'ws-repo' }]));
            const ask = (request: string, operation = 'get', cwd = 'work') => side.coc(['git-credential', operation, '--data-dir', path.join(side.root, 'git')], { input: request, cwd });
            const github = (name: string) => `protocol=https\nhost=github.com\npath=${name}\n\n`;
            expect(await ask(github('a/b.git'))).toEqual({ stdout: 'username=me\npassword=ghp_me\n', stderr: '', code: 0 });
            for (const nothing of [ask(github('a/b.git'), 'store'), ask('protocol=http\nhost=github.com\n'), ask('protocol=https\nhost=example.test\n'), ask('')]) {
                expect(await nothing).toEqual({ stdout: '', stderr: '', code: 0 });
            }
            expect(await ask(github('lost/b.git'))).toEqual({
                stdout: '', code: 1,
                stderr: 'coc git-credential: This repo uses the github.com account "gone" (its token is missing or has ended), which is not signed in on this server. Sign in under Settings > Accounts.\n',
            });
            expect((await ask(github('a/b.git'), 'get', 'work/repo/src')).stdout).toBe('username=work\npassword=ghp_work\n');
            expect((await ask('protocol=https\nhost=dev.azure.com\npath=o/p\n')).stderr).toContain('its Azure CLI account is not known');
        });
    });
});
