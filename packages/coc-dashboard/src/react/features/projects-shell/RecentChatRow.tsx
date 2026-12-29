import { useContext, useState } from 'react';
import { tr } from '../../../i18n';
import { setChatArchived, setChatResolved, updateChat, chatTargetForWorkspace } from '../../api/chatUpdates';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { usePopOut } from '../../contexts/PopOutContext';
import { ToastContext } from '../../contexts/ToastContext';
import { openChatPopOut } from '../chat/hooks/useChatWindowActions';
import { cn } from '../../ui';
import { GLOBAL_WORKSPACE_ID, chatHash, type ShellChat } from './projectsModel';
import { RowMenuButton } from './RowMenu';
import { RenameField, threadMenuItems } from './ThreadList';
import { ThreadStateDot } from './ThreadStateDot';

/** A global chat with the same actions and inline rename as the thread list. */
export function RecentChatRow({ chat, className, onPin }: {
    chat: ShellChat; className: string; onPin?: (id: string) => void;
}) {
    const [renaming, setRenaming] = useState(false);
    const [titleOverride, setTitleOverride] = useState<{ source: string; title: string } | null>(null);
    const [hidden, setHidden] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { markPoppedOut } = usePopOut();
    const toast = useContext(ToastContext);
    const id = chat.summary.id;
    const title = titleOverride?.source === chat.title ? titleOverride.title : chat.title;
    const target = chatTargetForWorkspace(GLOBAL_WORKSPACE_ID);
    const rename = async (next: string) => {
        await updateChat(id, { title: next }, ['title'], target);
        setTitleOverride({ source: chat.title, title: next });
    };
    const remove = (action: 'resolve' | 'archive') => {
        setError(null);
        setHidden(true);
        const save = action === 'resolve' ? setChatResolved(id, true, target) : setChatArchived(id, true, target);
        save.catch(err => {
            setHidden(false);
            setError(getSpaCocClientErrorMessage(err, tr(action === 'resolve' ? 'projects.couldNotResolveTheThread' : 'projects.couldNotArchiveTheThread')));
        });
    };
    const actions = {
        onRename: rename,
        onMark: () => remove('resolve'),
        onArchive: () => remove('archive'),
        onPopOut: () => openChatPopOut({ taskId: id, workspaceId: GLOBAL_WORKSPACE_ID,
            sourceSelectionId: GLOBAL_WORKSPACE_ID, markPoppedOut, addToast: toast?.addToast }),
        ...(onPin ? { onPin: () => onPin(id) } : {}),
    };
    const menuItems = threadMenuItems({ id, title, subtitle: '', state: chat.state }, actions);
    if (hidden) return null;
    return (
        <div className="group relative" data-row-menu-context={`recent:${id}`}>
            {renaming ? <div className="flex px-2 py-1">
                <RenameField title={title} onSubmit={rename} onDone={() => setRenaming(false)} />
            </div> : <>
                <a href={chatHash(GLOBAL_WORKSPACE_ID, id)} data-testid="projects-recent-row"
                    className={cn(className, 'py-1 pr-8 [@media(hover:none)]:pr-12 [@media(pointer:coarse)]:pr-12')}>
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    {chat.state !== 'done' && <ThreadStateDot state={chat.state} />}
                </a>
                <RowMenuButton items={menuItems} name={title} contextMenuTargetId={`recent:${id}`} contextMenuOnLinks
                    buttonTestId="projects-recent-menu-btn" menuTestId="projects-recent-menu" itemTestIdPrefix="projects-recent-menu-"
                    onSelect={action => {
                        if (action === 'rename') setRenaming(true);
                        else if (action === 'pin') actions.onPin?.();
                        else if (action === 'resolve') actions.onMark();
                        else if (action === 'archive') actions.onArchive();
                        else if (action === 'popout') actions.onPopOut();
                    }} />
            </>}
            {error && <div role="alert" className="px-2 text-[11.5px] text-danger dark:text-danger-dark">{error}</div>}
        </div>
    );
}
