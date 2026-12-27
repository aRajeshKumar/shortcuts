/**
 * Project notifications on EventService.Watch: what happens in a project's
 * chats is told as each project's switches say.
 * Runs with COC_CONFORMANCE_TARGET=rust-front.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatService, ChatState, ProjectService, createCocClient, createCocTransport } from '@plusplusoneplusplus/coc-api';
import { mutateRepoGroup } from '@plusplusoneplusplus/coc-native';
import { open, until, type Transport } from './front-streams';
import { rustFrontUnavailable, type RustFront } from './targets';
import { startWithoutNode } from './without-node';

const why = rustFrontUnavailable();

describe.skipIf(why)('project notifications in the Rust front', () => {
    let front: RustFront;
    let dir: string;

    beforeAll(async () => {
        dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coc-notifications-')));
        front = await startWithoutNode(dir, 'ws-notified');
        await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createRepo({ id: 'ws-notified', rootPath: path.join(dir, 'repo'), name: 'notified' });
    }, 180_000);
    afterAll(async () => {
        await front?.close();
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it.each<[Transport, object | undefined]>([['json', undefined], ['socket', { threads: true }], ['gzip', { needsInput: false }]])('are sent (%s, switches %j)', async (transport, notifications) => {
        const chats = createCocClient(ChatService, createCocTransport({ baseUrl: front.url }));
        const { project } = await createCocClient(ProjectService, createCocTransport({ baseUrl: front.url })).createProject({ name: `P "${transport}"`, repoIds: ['ws-notified'] });
        const stream = await open(front.url, transport, { subscriptions: [{ id: 'n', notifications: {} }] });
        await until('it to listen', () => stream.sent.length > 0);
        const heard = () => stream.sent.filter(message => message.includes('"notification"'))
            .map(message => (JSON.parse(message.slice(message.indexOf('{'))) as { notification: Record<'chatId' | 'kind' | 'title' | 'body', string> }).notification)
            .map(({ chatId, kind, title, body }) => [chatId, kind, title, body])
            // Of a first reply, some hear it only after the next message is sent.
            .filter(([, , , body]) => body !== 'echo: hi' && body !== 'echo: hello');

        const idle = async (id: string) => {
            for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
                const { chat } = await chats.getChat({ id });
                if (chat && ![ChatState.UNSPECIFIED, ChatState.WORKING].includes(chat.state)) {return;}
            }
            throw new Error(`${id} still runs`);
        };
        const say = async (id: string, text: string) => {
            await chats.sendMessage({ chatId: id, text, workspaceId: project!.id });
            // The change is told on its own way, a moment later.
            await new Promise(resolve => setTimeout(resolve, 200));
            await idle(id);
        };
        const main = (await chats.createChat({ projectId: project!.id, text: 'hello', title: 'Main' })).chat!.id;
        await mutateRepoGroup(front.dataDir, project!.id, file => ({ ...file, orchestratorProcessId: main, notifications }));
        await idle(main);
        const title = 'Zoë\'s <thread>';
        const thread = (await chats.createChat({ repoId: project!.id, text: 'hi', title })).chat!.id;
        const other = (await chats.createChat({ repoId: 'ws-notified', text: 'not told', title: 'Other' })).chat!.id;
        await Promise.all([idle(thread), idle(other)]);
        const from = heard().length;
        await say(thread, 'COCTOOL ask_user {"questions":[{"question":"Which branch?","type":"text"}]}');
        await say(thread, 'please fail');
        await say(thread, 'Done now');
        await say(main, 'Opened PR 12.');
        await until('the last one', () => heard().slice(from).some(([id, , , body]) => id === main && body.startsWith('echo: Opened PR 12.')));
        const told = heard().slice(from);
        expect({ heard: told.map(([id, ...rest]) => [id === main ? 'main' : id === thread ? 'thread' : 'other', ...rest.map(text => text.replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, 'ID'))]) }).toMatchSnapshot();
        stream.close();
    }, 60_000);
});
