import { useState, useCallback, useRef } from 'react';
import type { ChatAttachment, AttachmentPayload } from '../../../types/attachments';
import { MAX_FILE_SIZE, MAX_ATTACHMENTS, MAX_FILE_SIZE_LABEL, getAttachmentCategory } from '../../../types/attachments';
import { canCompressChatImageForLlm, compressChatImageForLlm } from '../utils/chatImageCompression';
import { buildScreenshotAttachment } from '../utils/screenshotAttachment';
import { randomId } from '../../../utils/randomId';
import { tr } from '../../../../i18n';

export interface UseFileAttachmentsResult {
    /** Current list of attachments */
    attachments: ChatAttachment[];
    /** Backward-compatible: image data URLs only (filtered from attachments) */
    images: string[];
    /** Paste event handler — attach to textarea's onPaste */
    addFromPaste: (e: React.ClipboardEvent) => void;
    /** Add files from a file input element */
    addFromFileInput: (files: FileList | File[]) => void;
    /** Add a screenshot pushed from the desktop shell (AC-04 chat-attach sink). */
    addScreenshotDataUrl: (dataUrl: string) => void;
    /** Remove an attachment by id */
    removeAttachment: (id: string) => void;
    /** Clear all attachments */
    clearAttachments: () => void;
    /** Bulk-replace attachments (e.g. restoring a persisted draft) without re-reading files */
    restoreAttachments: (attachments: ChatAttachment[]) => void;
    appendRestoredAttachments: (attachments: ChatAttachment[]) => void;
    /** Current validation error (file too large, too many, etc.) */
    error: string | null;
    /** Clear the current error */
    clearError: () => void;
    /** Convert attachments to wire format for API calls */
    toPayload: () => AttachmentPayload[];
}

/** Unified file attachment hook for chat input. */
export function useFileAttachments(maxAttachments: number = MAX_ATTACHMENTS): UseFileAttachmentsResult {
    const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
    const [error, setError] = useState<string | null>(null);
    const countRef = useRef(0);

    const clearError = useCallback(() => setError(null), []);

    const addAttachment = useCallback((attachment: ChatAttachment) => {
        setAttachments(current => {
            if (current.length >= maxAttachments) return current;
            if (current.some(a => a.name === attachment.name && a.size === attachment.size)) return current;
            const next = [...current, attachment];
            countRef.current = next.length;
            return next;
        });
    }, [maxAttachments]);

    const addFiles = useCallback((files: File[]) => {
        if (files.length === 0) return;

        const remaining = maxAttachments - countRef.current;
        if (remaining <= 0) {
            setError(tr('chat.maximumMaxAttachmentsAttachmentsAllowed', { maxAttachments }));
            return;
        }

        const toAdd = files.slice(0, remaining);
        if (files.length > remaining) {
            setError(tr('chat.onlyCountMoreAttachmentsAllowedN', { count: remaining, skipped: tr('chat.filesSkipped', { count: files.length - remaining }) }));
        }

        const oversized = toAdd.filter(f => f.size > MAX_FILE_SIZE);
        if (oversized.length > 0) {
            setError(tr('chat.valueExceedTheMaxFileSize', { count: oversized.length, value: oversized.map(f => f.name).join(', '), MAX_FILE_SIZE_LABEL }));
        }

        const valid = toAdd.filter(f => f.size <= MAX_FILE_SIZE);
        if (valid.length === 0) return;

        for (const file of valid) {
            const reader = new FileReader();
            reader.onload = (event) => {
                const dataUrl = event.target!.result as string;
                const mimeType = file.type || 'application/octet-stream';
                const category = getAttachmentCategory(mimeType, file.name);
                const baseAttachment: ChatAttachment = {
                    id: randomId(),
                    name: file.name,
                    mimeType,
                    size: file.size,
                    dataUrl,
                    category,
                };

                const compressionInput = {
                    name: baseAttachment.name,
                    mimeType: baseAttachment.mimeType,
                    size: baseAttachment.size,
                    dataUrl: baseAttachment.dataUrl,
                };

                if (category !== 'image' || !canCompressChatImageForLlm(compressionInput)) {
                    addAttachment(baseAttachment);
                    return;
                }

                void compressChatImageForLlm(compressionInput).then((compressed) => {
                    addAttachment({
                        ...baseAttachment,
                        name: compressed.name,
                        mimeType: compressed.mimeType,
                        size: compressed.size,
                        dataUrl: compressed.dataUrl,
                    });
                });
            };
            reader.readAsDataURL(file);
        }
    }, [addAttachment, maxAttachments]);

    const addFromPaste = useCallback((e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        const files: File[] = [];
        for (const item of Array.from(items ?? [])) {
            if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file) files.push(file);
            }
        }

        const pastedHtml = document.createElement('template');
        pastedHtml.innerHTML = e.clipboardData?.getData?.('text/html') ?? '';
        // A selected chat image lives in text/html, not necessarily in a clipboard file item.
        // Prefer embedded images when available: a native image flavor can represent the same selection.
        const embeddedFiles: File[] = [];
        const seen = new Set<string>();
        for (const image of pastedHtml.content.querySelectorAll('img[src]')) {
            const src = image.getAttribute('src') ?? '';
            if (!/^data:image\//i.test(src) || seen.has(src)) {
                continue;
            }
            seen.add(src);
            try {
                const match = /^data:(image\/[\w.+-]+)(;base64)?,([\s\S]*)$/i.exec(src);
                if (!match) {
                    throw new Error('Invalid image data URL');
                }
                const bytes = match[2]
                    ? Uint8Array.from(atob(match[3]), char => char.charCodeAt(0))
                    : new TextEncoder().encode(decodeURIComponent(match[3]));
                const extension = match[1].split('/')[1].split('+')[0];
                embeddedFiles.push(new File([bytes], `pasted-image-${randomId()}.${extension}`, { type: match[1] }));
            } catch {
                setError(tr('chat.screenshotIsNotAValidImage'));
            }
        }
        const pastedFiles = embeddedFiles.length > 0
            ? [...files.filter(file => !file.type.startsWith('image/')), ...embeddedFiles]
            : files;

        if (pastedFiles.length > 0) {
            const isFileLabel = (line: string): boolean => {
                let path = line.replace(/\\/g, '/');
                if (path.startsWith('file://')) {
                    try {
                        path = decodeURIComponent(new URL(path).pathname);
                    } catch {
                        return false;
                    }
                }
                return files.some(file => path === file.name || path.endsWith(`/${file.name}`));
            };
            const hasAccompanyingText = (text: string): boolean =>
                text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).some(line => !isFileLabel(line));
            // Let the editor insert accompanying text (or handle its large-paste preview).
            // File managers also put file names/paths on the clipboard; those are not captions.
            if (!hasAccompanyingText(e.clipboardData?.getData?.('text/plain') ?? '')
                && !hasAccompanyingText(pastedHtml.content.textContent ?? '')) {
                e.preventDefault();
            }
            addFiles(pastedFiles);
        }
    }, [addFiles]);

    const addFromFileInput = useCallback((files: FileList | File[]) => {
        addFiles(Array.from(files));
    }, [addFiles]);

    // Desktop screenshot sink: the flattened PNG is already a data URL, so it skips the FileReader path and goes
    // straight through the shared limit gate. `countRef` (not a functional updater) supplies the live count without
    // making this callback depend on `attachments`, keeping it stable so the desktop subscription never re-binds.
    const addScreenshotDataUrl = useCallback((dataUrl: string) => {
        const { attachment, error: buildError } = buildScreenshotAttachment(
            dataUrl,
            countRef.current,
            maxAttachments,
        );
        if (buildError) {
            setError(buildError);
            return;
        }
        if (attachment) {
            // `addAttachment` re-checks the cap + dedupe inside its own updater.
            addAttachment(attachment);
        }
    }, [addAttachment, maxAttachments]);

    const removeAttachment = useCallback((id: string) => {
        setAttachments(prev => {
            const next = prev.filter(a => a.id !== id);
            countRef.current = next.length;
            return next;
        });
        setError(null);
    }, []);

    const clearAttachments = useCallback(() => {
        setAttachments([]);
        countRef.current = 0;
        setError(null);
    }, []);

    const restoreAttachments = useCallback((restored: ChatAttachment[]) => {
        const capped = restored.slice(0, maxAttachments);
        setAttachments(capped);
        countRef.current = capped.length;
        setError(null);
    }, [maxAttachments]);

    const appendRestoredAttachments = useCallback((restored: ChatAttachment[]) => {
        setAttachments(current => {
            const next = [...current, ...restored.filter(item => !current.some(other => other.id === item.id))];
            countRef.current = next.length;
            return next;
        });
    }, []);

    // Backward-compatible: extract image data URLs
    const images = attachments
        .filter(a => a.category === 'image')
        .map(a => a.dataUrl);

    const toPayload = useCallback((): AttachmentPayload[] => {
        return attachments.map(a => ({
            name: a.name,
            mimeType: a.mimeType,
            size: a.size,
            dataUrl: a.dataUrl,
        }));
    }, [attachments]);

    return {
        attachments,
        images,
        addFromPaste,
        addFromFileInput,
        addScreenshotDataUrl,
        removeAttachment,
        clearAttachments,
        restoreAttachments,
        appendRestoredAttachments,
        error,
        clearError,
        toPayload,
    };
}
