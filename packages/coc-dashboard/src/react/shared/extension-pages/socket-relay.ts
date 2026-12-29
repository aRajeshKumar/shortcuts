import type { ProcessWebSocketConnection } from '../../api/coc-client';
import { openExtensionPages, subscribeOpenExtensionPages } from './openPages';

const ERROR_LIMIT = 500;

/** Tells the server which extension pages this window shows, and reads them when it asks. */
export function createExtensionPageSocketRelay(connection: Pick<ProcessWebSocketConnection, 'send'>) {
    let connected = false;
    const advertise = () => {
        if (!connected) return;
        const canvases = openExtensionPages().map(({ workspaceId, canvasId }) => ({ workspaceId, canvasId }));
        connection.send({ type: 'extension-page-capability', canvases });
    };
    const answer = async (request: { id: string; workspaceId: string; canvasId: string }) => {
        let result: object;
        try {
            const page = openExtensionPages().find(open =>
                open.workspaceId === request.workspaceId && open.canvasId === request.canvasId);
            if (!page) throw new Error('The extension page was closed');
            result = { page: await page.read() };
        } catch (error) {
            result = { error: (error instanceof Error ? error.message : String(error)).slice(0, ERROR_LIMIT) };
        }
        if (connected) connection.send({ type: 'extension-page-result', reply: { id: request.id, ...result } });
    };
    const unsubscribe = subscribeOpenExtensionPages(advertise);
    return {
        onOpen() {
            connected = true;
            if (openExtensionPages().length > 0) advertise();
        },
        onClose() { connected = false; },
        onMessage(message: { type: string; [key: string]: unknown }): boolean {
            if (message.type !== 'extension-page-request') return false;
            void answer(message.request as Parameters<typeof answer>[0]);
            return true;
        },
        dispose() {
            connected = false;
            unsubscribe();
        },
    };
}
