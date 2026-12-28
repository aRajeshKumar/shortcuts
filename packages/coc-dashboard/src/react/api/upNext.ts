/** The tasks that wait in a chat for its current one (`Chat.up_next`), read and changed on the server behind `client`. */

import type { MessageInitShape } from '@bufbuild/protobuf';
import { ConnectError } from '@connectrpc/connect';
import { UpNextHold, type Chat, type UpdateUpNextRequestSchema } from '@plusplusoneplusplus/coc-api';
import type { CocClient } from './coc-client';
import { chatRpc } from './chatRpc';

export interface UpNextTask {
    id: string;
    text: string;
    /** Names of its files; their contents stay on the server until the task starts. */
    files: string[];
}

export interface UpNextList {
    tasks: UpNextTask[];
    /** Why the next task waits although the chat does nothing. */
    hold: UpNextHold;
}

export const NO_TASKS: UpNextList = { tasks: [], hold: UpNextHold.UNSPECIFIED };

export type UpNextChange = MessageInitShape<typeof UpdateUpNextRequestSchema>['change'];

export function upNextOf(chat: Pick<Chat, 'upNext'> | undefined): UpNextList {
    if (!chat?.upNext) {return NO_TASKS;}
    const tasks = chat.upNext.tasks.map(task => ({ id: task.id, text: task.text, files: task.attachments.map(file => file.name) }));
    return { tasks, hold: chat.upNext.hold };
}

async function answer(call: Promise<{ chat?: Chat }>): Promise<UpNextList> {
    try {
        return upNextOf((await call).chat);
    } catch (error) {
        if (error instanceof ConnectError) {throw new Error(error.rawMessage || error.message);}
        throw error;
    }
}

export const readUpNext = (client: Pick<CocClient, 'options'>, chatId: string): Promise<UpNextList> =>
    answer(chatRpc(client).getChat({ id: chatId }));

/** Answers the list as it is after the change. */
export const changeUpNext = (client: Pick<CocClient, 'options'>, chatId: string, change: UpNextChange): Promise<UpNextList> =>
    answer(chatRpc(client).updateUpNext({ chatId, change }));
