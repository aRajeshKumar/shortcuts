/**
 * messaging-sdk's Slack and Telegram stand-ins, each in a process of its own
 * (`packages/coc-native/rust/mock-chat-apps`). No import from the test runner,
 * so the Playwright specs can use it too.
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createInterface } from 'readline';
import { nativeTriple } from '@plusplusoneplusplus/coc-native';
import { newestFile } from './coc-server-binary';

const NATIVE = path.resolve(__dirname, '../../../coc-native');
const EXE = process.platform === 'win32' ? '.exe' : '';

function findProgram(): string {
    const fromEnv = process.env.COC_MOCK_CHAT_APPS_BIN?.trim();
    const found = newestFile(fromEnv ? [fromEnv] : [
        path.join(NATIVE, `mock-chat-apps.${nativeTriple()}${EXE}`),
        path.join(NATIVE, 'rust/target/debug', `mock-chat-apps${EXE}`),
    ]);
    if (!found) {throw new Error('mock-chat-apps is not built. Run `npm run build:mock-chat-apps -w packages/coc-native`.');}
    return found;
}

interface Program<About> {
    about: About;
    call<T = void>(method: string, ...args: unknown[]): Promise<T>;
    close(): Promise<void>;
}

async function start<About>(app: 'slack' | 'telegram'): Promise<Program<About>> {
    const child = spawn(findProgram(), [app], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const waiting: { resolve(line: string): void; reject(error: Error): void }[] = [];
    let ended: Error | undefined;
    const end = (error: Error) => {
        ended ??= error;
        for (const { reject } of waiting.splice(0)) {reject(ended);}
    };
    const closed = new Promise<void>(resolve => child.once('close', () => {
        end(new Error(`mock-chat-apps ${app} has ended`));
        resolve();
    }));
    child.once('error', end);
    child.stdin.on('error', end);
    createInterface({ input: child.stdout }).on('line', line => waiting.shift()?.resolve(line));
    const nextLine = () => new Promise<string>((resolve, reject) => {
        if (ended) {reject(ended);}
        else {waiting.push({ resolve, reject });}
    });
    return {
        about: JSON.parse(await nextLine()) as About,
        async call<T>(method: string, ...args: unknown[]) {
            // The program answers in order, so the next free line is this call's.
            const answer = nextLine();
            if (!ended) {child.stdin.write(`${JSON.stringify([method, ...args])}\n`);}
            const { ok, error } = JSON.parse(await answer) as { ok?: T; error?: string };
            if (error !== undefined) {throw new Error(`mock-chat-apps ${app}: ${method}: ${error}`);}
            return ok as T;
        },
        async close() {
            child.stdin.end();
            await closed;
        },
    };
}

interface MockMessage {
    text: string;
    [detail: string]: unknown;
}

/** A Slack workspace, "Mock workspace", where the signed-in account is `U0ME`. */
export async function startMockSlackServer() {
    const { about, call, close } = await start<{ baseUrl: string; token: string; appToken: string }>('slack');
    return {
        ...about,
        addUser: (id: string, name: string) => call('addUser', id, name),
        addChannel: (id: string, name: string, members: string[]) => call('addChannel', id, name, members),
        addDirectMessage: (id: string, user: string) => call('addDirectMessage', id, user),
        /** Another person writes; answers the message's id. The text is in Slack's markup. */
        postAs: (user: string, channel: string, text: string, threadTs?: string) => call<string>('postAs', user, channel, text, threadTs),
        /** Oldest first, thread replies included. */
        messages: (channel: string) => call<MockMessage[]>('messages', channel),
        readUpTo: (channel: string) => call<string | null>('readUpTo', channel),
        /** Slack no longer accepts the tokens. */
        revoke: () => call('revoke'),
        /** Waits until this many live connections were made in total. */
        connected: (count: number) => call('connected', count),
        close,
    };
}

/** Telegram with one account, "Mock Me", signed in until `revoke`. */
export async function startMockTelegramServer() {
    const { about, call, close } = await start<{ address: string; apiId: number; apiHash: string; phone: string; code: string }>('telegram');
    return {
        ...about,
        signedIn: () => call<boolean>('signedIn'),
        setPassword: (password: string) => call('setPassword', password),
        addUser: (id: number, name: string) => call('addUser', id, name),
        addGroup: (id: string, name: string, members: number[]) => call('addGroup', id, name, members),
        /** Sets how a chat is listed. */
        arrange: (chat: string, pinned: boolean, archived: boolean, muted: boolean) => call('arrange', chat, pinned, archived, muted),
        postAs: (user: number, chat: string, text: string) => call<number>('postAs', user, chat, text),
        typeAs: (user: number, chat: string) => call('typeAs', user, chat),
        messages: (chat: string) => call<MockMessage[]>('messages', chat),
        readUpTo: (chat: string) => call<number>('readUpTo', chat),
        /** How often the account said that it is typing. */
        typingCount: (chat: string) => call<number>('typingCount', chat),
        /** Ends the account's sign-in. */
        revoke: () => call('revoke'),
        /** The next call of `method` fails with this error. */
        refuseNext: (method: string, code: number, message: string) => call('refuseNext', method, code, message),
        connected: (count: number) => call('connected', count),
        close,
    };
}

export type MockSlackServer = Awaited<ReturnType<typeof startMockSlackServer>>;
export type MockTelegramServer = Awaited<ReturnType<typeof startMockTelegramServer>>;
