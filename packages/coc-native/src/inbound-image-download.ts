/** A picture that came with a chat message, fetched when it is needed. */
export interface InboundImage {
    mimeType: string;
    download(options: { signal: AbortSignal; maxBytes: number }): Promise<Buffer>;
}
