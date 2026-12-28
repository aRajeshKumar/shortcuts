/** Resolving a thread whose tasks still wait asks what becomes of them. */
import { useEffect, useMemo, useState } from 'react';
import { getCocClientFor, getSpaCocClient, getSpaCocClientErrorMessage } from '../../api/cocClient';
import { changeUpNext, readUpNext, type UpNextTask } from '../../api/upNext';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { tr } from '../../../i18n';

export interface ResolveTasksAsk {
    chatId: string;
    /** The server the thread runs on; absent for this one. */
    baseUrl?: string;
    /** Starts a thread in the thread's project; absent for a chat without one. */
    startThread?: (text: string) => Promise<void>;
    resolve: () => void;
}

export function ResolveTasksDialog({ ask, onClose }: { ask: ResolveTasksAsk; onClose: () => void }) {
    const { chatId, baseUrl, startThread } = ask;
    const client = useMemo(() => (baseUrl ? getCocClientFor(baseUrl) : getSpaCocClient()), [baseUrl]);
    const [tasks, setTasks] = useState<UpNextTask[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        readUpNext(client, chatId).then(list => { if (live) {setTasks(list.tasks);} },
            err => { if (live) {setError(getSpaCocClientErrorMessage(err, tr('projects.couldNotResolveTheThread')));} });
        return () => { live = false; };
    }, [client, chatId]);
    const finish = async (move: boolean) => {
        setBusy(true);
        setError(null);
        try {
            for (const task of tasks!) {
                if (move) {await startThread!(task.text);}
                await changeUpNext(client, chatId, { case: 'remove', value: task.id });
                setTasks(left => left!.filter(other => other.id !== task.id));
            }
            onClose();
            ask.resolve();
        } catch (err) {
            setError(getSpaCocClientErrorMessage(err, tr('projects.couldNotResolveTheThread')));
            setBusy(false);
        }
    };
    const count = tasks?.length ?? 0;
    // A task's files are on the server, out of reach of a new thread.
    const files = !!tasks?.some(task => task.files.length > 0);
    return (
        <Dialog open onClose={onClose} title={tr('projects.tasksStillWait')} id="projects-resolve-tasks" footer={
            <>
                <Button variant="secondary" onClick={onClose}>{tr('common.cancel')}</Button>
                <Button variant="danger" disabled={busy || !tasks} data-testid="resolve-tasks-drop" onClick={() => void finish(false)}>{tr('projects.dropTasksAndResolve')}</Button>
                {startThread && !files && <Button disabled={busy || !tasks} data-testid="resolve-tasks-move" onClick={() => void finish(true)}>{tr('projects.moveTasksAndResolve', { count })}</Button>}
            </>
        }>
            <div className="space-y-2 text-[13px]">
                <ul className="m-0 ml-4 max-h-[240px] list-disc overflow-y-auto">
                    {tasks?.map(task => <li key={task.id} className="line-clamp-2">{task.text || task.files.join(', ')}</li>)}
                </ul>
                {startThread && files && <p className="m-0 text-ink-soft dark:text-ink-dark-soft">{tr('projects.tasksWithFilesCantMove')}</p>}
                {error && <div role="alert" className="text-[#dc2626]">{error}</div>}
            </div>
        </Dialog>
    );
}
