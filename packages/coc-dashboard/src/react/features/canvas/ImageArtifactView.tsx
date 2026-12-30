/** ImageArtifactView: a raster image artifact (base64 content), view-only. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { tr } from '../../../i18n';

export interface ImageArtifactViewProps {
    /** Base64 image bytes. */
    content: string;
    mimeType: string | undefined;
    title: string;
}

/** A data URL for an image artifact, or null when its MIME type is not a raster image. */
export function imageArtifactSrc(content: string, mimeType: string | undefined): string | null {
    if (!mimeType || !/^image\/(png|jpeg|gif|webp)$/.test(mimeType)) return null;
    return `data:${mimeType};base64,${content}`;
}

const FIT = { scale: 1, x: 0, y: 0 };

export function ImageArtifactView({ content, mimeType, title }: ImageArtifactViewProps) {
    const src = imageArtifactSrc(content, mimeType);
    // Remount the viewport when the artifact or revision changes.
    return src ? <ImageViewport key={src} src={src} title={title} /> : (
        <div className="flex h-full items-center justify-center" data-testid="image-artifact-view">
            <span className="text-xs text-red-500">{tr('canvas.unsupportedImageType')}</span>
        </div>
    );
}

function ImageViewport({ src, title }: { src: string; title: string }) {
    const viewport = useRef<HTMLDivElement>(null);
    const image = useRef<HTMLImageElement>(null);
    const [view, setView] = useState(FIT);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<{ id: number; x: number; y: number } | null>(null);

    const bounded = useCallback((next: typeof FIT) => {
        const maxX = Math.max(0, ((image.current?.offsetWidth ?? 0) * next.scale - (viewport.current?.clientWidth ?? 0)) / 2);
        const maxY = Math.max(0, ((image.current?.offsetHeight ?? 0) * next.scale - (viewport.current?.clientHeight ?? 0)) / 2);
        return { ...next, x: Math.max(-maxX, Math.min(maxX, next.x)), y: Math.max(-maxY, Math.min(maxY, next.y)) };
    }, []);

    const zoom = useCallback((factor: number, anchorX = 0, anchorY = 0) => {
        setView(current => {
            const scale = Math.max(1, Math.min(8, current.scale * factor));
            const ratio = scale / current.scale;
            return bounded({ scale, x: anchorX - (anchorX - current.x) * ratio, y: anchorY - (anchorY - current.y) * ratio });
        });
    }, [bounded]);

    useEffect(() => {
        const element = viewport.current;
        if (!element) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
            zoom(Math.exp(-delta * 0.0015), event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
        };
        element.addEventListener('wheel', wheel, { passive: false });
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => setView(current => bounded(current))) : null;
        observer?.observe(element);
        return () => { element.removeEventListener('wheel', wheel); observer?.disconnect(); };
    }, [bounded, zoom]);

    const buttonClass = 'h-8 min-w-8 rounded px-2 text-ink hover:bg-hover disabled:opacity-40 dark:text-ink-dark dark:hover:bg-hover-dark';
    return (
        <div className="relative h-full min-h-[200px] overflow-hidden bg-white dark:bg-page-dark" data-testid="image-artifact-view">
            <div ref={viewport} className="flex h-full w-full select-none items-center justify-center overflow-hidden p-3"
                data-testid="image-artifact-viewport"
                data-own-swipe={view.scale > 1 ? '' : undefined}
                style={{ cursor: view.scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'default', touchAction: view.scale > 1 ? 'none' : 'pan-y' }}
                onPointerDown={event => {
                    if (event.button !== 0 || view.scale <= 1) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
                    setDragging(true);
                }}
                onPointerMove={event => {
                    const previous = drag.current;
                    if (!previous || previous.id !== event.pointerId) return;
                    const dx = event.clientX - previous.x;
                    const dy = event.clientY - previous.y;
                    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
                    setView(current => bounded({ ...current, x: current.x + dx, y: current.y + dy }));
                }}
                onPointerUp={event => {
                    if (drag.current?.id !== event.pointerId) return;
                    drag.current = null;
                    setDragging(false);
                    event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
                onPointerCancel={() => { drag.current = null; setDragging(false); }}>
                <img ref={image} src={src} alt={title} draggable={false}
                    className="max-h-full max-w-full object-contain"
                    style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
                    data-testid="image-artifact-img" />
            </div>
            <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded border border-line bg-white p-1 shadow dark:border-line-dark dark:bg-page-dark">
                <button type="button" className={buttonClass} aria-label={tr('canvas.zoomOut')} title={tr('canvas.zoomOut')} disabled={view.scale <= 1} onClick={() => zoom(1 / 1.5)}><span aria-hidden="true">−</span></button>
                <button type="button" className={buttonClass} aria-label={tr('canvas.resetZoom')} title={tr('canvas.resetZoom')} onClick={() => setView(FIT)}>{Math.round(view.scale * 100)}%</button>
                <button type="button" className={buttonClass} aria-label={tr('canvas.zoomIn')} title={tr('canvas.zoomIn')} disabled={view.scale >= 8} onClick={() => zoom(1.5)}><span aria-hidden="true">+</span></button>
            </div>
        </div>
    );
}
