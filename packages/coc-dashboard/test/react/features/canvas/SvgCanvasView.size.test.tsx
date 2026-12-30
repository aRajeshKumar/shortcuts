/** @vitest-environment jsdom */

import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SvgCanvasView } from '../../../../src/react/features/canvas/SvgCanvasView';

afterEach(cleanup);

it('gives a drawing that has only a viewBox the width the viewBox names', () => {
    render(<SvgCanvasView source={'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 380"><rect width="640" height="380"/></svg>'} sourceHtml="" />);
    const host = [...screen.getByTestId('svg-canvas-view').querySelectorAll('*')].find(element => element.shadowRoot);
    expect(host?.shadowRoot?.querySelector('style')?.textContent).toMatch(/svg:not\(\[width\]\)[^{]*\{ width: 640px;/);
});
