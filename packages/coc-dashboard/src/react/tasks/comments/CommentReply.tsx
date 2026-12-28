/** CommentReply — a single reply row inside a CommentCard, with optional edit and delete actions. */

import { useRef, useState } from 'react';
import type { AnyCommentReply } from '../../../comments/shared-comment-types';
import { formatRelativeTime } from '../../utils/format';
import { tr } from '../../../i18n';

const SAVE_ERROR = 'p-1.5 rounded bg-red-500/10 border border-red-500/20 text-[11px] text-red-600 dark:text-red-400';

/** A save that may be async; with `waitForSave` the card waits for it and keeps the text if it rejects. */
export type CommentSave = void | Promise<unknown>;

/**
 * Runs `save`. Without `wait` it starts it and is done at once. With `wait` it waits: on success
 * it calls `done`; on failure it keeps the draft and shows the reason through `setError`.
 */
export async function runCommentSave(
    wait: boolean | undefined, save: () => CommentSave, done: () => void,
    setSaving: (saving: boolean) => void, setError: (error: string | null) => void,
): Promise<void> {
    if (!wait) { save(); done(); return; }
    setSaving(true);
    setError(null);
    try {
        await save();
        done();
    } catch (e) {
        setError((e instanceof Error && e.message) || tr('common.error'));
    } finally {
        setSaving(false);
    }
}

/** The reason a reply or edit was not saved, under its input. */
export function CommentSaveError({ error }: { error: string | null }) {
    if (!error) return null;
    return <div className={SAVE_ERROR} role="alert" data-testid="comment-save-error">{error}</div>;
}

interface CommentReplyProps {
    reply: AnyCommentReply;
    onEdit?: (text: string) => CommentSave;
    onDelete?: () => void;
    /** See `CommentCard`: an edit stays open until it is saved, and keeps its text with the reason if that fails. */
    waitForSave?: boolean;
}

const REPLY_ACTION = 'text-[10px] text-ink-faint hover:text-ink dark:hover:text-ink-dark';

export function CommentReply({ reply, onEdit, onDelete, waitForSave }: CommentReplyProps) {
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState(reply.text);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Escape unmounts the input, which can fire blur; this stops that blur from saving.
    const cancelled = useRef(false);

    const close = () => { setEditing(false); setError(null); };

    const save = () => {
        if (cancelled.current || saving) return;
        const trimmed = text.trim();
        const edit = onEdit;
        if (!edit || !trimmed || trimmed === reply.text) { close(); return; }
        void runCommentSave(waitForSave, () => edit(trimmed), close, setSaving, setError);
    };

    return (
        <div
            className={`group/reply flex flex-col gap-0.5 px-2 py-1.5 text-xs border-l-2 ${
                reply.isAI
                    ? 'border-accent bg-accent/5 dark:border-accent-dark dark:bg-accent-dark/5'
                    : 'border-line dark:border-line-dark'
            }`}
            data-testid={`comment-reply-${reply.id}`}
            onClick={e => { if (onEdit || onDelete) e.stopPropagation(); }}
        >
            <div className="flex items-center gap-2 text-[10px] text-ink-faint">
                <span className="font-medium">{reply.isAI ? tr('tasks.ai2') : reply.author}</span>
                <span>{formatRelativeTime(reply.createdAt)}</span>
                {!editing && (onEdit || onDelete) && (
                    <span className="ml-auto flex gap-1 opacity-0 group-hover/reply:opacity-100 focus-within:opacity-100">
                        {onEdit && (
                            <button className={REPLY_ACTION} onClick={() => { cancelled.current = false; setText(reply.text); setEditing(true); }}
                                title={tr('tasks.editReply')} aria-label={tr('tasks.editReply')} data-testid={`edit-reply-${reply.id}`}>✏️</button>
                        )}
                        {onDelete && (
                            <button className={REPLY_ACTION} onClick={onDelete}
                                title={tr('tasks.deleteReply')} aria-label={tr('tasks.deleteReply')} data-testid={`delete-reply-${reply.id}`}>🗑️</button>
                        )}
                    </span>
                )}
            </div>
            {editing ? (
                <input
                    type="text"
                    value={text}
                    onChange={e => setText(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') save();
                        if (e.key === 'Escape') { cancelled.current = true; close(); }
                    }}
                    onBlur={save}
                    aria-label={tr('tasks.editReply')}
                    data-testid={`edit-reply-input-${reply.id}`}
                    className="w-full text-xs px-2 py-1 rounded border border-line dark:border-line-dark bg-white dark:bg-panel-dark text-ink dark:text-ink-dark"
                    readOnly={saving}
                    autoFocus
                />
            ) : (
                <div className="text-ink dark:text-ink-dark">{reply.text}</div>
            )}
            {editing && <CommentSaveError error={error} />}
        </div>
    );
}
