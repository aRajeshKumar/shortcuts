import { createHash } from 'crypto';
import { hostname } from 'os';
import { expect } from 'vitest';

/** This machine as CoC names it: a Mac's hostname() ends in `.local`, which CoC leaves out. */
const MACHINE = hostname().replace(/\.local$/i, '');

/** One answer as a snapshot keeps it: times, this machine and `folders` (its paths, longest first) named, a long body by its hash. */
export function loggedAnswer(name: string, status: number, body: string, folders: Record<string, string> = {}): string {
    return `${plain(name, folders)} | ${status} ${brief(plain(body, folders))}`;
}

/** What a stream sent as a snapshot keeps it, each message like an answer's body. */
export const loggedUpdates = (sent: readonly string[], folders: Record<string, string> = {}): string[] => sent.map(message => brief(plain(message, folders)));

function plain(text: string, folders: Record<string, string>): string {
    for (const [folder, as] of Object.entries(folders)) {
        for (const written of [folder, encodeURIComponent(folder)]) {text = text.replaceAll(written, as);}
    }
    return text.replaceAll(`"machine":"${hostname()}"`, '"machine":"MACHINE"').replaceAll(`"machine":"${MACHINE}"`, '"machine":"MACHINE"').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/"mtimeMs":[\d.]+/g, '"mtimeMs":0').replace(/"revision":"\d{10,}[\d.]*"/g, '"revision":"TIME"');
}

/** Without this machine's name, which CoC puts in the places of chats. */
export const onAnyMachine = <T>(value: T): T => JSON.parse(JSON.stringify(value, (key, part: unknown) => key === 'machine' && (part === MACHINE || part === hostname()) ? 'MACHINE' : part)) as T;

/** A value in lines, each small enough to read and named by its place in the value. */
export function lines(value: unknown, at = ''): string[] {
    const text = JSON.stringify(value) ?? 'undefined';
    if (text.length < 500 || typeof value !== 'object') {return [`${at} ${brief(text)}`];}
    return Object.entries(value!).flatMap(([key, part]) => lines(part, `${at}/${key}`));
}

const brief = (text: string) => text.length > 1500 ? `${text.length} characters, ${createHash('sha256').update(text).digest('hex')}` : text;

/**
 * Compares the log with the test's snapshot, except on Windows, whose paths
 * differ. There the snapshot counts as checked: an unused one fails the run.
 */
export function expectLogged(log: unknown): void {
    if (process.platform !== 'win32') {
        expect.soft(onAnyMachine(log)).toMatchSnapshot();
        return;
    }
    const { snapshotState, currentTestName } = expect.getState();
    snapshotState.markSnapshotsAsCheckedForTest(currentTestName!);
}
