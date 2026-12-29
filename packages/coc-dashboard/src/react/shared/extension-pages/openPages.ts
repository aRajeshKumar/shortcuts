/** What an extension page shows now. */
export interface ExtensionPageText {
    title: string;
    text: string;
    /** The page has more text than `text`. */
    truncated: boolean;
}

export interface OpenExtensionPage {
    workspaceId: string;
    canvasId: string;
    read(): Promise<ExtensionPageText>;
}

const pages = new Set<OpenExtensionPage>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of [...listeners]) listener(); };

/** Lets the chat's agent read this page until the returned function is called. */
export function addOpenExtensionPage(page: OpenExtensionPage): () => void {
    pages.add(page);
    changed();
    return () => { if (pages.delete(page)) changed(); };
}

export function openExtensionPages(): OpenExtensionPage[] {
    return [...pages];
}

export function subscribeOpenExtensionPages(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
