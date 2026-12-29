import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { AdminNavIcon } from '../../../src/react/admin/AdminNavIcon';
import { buildAdminNavGroups } from '../../../src/react/admin/adminNavigation';

describe('AdminNavIcon', () => {
    it('renders an svg for every sidebar row', () => {
        for (const item of buildAdminNavGroups().flatMap(g => g.items)) {
            const { container, unmount } = render(<AdminNavIcon itemKey={item.key} glyph={item.icon} />);
            expect(container.querySelector('svg'), item.key).not.toBeNull();
            unmount();
        }
    });

    it('falls back to the glyph for an unknown key', () => {
        const { container } = render(<AdminNavIcon itemKey="x:unknown" glyph="◎" />);
        expect(container.textContent).toBe('◎');
    });
});
