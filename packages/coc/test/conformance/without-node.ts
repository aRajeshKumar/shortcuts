/**
 * A coc-server that runs without a Node server, with everything of it on
 * and the fake Copilot and Claude CLIs of other tests as its agents.
 */
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { writeFakeProgram } from '../helpers/fake-program';
import { startRustFront, type RustFront } from './targets';

const FAKE_COPILOT = path.resolve(__dirname, '../../../coc-native/rust/core/tests/fixtures/copilot/fake-cli.cjs');
const FAKE_CODEX = path.resolve(__dirname, '../../../coc-native/rust/core/tests/fixtures/codex_client/fake-app-server.mjs');
const FAKE_CLAUDE = path.resolve(__dirname, '../fixtures/claude-remote/fake-claude.cjs');

/** Where `@openai/codex` keeps its native binary, per platform. */
const CODEX_TARGETS: Record<string, [string, string]> = {
    'linux-x64': ['codex-linux-x64', 'x86_64-unknown-linux-musl'],
    'linux-arm64': ['codex-linux-arm64', 'aarch64-unknown-linux-musl'],
    'darwin-x64': ['codex-darwin-x64', 'x86_64-apple-darwin'],
    'darwin-arm64': ['codex-darwin-arm64', 'aarch64-apple-darwin'],
    'win32-x64': ['codex-win32-x64', 'x86_64-pc-windows-msvc'],
    'win32-arm64': ['codex-win32-arm64', 'aarch64-pc-windows-msvc'],
};

/** Puts the fake Codex into `dir` for a server started there. It has `models`, and runs `before` first. */
export function installFakeCodex(dir: string, models: object[], before = ''): void {
    const [name, triple] = CODEX_TARGETS[`${process.platform}-${process.arch}`];
    const home = path.join(dir, 'node_modules/@openai', name);
    const script = path.join(dir, 'codex.mjs');
    // The fake is an app-server only: `codex debug models` lists the models.
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(script, `if (process.argv[2] === 'debug') {
    process.stdout.write(${JSON.stringify(JSON.stringify({ models }))});
} else {
    ${before}
    await import(${JSON.stringify(pathToFileURL(FAKE_CODEX).href)});
}
`);
    writeFakeProgram(path.join(home, 'vendor', triple, 'bin', 'codex'), script);
    fs.writeFileSync(path.join(home, 'package.json'), JSON.stringify({ name: `@openai/${name}` }));
}

/** Where a server whose entry is in `dir` finds its Copilot CLI. */
const copilotIn = (dir: string) => {
    const platform = `${process.platform}-${process.arch}`;
    return path.join(dir, 'node_modules/@github', `copilot-sdk-${platform}`, 'prebuilds', platform, 'copilot-runtime');
};

/**
 * Puts the fake Copilot CLI beside the entry of a server started in `dir`, with `cli.log` there, and the
 * folder of the skills CoC ships, which a turn reads; answers what its environment needs. With a
 * `ScriptedAgent`'s env its turns go to that agent.
 */
export function installFakeCopilot(dir: string): Record<string, string> {
    fs.mkdirSync(path.join(dir, 'node_modules/@plusplusoneplusplus/forge/resources'), { recursive: true });
    // Windows can't write one that an agent of a server just killed still runs.
    if (!fs.existsSync(copilotIn(dir)) && !fs.existsSync(`${copilotIn(dir)}.exe`)) {writeFakeProgram(copilotIn(dir), FAKE_COPILOT);}
    return { COPILOT_GITHUB_TOKEN: 'fake', FAKE_COPILOT_LOG: path.join(dir, 'cli.log'), FAKE_COPILOT_LAST_LINE: '1' };
}

/**
 * Start one with its files in `dir`: `data`, the folder `repo` for the repo `repo`, whose settings are
 * `preferences`, and `cli.log` and `claude.log` with what the CLIs got.
 * `config` is added to its settings, `env` to its environment.
 */
export function startWithoutNode(dir: string, repo: string, preferences: object = {}, config = '', env: Record<string, string> = {}): Promise<RustFront> {
    for (const folder of [`data/repos/${repo}`, 'repo', 'home', 'node_modules/@plusplusoneplusplus/forge/resources']) {fs.mkdirSync(path.join(dir, folder), { recursive: true });}
    const platform = `${process.platform}-${process.arch}`;
    const copilot = installFakeCopilot(dir);
    const claude = path.join(dir, 'node_modules/@anthropic-ai', `claude-agent-sdk-${platform}`, 'claude');
    if (!fs.existsSync(claude) && !fs.existsSync(`${claude}.exe`)) {writeFakeProgram(claude, FAKE_CLAUDE);}
    const entry = path.join(dir, 'entry.cjs');
    fs.writeFileSync(entry, 'throw new Error("this test runs without Node");\n');
    fs.writeFileSync(path.join(dir, 'data/config.yaml'), 'defaultProvider: copilot\nclaude:\n  enabled: true\ndangerousCommandGuard:\n  enabled: true\nskills:\n  autoUpdate: false\n  defaultSkills: []\n' + (config.includes('terminal:') ? '' : 'terminal:\n  enabled: false\n') + config);
    fs.writeFileSync(path.join(dir, `data/repos/${repo}/preferences.json`), JSON.stringify(preferences));
    return startRustFront('127.0.0.1', {
        HOME: path.join(dir, 'home'),
        USERPROFILE: path.join(dir, 'home'),
        ...copilot,
        ANTHROPIC_API_KEY: 'fake',
        FAKE_CLAUDE_LOG: path.join(dir, 'claude.log'),
        FAKE_CLAUDE_LAST_LINE: '1',
        ...env,
    }, false, path.join(dir, 'data'), [], entry);
}

/**
 * One for a suite about files: with its data in `dataDir` and this machine's own home folder, and without agents.
 * The folder goes with the server.
 */
export async function startFilesServer(dataDir: string): Promise<Pick<RustFront, 'url' | 'kill' | 'close'>> {
    fs.writeFileSync(path.join(dataDir, 'config.yaml'), 'terminal:\n  enabled: false\nskills:\n  autoUpdate: false\n  defaultSkills: []\n');
    const entry = path.join(dataDir, 'entry.cjs');
    fs.writeFileSync(entry, 'throw new Error("this test runs without Node");\n');
    return startRustFront('127.0.0.1', {}, false, dataDir, [], entry);
}
