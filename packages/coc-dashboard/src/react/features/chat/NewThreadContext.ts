import { createContext } from 'react';

/** Starts a thread of its own, with this first message, in the project the chat is shown in. Null outside a project. */
export const NewThreadContext = createContext<((text: string) => Promise<void>) | null>(null);
