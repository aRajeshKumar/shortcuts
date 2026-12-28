import { useEffect, useRef, type RefObject } from 'react';

/** Modal backdrops dim the whole window. Other explicit overlays block only the views they overlap. */
const MODAL_BLOCKERS = '[role="dialog"][aria-modal="true"]';
const OVERLAP_BLOCKERS = '[data-testid="unified-panel-tab-menu"], [data-native-view-overlay]';
/** Marks DOM overlays (e.g. toasts) allowed to stay under a native view. */
const NATIVE_VIEW_PASSTHROUGH_ATTR = 'data-native-view-passthrough';
/** Hit-test grid per axis, and inset from the edges so splitters touching the placeholder don't count. */
const PROBE_GRID = 5;
const PROBE_INSET = 12;

function probeOffsets(start: number, size: number): number[] {
    const inset = Math.min(PROBE_INSET, size / 4);
    const span = size - inset * 2;
    return Array.from({ length: PROBE_GRID }, (_, i) => start + inset + (span * i) / (PROBE_GRID - 1));
}

/** Protect explicit intersecting overlays and other DOM content found by hit testing. */
function isCoveredByDom(node: HTMLElement, rect: DOMRect): boolean {
    // Explicit markers also protect overlays too small to hit the probe grid.
    // A preview in another column must not blank an unrelated native page.
    for (const overlay of document.querySelectorAll<HTMLElement>(OVERLAP_BLOCKERS)) {
        const box = overlay.getBoundingClientRect();
        const style = getComputedStyle(overlay);
        if (style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
            && box.width > 0 && box.height > 0
            && box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top) {
            return true;
        }
    }
    if (typeof document.elementFromPoint !== 'function') return false;
    for (const y of probeOffsets(rect.top, rect.height)) {
        for (const x of probeOffsets(rect.left, rect.width)) {
            const top = document.elementFromPoint(x, y);
            if (top && !node.contains(top) && !top.closest(`[${NATIVE_VIEW_PASSTHROUGH_ATTR}]`)) return true;
        }
    }
    return false;
}

export interface NativeViewPlacement {
    setBounds(rect: { x: number; y: number; width: number; height: number }): void;
    hide(): void;
    /** The shown page as an image data URL; absent on desktops that cannot take one. */
    capturePicture?(): Promise<string>;
}

/** The longest an overlay waits under the page for its picture. */
const PICTURE_WAIT_MS = 250;

/**
 * Keep a native desktop view (WebView2, drawn above the SPA) over its placeholder while `shown`. Native views always
 * paint over DOM content, so while a modal dialog, an explicit overlay or hit-tested DOM content covers it (or the
 * caller says it is `covered`), a picture of the page takes its place in the placeholder and the view is hidden.
 */
export function useNativeViewPlacement(
    placeholder: RefObject<HTMLElement | null>,
    shown: boolean,
    placement: NativeViewPlacement | null,
    covered = false,
): void {
    const coveredRef = useRef(covered);
    const updateRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        if (coveredRef.current === covered) return;
        coveredRef.current = covered;
        updateRef.current?.();
    }, [covered]);
    useEffect(() => {
        if (!placement) return;
        if (!shown) {
            placement.hide();
            return;
        }
        const node = placeholder.current;
        if (!node) return;
        let frame = 0;
        let disposed = false;
        let placed = false;
        /** The current cover; replaced or cleared when the view returns, so a late picture is dropped. */
        let cover: { timer: number; painted?: PerformanceObserver } | null = null;
        const endCover = () => {
            if (cover) window.clearTimeout(cover.timer);
            cover?.painted?.disconnect();
            cover = null;
        };
        const startCover = ({ width, height }: DOMRect) => {
            node.replaceChildren();
            if (!placed || !placement.capturePicture) {
                cover = { timer: 0 };
                placement.hide();
                return;
            }
            const current: NonNullable<typeof cover> = cover = { timer: window.setTimeout(placement.hide, PICTURE_WAIT_MS) };
            void (async () => {
                try {
                    const picture = new Image();
                    picture.src = await placement.capturePicture!();
                    await picture.decode();
                    if (cover !== current) return;
                    picture.alt = '';
                    picture.draggable = false;
                    // The size it was taken at: the page does not reflow while it is covered.
                    Object.assign(picture.style, { display: 'block', maxWidth: 'none', width: `${width}px`, height: `${height}px` });
                    // Hide the view only once the browser reports the picture on screen, so the page never blinks.
                    // An animation frame is too early: it runs before the paint.
                    picture.setAttribute('elementtiming', 'covered-page');
                    await new Promise<void>(resolve => {
                        current.painted = new PerformanceObserver(list => {
                            if (list.getEntries().some(entry => (entry as PerformanceEntry & { element?: Element }).element === picture)) resolve();
                        });
                        current.painted.observe({ type: 'element' });
                        node.replaceChildren(picture);
                    });
                    current.painted?.disconnect();
                } catch (error) {
                    console.error('Could not take a picture of the covered page:', error);
                }
                if (cover !== current) return;
                window.clearTimeout(current.timer);
                placement.hide();
            })();
        };
        const update = () => {
            if (disposed) {
                return;
            }
            frame = 0;
            const rect = node.getBoundingClientRect();
            const { x, y, width, height } = rect;
            if (!(width > 0 && height > 0)) {
                endCover();
                placed = false;
                node.replaceChildren();
                placement.hide();
            } else if (coveredRef.current || document.querySelector(MODAL_BLOCKERS) || isCoveredByDom(node, rect)) {
                if (!cover) startCover(rect);
            } else {
                endCover();
                placed = true;
                // The picture stays below the returning view until the next cover, so the page never blinks.
                placement.setBounds({ x, y, width, height });
            }
        };
        updateRef.current = update;
        const schedule = () => {
            if (!disposed && !frame) frame = window.requestAnimationFrame(update);
        };
        update();
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
        resize?.observe(node);
        const mutations = new MutationObserver(schedule);
        mutations.observe(document.body, {
            subtree: true, childList: true, attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'role', 'aria-modal', 'data-native-view-overlay'],
        });
        window.addEventListener('resize', schedule);
        window.addEventListener('scroll', schedule, true);
        return () => {
            disposed = true;
            updateRef.current = null;
            endCover();
            node.replaceChildren();
            resize?.disconnect();
            mutations.disconnect();
            window.removeEventListener('resize', schedule);
            window.removeEventListener('scroll', schedule, true);
            if (frame) window.cancelAnimationFrame(frame);
            placement.hide();
        };
    }, [placeholder, placement, shown]);
}
