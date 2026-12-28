/**
 * useAdminDialogRoute — binds the admin overlay dialog to the hash route.
 *
 * `open` is derived from the hash itself (never stored), so `#admin`, `#admin/settings/appearance`, `#admin/data` and
 * the embedded tool routes all open the dialog, and browser back/forward moves through admin sections without ever
 * closing it.
 *
 * It must not depend on `state.activeTab` alone: the classic `Router` is what syncs the hash into `activeTab`, and
 * the Projects look doesn't mount it. With only `activeTab`, the dialog would never open there, or (after switching
 * look with the dialog open) never close.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../contexts/AppContext';
import { parseAdminSubTab, tabFromHash } from '../layout/dashboardRoutes';
import { isAdminShellHash, resolveAdminCloseHash } from './adminDialogRoute';

/** History state key: how many admin entries sit between an entry and the page Admin was opened over. */
const ADMIN_DEPTH_KEY = 'cocAdminDepth';

function entryDepth(): number | null {
    const depth = (window.history.state as Record<string, unknown> | null)?.[ADMIN_DEPTH_KEY];
    return typeof depth === 'number' ? depth : null;
}

export interface AdminDialogRoute {
    open: boolean;
    close: () => void;
}

export function useAdminDialogRoute(): AdminDialogRoute {
    const { state, dispatch } = useApp();
    const [hash, setHash] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash));
    const open = isAdminShellHash(hash);

    // The hash to return to on close. Recorded from `location.hash` rather than from `state.activeTab` so the full
    // deep link (repo, sub-tab, selected chat) is restored, not just the tab.
    const previousHashRef = useRef<string>('');
    // Depth of the last routed entry: 0 off Admin, null when unknown (a cold deep link).
    const depthRef = useRef<number | null>(null);
    const closingRef = useRef(false);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const record = () => {
            const current = window.location.hash;
            setHash(current);
            closingRef.current = false;
            if (!isAdminShellHash(current)) {
                previousHashRef.current = current;
                depthRef.current = 0;
                return;
            }
            let depth = entryDepth();
            if (depth === null && depthRef.current !== null) {
                depth = depthRef.current + 1;
                window.history.replaceState({ ...window.history.state, [ADMIN_DEPTH_KEY]: depth }, '', window.location.href);
            }
            depthRef.current = depth;
        };
        record();
        window.addEventListener('hashchange', record);
        return () => window.removeEventListener('hashchange', record);
    }, []);

    // Keep `activeTab` on the routed admin-shell tab (`admin`, `skills`, ...). The classic Router already does this;
    // the Projects look has no Router. Read the live hash, not the `hash` state: the Router's own hashchange dispatch
    // can render before our state catches up, and a stale admin hash here would pull `activeTab` back to the tab the
    // user just left.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const current = window.location.hash;
        if (!isAdminShellHash(current)) return;
        const routed = tabFromHash(current);
        if (routed && state.activeTab !== routed) {
            dispatch({ type: 'SET_ACTIVE_TAB', tab: routed });
        }
    }, [hash, state.activeTab, dispatch]);

    // Keep the Admin sub-tab on the routed one, so Back/Forward and `#admin/<section>` links move the dialog between
    // sections. Same rules as the classic Router's `#admin/...` handling.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const current = window.location.hash;
        if (tabFromHash(current) !== 'admin') return;
        const subTab = parseAdminSubTab(current) ?? 'settings';
        if (state.activeAdminSubTab !== subTab) {
            dispatch({ type: 'SET_ADMIN_SUB_TAB', tab: subTab });
        }
    }, [hash, state.activeAdminSubTab, dispatch]);

    // Close never adds a history entry, so Back on the page underneath doesn't land on Admin again.
    const close = useCallback(() => {
        const depth = entryDepth();
        if (!depth) {
            window.location.replace(resolveAdminCloseHash(previousHashRef.current));
        } else if (!closingRef.current) {
            closingRef.current = true;
            window.history.go(-depth);
        }
    }, []);

    return { open, close };
}
