/** The Explorer and Search: whether they fill the panel (the Explorer tab) or show as a column, how wide, and the toggles. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useResizablePanel } from '../../../hooks/ui/useResizablePanel';
import { setWorkspaceDockOpen } from '../WorkspaceDockToggle';
import { UNIFIED_TREE_MIN_WIDTH, isUnifiedTreeVisible, unifiedTreeFits, clampUnifiedTreeWidth, maxUnifiedTreeWidth, setExplorerShown, useUnifiedPanelTree } from './unifiedPanelTree';
import { cocPageKindOf } from './unifiedPanelAddresses';
import { migrateUnifiedPanelState } from './unifiedPanelStore';
import { panelExplorerInput } from './unifiedPanelWorkspaceResources';
import type { UnifiedTabKind } from './unifiedPanelTabsModel';
import type { UnifiedRightPanelProps } from './UnifiedRightPanel';
import type { PanelHostTabs } from './usePanelHostTabs';
import type { UnifiedPanelTabsApi } from './useUnifiedPanelTabs';

/** Tabs the Explorer column may sit beside. Any other tab leaves the Explorer to its own tab. */
const FILE_TAB_KINDS: ReadonlySet<UnifiedTabKind> = new Set<UnifiedTabKind>(['file', 'external', 'html-page']);

interface UsePanelNavigatorOptions extends
    Pick<UnifiedRightPanelProps, 'workspaceId' | 'routingRef' | 'hostTabs' | 'dock'>,
    Pick<UnifiedPanelTabsApi, 'tabs' | 'active' | 'activeId' | 'activate' | 'open'>,
    Pick<PanelHostTabs, 'hostActive' | 'setHostActiveId' | 'navigatorRequested' | 'setNavigatorRequested' | 'explorerActive'> {
    chatId: string | null;
    hostOwnsVisibility: boolean;
    /** The panel's width; a panel that fills the screen is as wide as the screen. */
    width: number;
    fillsScreen: boolean;
}

export function usePanelNavigator({
    workspaceId, routingRef, chatId, hostTabs, dock, tabs, active, activeId, activate, open, hostActive, setHostActiveId, navigatorRequested, setNavigatorRequested,
    explorerActive, hostOwnsVisibility, width, fillsScreen,
}: UsePanelNavigatorOptions) {
    const { isOpen, mode } = dock;
    // Panel-level, not per-tab: the navigator width stays put across tab
    // switches, mode switches, a collapse, and a reload.
    const tree = useUnifiedPanelTree(workspaceId);
    const besideFile = active !== null && FILE_TAB_KINDS.has(active.kind);
    const navigatorOpen = explorerActive || (tree.state.open && (mode === 'search' || besideFile));

    // Bring an older persisted layout up to the current codec, once per panel scope. It runs in an effect rather than
    // in the store's read because it writes: an `explorer` tab from the previous version restores as "open the tree
    // column" instead of as a tab. Reads already tolerate the old payload, so the first render is correct either way.
    useEffect(() => {
        migrateUnifiedPanelState(workspaceId);
    }, [workspaceId]);
    // Too narrow for Search beside the tab: it takes the whole panel when asked for. The Explorer has its tab.
    const navigatorFillsPanel = !unifiedTreeFits(width, fillsScreen);
    const navigatorCoversPanel = navigatorRequested && navigatorOpen && navigatorFillsPanel && mode === 'search';
    const navigatorFills = explorerActive || navigatorCoversPanel;
    const modeColumnVisible = isUnifiedTreeVisible({ ...tree.state, open: navigatorOpen }, width, fillsScreen) || navigatorFills;
    useEffect(() => {
        if (!navigatorFillsPanel) setNavigatorRequested(false);
    }, [navigatorFillsPanel]);
    // Nothing left to show (no resource tab, no Explorer/Search column): fall back to the first host tab.
    useEffect(() => {
        if (hostOwnsVisibility && hostActive === null && activeId === null && !modeColumnVisible) setHostActiveId(hostTabs?.[0]?.id ?? null);
    }, [hostOwnsVisibility, hostActive, activeId, modeColumnVisible, hostTabs]);
    // Arriving on the Explorer tab shows the tree; Search can take its place from there.
    useEffect(() => {
        if (explorerActive && isOpen && mode !== 'explorer') dock.selectMode('explorer');
    }, [explorerActive, isOpen]);
    const explorerShown = isOpen && hostActive === null && mode === 'explorer' && modeColumnVisible;
    useEffect(() => {
        setExplorerShown(workspaceId, explorerShown);
        return () => setExplorerShown(workspaceId, false);
    }, [workspaceId, explorerShown]);

    // Puts the tree beside files, without opening anything. `selectMode` closes the whole panel when its mode is
    // already selected.
    const showTreeBesideFiles = useCallback(() => {
        if (!isOpen || mode !== 'explorer') dock.selectMode('explorer');
        setWorkspaceDockOpen(workspaceId, true);
        tree.setOpen(true);
        setNavigatorRequested(false);
        setHostActiveId(null);
    }, [dock, isOpen, mode, tree, workspaceId]);
    // Opens (never toggles) the Explorer tab. Files opened from it keep the tree beside them.
    const showExplorer = useCallback(() => {
        showTreeBesideFiles();
        const existing = tabs.find(tab => cocPageKindOf(tab.browserUrl) === 'explorer');
        if (existing) activate(existing.id);
        else open(panelExplorerInput({ workspaceId, routingRef: routingRef ?? null, chatId }));
    }, [showTreeBesideFiles, tabs, activate, open, workspaceId, routingRef, chatId]);
    /** The tree beside the file on screen when there is one with room for it, else the Explorer tab. */
    const showTree = besideFile && hostActive === null && !navigatorFillsPanel ? showTreeBesideFiles : showExplorer;

    // The column's drag.
    const treeResize = useResizablePanel({
        initialWidth: tree.state.width,
        minWidth: UNIFIED_TREE_MIN_WIDTH,
        maxWidth: maxUnifiedTreeWidth(width),
        direction: 'right',
    });
    const treeDragged = useRef(false);
    useEffect(() => {
        if (treeResize.isDragging) {
            treeDragged.current = true;
            return;
        }
        if (!treeDragged.current) return;
        treeDragged.current = false;
        tree.setWidth(treeResize.width);
    }, [treeResize.isDragging, treeResize.width, tree]);

    // What the column actually renders at: the live drag width, clamped against the panel's current width so the
    // active view keeps its minimum.
    const treeWidth = clampUnifiedTreeWidth(treeResize.width, width);
    // A collapsed panel mounts no navigator yet: its tree reads and file watch
    // start when the panel first opens, then stay for the page's lifetime.
    const [mountedModes, setMountedModes] = useState<ReadonlySet<typeof mode>>(() => new Set(isOpen ? [mode] : []));
    useEffect(() => {
        if (!isOpen) return;
        setMountedModes(prev => (prev.has(mode) ? prev : new Set(prev).add(mode)));
    }, [isOpen, mode]);

    const toggleNavigator = useCallback((next: typeof mode) => {
        if (explorerActive) {
            const shown = next === mode ? 'explorer' : next;
            if (shown !== mode) dock.selectMode(shown);
            return;
        }
        if (modeColumnVisible && mode === next) {
            tree.setOpen(false);
            return;
        }
        if (next === 'explorer') {
            showTree();
            return;
        }
        if (mode !== next) dock.selectMode(next);
        tree.setOpen(true);
        setNavigatorRequested(navigatorFillsPanel);
    }, [dock, mode, modeColumnVisible, navigatorFillsPanel, tree, explorerActive, showTree]);

    return {
        tree, navigatorOpen, navigatorCoversPanel, navigatorFills, modeColumnVisible, explorerShown, mountedModes, treeResize, treeWidth,
        showExplorer, showTree, showTreeBesideFiles, toggleNavigator,
    };
}

export type PanelNavigator = ReturnType<typeof usePanelNavigator>;
