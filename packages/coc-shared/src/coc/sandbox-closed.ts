import { SANDBOX_CLOSED_MESSAGE } from './generated-runtime-types';
export { SANDBOX_CLOSED_MESSAGE } from './generated-runtime-types';


/** `Error: Copilot SDK error: Working directory <sandbox folder> does not exist or is not a directory.` */
const MISSING_SANDBOX_DIRECTORY = /^\s*(?:Error:\s*)?(?:[\w .-]*? error:\s*)?Working directory\s+(.+?)\s+does not exist or is not a directory\.?\s*$/i;
const SANDBOX_FOLDER = /[\\/]sandboxes[\\/]sb[0-9a-f]+(?:[\\/]|$)/i;
const CHAT_FAILURE_WRAPPER = /^(?:Error:\s*)?(?:Copilot SDK error|Copilot session error|Execution failed):\s*/i;

/** A chat failure without repeated provider wrappers, with plain wording for an old closed-sandbox failure. */
export function plainChatFailure<T extends string | undefined | null>(text: T): T | string {
    if (!text) {return text;}
    let plain: string = text;
    while (CHAT_FAILURE_WRAPPER.test(plain)) plain = plain.replace(CHAT_FAILURE_WRAPPER, '');
    const match = MISSING_SANDBOX_DIRECTORY.exec(plain);
    return match && SANDBOX_FOLDER.test(match[1]) ? SANDBOX_CLOSED_MESSAGE : plain;
}

/** True when a failed run's text says only that its sandbox was closed (the plain sentence or the old raw error). */
export function isSandboxClosedFailure(text: string | undefined | null): boolean {
    return !!text && plainChatFailure(text) === SANDBOX_CLOSED_MESSAGE;
}
