import { useRef, useState, type ReactNode } from 'react';
import { ContextMenu, type ContextMenuItem } from '../../../tasks/comments/ContextMenu';
import { nativeViewToolbarButton } from './NativeViewTab';

/** One choice of several, marked while it is the current one. */
export const choice = (label: string, chosen: boolean, onClick: () => void): ContextMenuItem => ({ label, icon: chosen ? '✓' : undefined, onClick });
export const separator: ContextMenuItem = { label: '', separator: true, onClick: () => {} };

/** A button whose menu opens under it. */
export function SimulatorMenu({ label, items, onOpen, className = nativeViewToolbarButton }: {
    label: ReactNode;
    items: ContextMenuItem[];
    onOpen?(): void;
    className?: string;
}) {
    const button = useRef<HTMLButtonElement>(null);
    const [position, setPosition] = useState<{ x: number; y: number }>();
    return (
        <>
            <button
                ref={button}
                type="button"
                className={className}
                aria-haspopup="menu"
                aria-expanded={position !== undefined}
                // Keeps the menu from closing on the press that means to close it, and opening again on the click.
                onMouseDown={event => { if (position) event.stopPropagation(); }}
                onClick={() => {
                    if (position) { setPosition(undefined); return; }
                    const rect = button.current!.getBoundingClientRect();
                    onOpen?.();
                    setPosition({ x: rect.left, y: rect.bottom + 2 });
                }}
            >{label}</button>
            {/* A menu that got its items places itself again. */}
            {position && <ContextMenu key={items.length} position={position} items={items} onClose={() => setPosition(undefined)} />}
        </>
    );
}
