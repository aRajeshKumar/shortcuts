// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadArtifactGallery } from '../../../../src/react/features/projects-shell/ThreadArtifactGallery';
import type { ThreadArtifact } from '../../../../src/react/features/projects-shell/ThreadList';

let mobile = false;
vi.mock('../../../../src/react/hooks/ui/useBreakpoint', () => ({
    useBreakpoint: () => ({ isMobile: mobile }),
}));

const artifacts: ThreadArtifact[] = [
    { id: 'one', title: 'First image', kind: 'image' },
    { id: 'two', title: 'Second document', kind: 'markdown' },
    { id: 'three', title: 'Third drawing', kind: 'excalidraw' },
];

function Gallery() {
    const [current, setCurrent] = React.useState('two');
    return <ThreadArtifactGallery artifacts={artifacts} currentId={current} onSelect={artifact => setCurrent(artifact.id)}>
        {controls => <>
            <header>{controls}</header>
            <div data-testid="viewing">{current}</div>
            <div data-testid="image-area" style={{ touchAction: 'pan-y' }} />
            <div data-testid="zoomed-image-area" data-own-swipe style={{ touchAction: 'none' }} />
        </>}
    </ThreadArtifactGallery>;
}

afterEach(() => {
    cleanup();
    mobile = false;
    vi.restoreAllMocks();
});

describe('thread artifact gallery navigation', () => {
    it('shows previous and next controls and switches the selected artifact', () => {
        render(<Gallery />);
        expect(screen.getByTestId('projects-thread-artifact-navigation')).toHaveTextContent('2 / 3');
        fireEvent.click(screen.getByRole('button', { name: 'Next artifact' }));
        expect(screen.getByTestId('viewing')).toHaveTextContent('three');
        fireEvent.click(screen.getByRole('button', { name: 'Previous artifact' }));
        expect(screen.getByTestId('viewing')).toHaveTextContent('two');
    });

    it('moves between artifacts on horizontal phone swipes', () => {
        mobile = true;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
        window.matchMedia = ((query: string) => ({
            matches: query === '(max-width: 767px)', media: query, addEventListener() {}, removeEventListener() {},
            addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
        })) as typeof window.matchMedia;
        render(<Gallery />);
        const image = screen.getByTestId('image-area');
        fireEvent.touchStart(image, { touches: [{ clientX: 250, clientY: 300 }] });
        fireEvent.touchEnd(image, { changedTouches: [{ clientX: 150, clientY: 300 }] });
        expect(screen.getByTestId('viewing')).toHaveTextContent('three');
        fireEvent.touchStart(image, { touches: [{ clientX: 150, clientY: 300 }] });
        fireEvent.touchEnd(image, { changedTouches: [{ clientX: 250, clientY: 300 }] });
        expect(screen.getByTestId('viewing')).toHaveTextContent('two');
        const zoomedImage = screen.getByTestId('zoomed-image-area');
        fireEvent.touchStart(zoomedImage, { touches: [{ clientX: 250, clientY: 300 }] });
        fireEvent.touchEnd(zoomedImage, { changedTouches: [{ clientX: 150, clientY: 300 }] });
        expect(screen.getByTestId('viewing')).toHaveTextContent('two');
    });

    it('uses keyboard arrows outside editable controls and keeps bounds', () => {
        render(<Gallery />);
        const gallery = screen.getByTestId('projects-thread-artifact-gallery');
        fireEvent.keyDown(gallery, { key: 'ArrowLeft' });
        expect(screen.getByTestId('viewing')).toHaveTextContent('one');
        expect(screen.getByRole('button', { name: 'Previous artifact' })).toBeDisabled();
        const input = document.createElement('input');
        gallery.append(input);
        fireEvent.keyDown(input, { key: 'ArrowRight' });
        expect(screen.getByTestId('viewing')).toHaveTextContent('one');
    });
});
