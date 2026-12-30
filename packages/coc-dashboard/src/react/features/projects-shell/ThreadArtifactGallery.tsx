import type { KeyboardEvent, ReactNode } from 'react';
import { usePhoneSwipe } from '../../hooks/ui/usePhoneSwipe';
import type { ThreadArtifact } from './ThreadList';
import { tr } from '../../../i18n';

export function ThreadArtifactGallery({ artifacts, currentId, onSelect, children }: {
    artifacts: ThreadArtifact[];
    currentId: string;
    onSelect: (artifact: ThreadArtifact) => void;
    children: (controls: ReactNode) => ReactNode;
}) {
    const index = artifacts.findIndex(artifact => artifact.id === currentId);
    const previous = index > 0 ? artifacts[index - 1] : undefined;
    const next = index >= 0 && index < artifacts.length - 1 ? artifacts[index + 1] : undefined;
    const swipe = usePhoneSwipe({
        onSwipeRight: previous ? () => onSelect(previous) : undefined,
        onSwipeLeft: next ? () => onSelect(next) : undefined,
    });

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented) return;
        if (event.target !== event.currentTarget && event.target instanceof Element
            && event.target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="textbox"], [role="menu"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), .monaco-editor')) return;
        const selected = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
        if (!selected) return;
        event.preventDefault();
        onSelect(selected);
    };

    const controls = index >= 0 && artifacts.length > 1 ? (
        <span className="flex flex-none items-center gap-1 text-ink-soft dark:text-ink-dark-soft" data-testid="projects-thread-artifact-navigation">
            <button type="button" disabled={!previous} onClick={() => previous && onSelect(previous)}
                aria-label={tr('projects.previousArtifact')} data-testid="projects-thread-artifact-prev"
                className="rounded-md px-1.5 text-[16px] leading-none hover:bg-[#ececec] disabled:opacity-40 dark:hover:bg-hover-dark max-md:inline-flex max-md:min-h-10 max-md:min-w-10 max-md:items-center max-md:justify-center">‹</button>
            <span aria-live="polite">{index + 1} / {artifacts.length}</span>
            <button type="button" disabled={!next} onClick={() => next && onSelect(next)}
                aria-label={tr('projects.nextArtifact')} data-testid="projects-thread-artifact-next"
                className="rounded-md px-1.5 text-[16px] leading-none hover:bg-[#ececec] disabled:opacity-40 dark:hover:bg-hover-dark max-md:inline-flex max-md:min-h-10 max-md:min-w-10 max-md:items-center max-md:justify-center">›</button>
        </span>
    ) : null;

    return (
        <div {...swipe} onKeyDown={onKeyDown} role="region" aria-label={tr('projects.artifacts')}
            tabIndex={index >= 0 && artifacts.length > 1 ? 0 : undefined}
            data-testid="projects-thread-artifact-gallery" className="flex min-h-0 flex-1 flex-col">
            {children(controls)}
        </div>
    );
}
