/**
 * RowMenu — the "⋯" button and its pop-up menu used on Projects look rows (projects in the sidebar, threads in the
 * Threads tab). The menu opens below the button (above it near the bottom of the window), arrow keys move between
 * items, Escape closes it, and while it is open each item's key runs it.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../ui';
import { useDismiss } from '../../hooks/ui/useDismiss';
import { useMenuKeyboard } from '../../hooks/ui/useMenuKeyboard';
import { tr } from '../../../i18n';

export interface RowMenuItem {
    id: string;
    label: string;
    title?: string;
    /** Overrides the id suffix used by `itemTestIdPrefix`. */
    testId?: string;
    /** A single letter, or 'Backspace' (Delete also runs it). Shown on the right. */
    key?: string;
    danger?: boolean;
    separatorBefore?: boolean;
    /** Shown before the label. */
    icon?: React.ReactNode;
    /** Opens these beside the item instead of running it. Keys only work on the menu's own items. */
    items?: RowMenuItem[];
}

const MENU_WIDTH = 200;

export interface RowMenuButtonProps {
    items: RowMenuItem[];
    onSelect: (id: string) => void;
    /** Names the button ("More actions for X") and the menu ("X actions"). */
    name: string;
    /** `header`: an always-visible button; `row`: shown when the row (a `group`) is hovered. */
    placement?: 'row' | 'header';
    buttonTestId: string;
    menuTestId: string;
    /** Each item's test id is `${itemTestIdPrefix}${item.testId ?? item.id}`. */
    itemTestIdPrefix: string;
    disabled?: boolean;
    /** Tailwind group variant that reveals a `row` button, e.g. `group-hover/thread:opacity-100`. */
    revealClassName?: string;
    /** A custom trigger (such as a count chip) instead of the ⋯ button: its content, classes and accessible label. */
    trigger?: { content: React.ReactNode; className: string; label: string };
    /** Opens from a context click inside the matching `data-row-menu-context` row. */
    contextMenuTargetId?: string;
    /** Use the row actions for links too, instead of the browser's link menu. */
    contextMenuOnLinks?: boolean;
}

export function RowMenuButton({ items, onSelect, name, placement = 'row', buttonTestId, menuTestId, itemTestIdPrefix, disabled = false, revealClassName = 'group-hover:opacity-100 group-hover:pointer-events-auto', trigger, contextMenuTargetId, contextMenuOnLinks = false }: RowMenuButtonProps) {
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const [contextOpen, setContextOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const contextSelection = useRef<{ row: Element; selected: boolean } | null>(null);
    const open = pos !== null;

    const close = () => { setPos(null); setContextOpen(false); };
    // Focus returns to the button first: a dialog the item opens hands focus back there when it closes.
    const run = (id: string) => { close(); buttonRef.current?.focus(); onSelect(id); };

    const toggle = (event: React.MouseEvent) => {
        event.stopPropagation();
        if (open) { close(); return; }
        const rect = buttonRef.current?.getBoundingClientRect();
        if (!rect) return;
        setContextOpen(false);
        setPos({ top: rect.bottom + 4, left: Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8)) });
    };

    // Keep the menu on screen: context menus move inside the viewport; button menus flip above their trigger.
    useLayoutEffect(() => {
        if (!open || !menuRef.current || !buttonRef.current) return;
        const height = menuRef.current.offsetHeight;
        if (contextOpen) {
            setPos(p => (p ? {
                top: Math.max(8, Math.min(p.top, window.innerHeight - height - 8)),
                left: Math.max(8, Math.min(p.left, window.innerWidth - MENU_WIDTH - 8)),
            } : p));
            return;
        }
        const rect = buttonRef.current.getBoundingClientRect();
        if (rect.bottom + 4 + height > window.innerHeight - 8) {
            setPos(p => (p ? { ...p, top: Math.max(8, rect.top - 4 - height) } : p));
        }
    }, [open, contextOpen]);

    useEffect(() => {
        if (!contextMenuTargetId || disabled) return;
        const onPointerDown = (event: PointerEvent) => {
            contextSelection.current = null;
            if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return;
            const target = event.target;
            if (!(target instanceof Element)) return;
            const row = target.closest('[data-row-menu-context]');
            if (row?.getAttribute('data-row-menu-context') !== contextMenuTargetId) return;
            const selection = window.getSelection();
            contextSelection.current = { row, selected: !!selection?.toString() && selection.containsNode(row, true) };
        };
        const onContextMenu = (event: MouseEvent) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (!contextMenuOnLinks && target.closest('a')) { contextSelection.current = null; return; }
            const row = target.closest('[data-row-menu-context]');
            if (row?.getAttribute('data-row-menu-context') !== contextMenuTargetId) return;
            const prior = contextSelection.current;
            contextSelection.current = null;
            if (prior?.row === row && prior.selected) return;
            event.preventDefault();
            event.stopPropagation();
            const selection = window.getSelection();
            if (selection?.toString() && selection.containsNode(row, true)) selection.removeAllRanges();
            setContextOpen(true);
            setPos({ top: event.clientY, left: event.clientX });
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('contextmenu', onContextMenu);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('contextmenu', onContextMenu);
        };
    }, [contextMenuTargetId, contextMenuOnLinks, disabled]);

    useDismiss(open, [menuRef, buttonRef], close, { returnFocusTo: buttonRef });

    useMenuKeyboard(open, menuRef, '[role="menuitem"]');

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const item = items.find(i => i.key && (i.key.length === 1 ? i.key === e.key.toLowerCase() : i.key === e.key || (i.key === 'Backspace' && e.key === 'Delete')));
            if (item) { e.preventDefault(); run(item.id); }
        };
        const onResize = () => close();
        document.addEventListener('keydown', onKey);
        window.addEventListener('resize', onResize);
        return () => {
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('resize', onResize);
        };
    }, [open]);

    return (
        <>
            <button ref={buttonRef} type="button" onClick={toggle} aria-label={trigger?.label ?? tr('projects.moreActionsForName', { name })} aria-haspopup="menu" aria-expanded={open} disabled={disabled}
                title={trigger ? trigger.label : tr('common.more')} data-testid={buttonTestId}
                className={trigger ? cn(trigger.className, open && 'bg-[#dcdcdc] dark:bg-[#3a3a3a]') : cn('pointer-events-auto flex items-center justify-center rounded text-ink-soft hover:bg-[#dcdcdc] dark:text-ink-dark-soft dark:hover:bg-[#3a3a3a]',
                    placement === 'header' ? 'h-7 w-7 flex-none' : cn('absolute right-1 top-1/2 h-6 w-6 -translate-y-1/2 focus-visible:pointer-events-auto focus-visible:opacity-100 [@media(hover:none)]:h-9 [@media(hover:none)]:w-9 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9', revealClassName),
                    open ? 'pointer-events-auto bg-[#dcdcdc] opacity-100 dark:bg-[#3a3a3a]' : placement === 'row' && '[@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0')}>
                {trigger ? trigger.content : <svg aria-hidden="true" width={placement === 'header' ? 16 : 14} height={placement === 'header' ? 16 : 14} viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" /></svg>}
            </button>
            {open && (
                <div ref={menuRef} role="menu" aria-label={tr('projects.nameActions', { name })} data-testid={menuTestId}
                    style={{ position: 'fixed', top: pos.top, left: pos.left, width: MENU_WIDTH }}
                    className="pointer-events-auto z-[1002] rounded-[10px] border border-line-strong bg-white p-1 shadow-xl dark:border-line-dark dark:bg-panel-dark">
                    {items.map(item => (
                        <div key={item.id}>
                            {item.separatorBefore && <div className="mx-1.5 my-1 h-px bg-line dark:bg-line-dark" />}
                            {item.items
                                ? <Submenu item={item} onSelect={run} itemTestIdPrefix={itemTestIdPrefix} />
                                : <MenuItem item={item} onClick={() => run(item.id)} testId={`${itemTestIdPrefix}${item.testId ?? item.id}`} />}
                        </div>
                    ))}
                </div>
            )}
        </>
    );
}

function MenuItem({ item, onClick, testId, expanded, buttonRef }: {
    item: RowMenuItem; onClick: () => void; testId: string;
    /** Set for an item that opens more items. */
    expanded?: boolean; buttonRef?: React.Ref<HTMLButtonElement>;
}) {
    return (
        <button ref={buttonRef} type="button" role="menuitem" onClick={event => { event.stopPropagation(); onClick(); }} data-testid={testId} title={item.title}
            aria-haspopup={expanded === undefined ? undefined : 'menu'} aria-expanded={expanded}
            className={cn('flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] outline-none hover:bg-hover focus:bg-hover dark:hover:bg-[#37373d] dark:focus:bg-[#37373d]',
                item.danger ? 'text-[#dc2626] dark:text-[#f08080]' : 'text-ink dark:text-ink-dark')}>
            <span className="flex min-w-0 items-center gap-2">{item.icon && <span aria-hidden="true" className="flex-none text-ink-soft dark:text-ink-dark-soft">{item.icon}</span>}<span className="truncate">{item.label}</span></span>
            {expanded !== undefined && <span aria-hidden="true" className="text-[#8a8a8a]">›</span>}
            {item.key && <span aria-hidden="true" className="text-[11.5px] text-[#8a8a8a]">{item.key === 'Backspace' ? '⌫' : item.key.toUpperCase()}</span>}
        </button>
    );
}

/** An item whose own items open beside it: on hover, a click or the right arrow key. */
function Submenu({ item, onSelect, itemTestIdPrefix }: { item: RowMenuItem; onSelect: (id: string) => void; itemTestIdPrefix: string }) {
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const show = () => {
        const rect = buttonRef.current?.getBoundingClientRect();
        if (!rect) return;
        const [right, left] = [rect.right + 2, rect.left - MENU_WIDTH - 2];
        // A window too narrow for either side gets it over the menu, below the item.
        if (right + MENU_WIDTH <= window.innerWidth - 8) setPos({ top: rect.top - 5, left: right });
        else if (left >= 8) setPos({ top: rect.top - 5, left });
        else setPos({ top: rect.bottom + 2, left: Math.max(8, window.innerWidth - MENU_WIDTH - 8) });
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowRight') show();
        else if (event.key === 'ArrowLeft') { setPos(null); buttonRef.current?.focus(); }
    };
    return (
        // A touch also sends mouse events; the click that follows opens it.
        <div onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }} onPointerLeave={event => { if (event.pointerType === 'mouse') setPos(null); }} onKeyDown={onKeyDown}>
            <MenuItem item={item} onClick={show} testId={`${itemTestIdPrefix}${item.testId ?? item.id}`} expanded={pos !== null} buttonRef={buttonRef} />
            {pos && (
                <div role="menu" aria-label={item.label} style={{ position: 'fixed', top: pos.top, left: pos.left, width: MENU_WIDTH }}
                    className="z-[1003] rounded-[10px] border border-line-strong bg-white p-1 shadow-xl dark:border-line-dark dark:bg-panel-dark">
                    {item.items!.map(inner => <MenuItem key={inner.id} item={inner} onClick={() => onSelect(inner.id)} testId={`${itemTestIdPrefix}${inner.testId ?? inner.id}`} />)}
                </div>
            )}
        </div>
    );
}
