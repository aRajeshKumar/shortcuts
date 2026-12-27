/**
 * A file sent with a chat message, as the client sends it.
 */

/** A file as the client sends it. */
export interface AttachmentPayload {
    name: string;
    mimeType: string;
    size: number;
    dataUrl: string;
}
