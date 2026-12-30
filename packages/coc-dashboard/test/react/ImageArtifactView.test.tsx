import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ImageArtifactView } from '../../src/react/features/canvas/ImageArtifactView';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const props = { content: 'AA==', mimeType: 'image/png', title: 'Diagram' };
const img = () => screen.getByTestId('image-artifact-img');
const viewport = () => screen.getByTestId('image-artifact-viewport');

describe('image artifact navigation', () => {
    it('zooms within limits and resets to fit', () => {
        render(<ImageArtifactView {...props} />);
        expect(viewport().style.touchAction).toBe('pan-y');
        const out = screen.getByRole('button', { name: 'Zoom out' });
        const into = screen.getByRole('button', { name: 'Zoom in' });
        expect(out).toBeDisabled();
        fireEvent.click(into);
        expect(img().style.transform).toContain('scale(1.5)');
        expect(viewport().style.touchAction).toBe('none');
        fireEvent.click(out);
        expect(out).toBeDisabled();
        expect(viewport().style.touchAction).toBe('pan-y');
        for (let i = 0; i < 10; i++) fireEvent.click(into);
        expect(into).toBeDisabled();
        expect(img().style.transform).toContain('scale(8)');
        fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
        expect(img().style.transform).toBe('translate(0px, 0px) scale(1)');
    });

    it('zooms around the wheel position, pans, and stops at the image edge', () => {
        render(<ImageArtifactView {...props} />);
        Object.defineProperties(img(), { offsetWidth: { value: 400 }, offsetHeight: { value: 400 } });
        Object.defineProperties(viewport(), { clientWidth: { value: 400 }, clientHeight: { value: 400 } });
        vi.spyOn(viewport(), 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 400 } as DOMRect);
        fireEvent.wheel(viewport(), { deltaY: -462.1, clientX: 250, clientY: 200 });
        expect(parseFloat(img().style.transform.slice(10))).toBeCloseTo(-50, 2);
        viewport().setPointerCapture = vi.fn();
        viewport().releasePointerCapture = vi.fn();
        // jsdom does not supply PointerEvent.
        vi.stubGlobal('PointerEvent', MouseEvent);
        fireEvent.pointerDown(viewport(), { button: 0, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(viewport(), { clientX: 1000, clientY: 100 });
        expect(parseFloat(img().style.transform.slice(10))).toBeCloseTo(200, 2);
        fireEvent.pointerUp(viewport());
        const transform = img().style.transform;
        fireEvent.pointerMove(viewport(), { clientX: 50, clientY: 50 });
        expect(img().style.transform).toBe(transform);
        vi.unstubAllGlobals();
    });

    it('resets when a new revision arrives and hides controls for unsupported images', () => {
        const { rerender } = render(<ImageArtifactView {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
        rerender(<ImageArtifactView {...props} content="BB==" />);
        expect(img().style.transform).toContain('scale(1)');
        rerender(<ImageArtifactView {...props} mimeType="image/svg+xml" />);
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByTestId('image-artifact-img')).toBeNull();
    });
});
