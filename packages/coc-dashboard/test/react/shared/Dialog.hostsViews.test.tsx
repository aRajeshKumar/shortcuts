/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '../../../src/react/ui/Dialog';

afterEach(cleanup);

function open(menu: string | null) {
    const onClose = vi.fn();
    render(<Dialog open hostsViews onClose={onClose}>
        <input aria-label="Plain" />
        <input aria-label="Uses Escape" onKeyDown={event => event.preventDefault()} />
        {menu !== null && <div role="menu" className={menu} />}
    </Dialog>);
    return onClose;
}

describe('Dialog that holds live app views', () => {
    it('shows below the app\'s menus', () => {
        open(null);
        expect(screen.getByTestId('dialog-overlay').className).toContain('z-[45]');
    });

    it('closes on Escape unless the field uses it', () => {
        const onClose = open('hidden');
        fireEvent.keyDown(screen.getByLabelText('Uses Escape'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.keyDown(screen.getByLabelText('Plain'), { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('lets presses inside reach the page, and closes only on a press outside', () => {
        const onClose = open(null);
        const page = vi.fn();
        for (const type of ['mousedown', 'click']) document.body.addEventListener(type, page, { once: true });
        fireEvent.mouseDown(screen.getByLabelText('Plain'));
        fireEvent.click(screen.getByLabelText('Plain'));
        expect(page).toHaveBeenCalledTimes(2);
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId('dialog-overlay'));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('leaves Escape to an open menu', () => {
        const onClose = open('');
        fireEvent.keyDown(screen.getByLabelText('Plain'), { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
    });
});
