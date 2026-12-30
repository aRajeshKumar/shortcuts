import { useLayoutEffect, useRef, useState } from 'react';
import { panelThreadFromHash, shellRouteSelectionId, withPanelThread, type ShellRoute } from './projectsModel';

export interface RestoredPanelThread {
    selectionId: string;
    threadId: string;
}

/** Keep project panel selections for this shell's lifetime, without adding a navigation history entry. */
export function useProjectPanelSelection(route: ShellRoute, selectionId: string | null): RestoredPanelThread | null {
    const selections = useRef(new Map<string, string | null>());
    const previous = useRef<string | null>(null);
    const [restored, setRestored] = useState<RestoredPanelThread | null>(null);
    useLayoutEffect(() => {
        const changed = previous.current !== selectionId;
        previous.current = selectionId;
        if (!selectionId || shellRouteSelectionId(window.location.hash) !== selectionId) return;
        const threadId = panelThreadFromHash(window.location.hash);
        const remembered = selections.current.get(selectionId);
        const explicitThread = new URLSearchParams(window.location.hash.split('?')[1]).has('thread');
        if (changed && route.kind === 'project' && !explicitThread && remembered) {
            setRestored({ selectionId, threadId: remembered });
            window.history.replaceState(window.history.state, '', withPanelThread(window.location.hash, remembered));
            window.dispatchEvent(new HashChangeEvent('hashchange'));
            return;
        }
        selections.current.set(selectionId, threadId);
        setRestored(current => changed || !threadId || current?.selectionId !== selectionId || current.threadId !== threadId ? null : current);
    }, [route, selectionId]);
    return restored?.selectionId === selectionId ? restored : null;
}
