/** What the suites with a real WSL distribution share: programs, files and the stand-in model API there. */

import { execFile, spawn, type ChildProcess } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';

/** The distribution to use (CI's wsl-sandbox-test job names one); empty for none. */
export const DISTRO = process.env.COC_WSL_DISTRO ?? '';

/** What a program in the distribution prints; its folder is `/`. */
export async function inWsl(...command: string[]): Promise<string> {
    return (await promisify(execFile)('wsl.exe', ['-d', DISTRO, '--cd', '/', '--exec', ...command], { encoding: 'utf8' })).stdout;
}

/** What a shell script there prints; `args` are its `$1`, `$2`… */
export const inDistro = (script: string, ...args: string[]) => inWsl('/bin/sh', '-c', script, 'test', ...args);

/** A Linux path there as Windows programs open it. */
export const hostPath = (linuxPath: string) => `\\\\wsl.localhost\\${DISTRO}${linuxPath.replaceAll('/', '\\')}`;

/** Command lines there that match `pattern`. */
export const runningThere = async (pattern: string) => (await inDistro('ps -eo args | grep -E -- "$1" || true', pattern)).trim();

export interface ModelCall {
    name: string;
    input: unknown;
}

export interface MockModel {
    url: string;
    /** To kill when done. */
    server: ChildProcess;
    /** All it was sent. */
    requests(): Promise<string>;
}

let started = 0;

/** Start `wsl-mock-model.py` in the distribution, at an address its own network reaches. `dir` is a folder there. */
export async function startMockModel(dir: string, calls: ModelCall[] = []): Promise<MockModel> {
    const log = `${dir}/requests-${++started}`;
    await inDistro('cp "$(wslpath -u "$1")" "$2"; : > "$3"', path.join(__dirname, 'wsl-mock-model.py'), `${dir}/mock.py`, log);
    const server = spawn('wsl.exe', ['-d', DISTRO, '--cd', '/', '--exec', 'python3', `${dir}/mock.py`, log, JSON.stringify(calls)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    const port = await new Promise<string>((resolve, reject) => {
        server.stdout.setEncoding('utf8').on('data', (text: string) => { const found = /port=(\d+)/.exec(text); if (found) {resolve(found[1]);} });
        server.on('error', reject);
        server.on('close', code => reject(new Error(`the mock model ended with ${code}`)));
    });
    const address = (await inDistro('hostname -I')).trim().split(/\s+/)[0];
    return { url: `http://${address}:${port}`, server, requests: () => inDistro('cat "$1"', log) };
}
