import { useContext, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { UpNextHold } from '@plusplusoneplusplus/coc-api';
import { cn } from '../../ui/cn';
import type { UpNextChange, UpNextList, UpNextTask } from '../../api/upNext';
import { tr } from '../../../i18n';
import { NewThreadContext } from './NewThreadContext';

const HOLD_LINES: Record<UpNextHold, string> = {
    [UpNextHold.UNSPECIFIED]: '',
    [UpNextHold.STOPPED]: tr('chat.upNextStopped'),
    [UpNextHold.FAILED]: tr('chat.upNextFailed'),
    [UpNextHold.BLOCKED]: tr('chat.upNextBlocked'),
    [UpNextHold.UNFINISHED]: tr('chat.upNextUnfinished'),
};

const BUTTON = 'shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-ink-soft hover:bg-[#ececec] hover:text-ink disabled:opacity-40 dark:text-ink-dark-soft dark:hover:bg-hover-dark dark:hover:text-ink-dark [@media(pointer:coarse)]:min-h-8';

interface UpNextProps {
    list: UpNextList;
    /** A turn runs, so a task can join it. */
    running: boolean;
    change: (change: UpNextChange) => Promise<void>;
    onError: (error: unknown) => void;
    /** Takes the text of a task that left the list but could not become a thread. */
    onReturned: (text: string) => void;
}

/** The tasks that wait for the chat's current one, above the composer. */
export function UpNext({ list, running, change, onError, onReturned }: UpNextProps) {
    const startThread = useContext(NewThreadContext);
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
    const rows = useRef<HTMLUListElement>(null);
    const { tasks, hold } = list;
    if (tasks.length === 0) {return null;}

    const run = async (act: () => Promise<void>) => {
        setBusy(true);
        try {
            await act();
        } catch (error) {
            onError(error);
        } finally {
            setBusy(false);
        }
    };
    /** Put a task at `to`, a place in the list without it. */
    const move = (id: string, to: number) => {
        const rest = tasks.filter(task => task.id !== id);
        const place = Math.max(0, Math.min(to, rest.length));
        if (tasks[place]?.id !== id) {void run(() => change({ case: 'move', value: { id, before: rest[place]?.id ?? '' } }));}
    };
    const toNewThread = (task: UpNextTask) => run(async () => {
        // First off the list, so that it can't also start here.
        await change({ case: 'remove', value: task.id });
        try {
            await startThread!(task.text);
        } catch (error) {
            onReturned(task.text);
            throw error;
        }
    });
    const dragTo = (event: PointerEvent) => {
        if (!drag) {return;}
        const others = [...rows.current!.children].filter(row => row.getAttribute('data-task') !== drag.id);
        const above = others.filter(row => {
            const { top, height } = row.getBoundingClientRect();
            return top + height / 2 < event.clientY;
        });
        setDrag({ ...drag, to: above.length });
    };
    const handleKeys = (event: KeyboardEvent, id: string, index: number) => {
        const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!step) {return;}
        event.preventDefault();
        move(id, index + step);
    };
    const dragged = drag && tasks.find(task => task.id === drag.id);
    const shown = dragged ? tasks.filter(task => task !== dragged) : tasks;
    if (dragged) {shown.splice(drag.to, 0, dragged);}

    return (
        <section aria-label={tr('chat.upNext')} data-testid="up-next"
            className="mx-3 mb-1.5 shrink-0 rounded-lg border border-line bg-[#fafafa] text-[12.5px] text-ink dark:border-line-dark dark:bg-panel-dark dark:text-ink-dark">
            <div className="flex min-h-7 items-center gap-2 px-2.5 pt-1">
                <span className="font-semibold">{tr('chat.upNextCount', { count: tasks.length })}</span>
                {hold !== UpNextHold.UNSPECIFIED && <>
                    <span role="status" data-testid="up-next-hold" className="min-w-0 flex-1 truncate text-ink-soft dark:text-ink-dark-soft">{HOLD_LINES[hold]}</span>
                    <button type="button" disabled={busy} data-testid="up-next-resume" className={cn(BUTTON, 'font-semibold text-accent dark:text-accent')}
                        onClick={() => void run(() => change({ case: 'resume', value: true }))}>{tr('chat.upNextResume')}</button>
                </>}
            </div>
            <ul ref={rows} className="m-0 max-h-[180px] list-none overflow-y-auto p-1">
                {shown.map((task, index) => (
                    <li key={task.id} data-task={task.id} data-testid="up-next-task"
                        className={cn('flex min-h-7 flex-wrap items-center gap-x-1 rounded px-1', drag?.id === task.id && 'bg-hover dark:bg-hover-dark')}>
                        <div className="flex min-w-[200px] flex-1 items-center gap-1">
                            <button type="button" disabled={busy} data-testid="up-next-drag" aria-label={tr('chat.upNextMove')} title={tr('chat.upNextMove')}
                                className="shrink-0 cursor-grab touch-none select-none px-1 text-[#a0a0a0] active:cursor-grabbing"
                                onKeyDown={event => handleKeys(event, task.id, index)}
                                onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setDrag({ id: task.id, to: index }); }}
                                onPointerMove={dragTo}
                                onPointerUp={() => { if (drag) {move(drag.id, drag.to);} setDrag(null); }}
                                onPointerCancel={() => setDrag(null)}>⠿</button>
                            {editing === task.id
                                ? <TaskEditor task={task} onDone={text => {
                                    setEditing(null);
                                    if (text && text !== task.text) {void run(() => change({ case: 'edit', value: { id: task.id, text } }));}
                                }} />
                                : <button type="button" data-testid="up-next-text" title={task.text} onClick={() => setEditing(task.id)}
                                    className="min-w-0 flex-1 cursor-text truncate text-left">{task.text || task.files.join(', ')}</button>}
                            {task.files.length > 0 && <span className="shrink-0 text-[11.5px] text-ink-soft dark:text-ink-dark-soft" title={task.files.join(', ')}>📎 {task.files.length}</span>}
                        </div>
                        <div className="ml-auto flex shrink-0 items-center gap-1">
                            {running && <button type="button" disabled={busy} data-testid="up-next-steer" title={tr('chat.upNextSteerTip')} className={BUTTON}
                                onClick={() => void run(() => change({ case: 'steer', value: task.id }))}>{tr('chat.upNextSteer')}</button>}
                            {/* The files are on the server, out of reach of a new thread. */}
                            {startThread && task.files.length === 0 && <button type="button" disabled={busy} data-testid="up-next-thread" className={BUTTON}
                                onClick={() => void toNewThread(task)}>{tr('projects.newThread')}</button>}
                            <button type="button" disabled={busy} data-testid="up-next-remove" aria-label={tr('common.remove')} title={tr('common.remove')} className={BUTTON}
                                onClick={() => void run(() => change({ case: 'remove', value: task.id }))}>✕</button>
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** Enter or leaving the box keeps the text, Escape does not. */
function TaskEditor({ task, onDone }: { task: UpNextTask; onDone: (text: string | null) => void }) {
    const [text, setText] = useState(task.text);
    const done = useRef(false);
    const finish = (kept: string | null) => {
        if (done.current) {return;}
        done.current = true;
        onDone(kept);
    };
    return (
        <textarea autoFocus value={text} rows={Math.min(6, text.split('\n').length + 1)} aria-label={tr('chat.upNextEdit')} data-testid="up-next-edit"
            className="min-w-0 flex-1 resize-none rounded border border-line bg-white px-1.5 py-1 outline-none focus:border-accent dark:border-line-dark dark:bg-page-dark"
            onChange={event => setText(event.target.value)}
            onBlur={() => finish(text.trim())}
            onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    finish(null);
                } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    finish(text.trim());
                }
            }} />
    );
}
