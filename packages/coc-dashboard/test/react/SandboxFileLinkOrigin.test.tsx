import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SandboxFileLinkNotice } from '../../src/react/shared/file-path/SandboxFileLinkOrigin';

describe('sandbox file link notice', () => {
    it('shows only the status sentence when no checkout has the file', () => {
        render(<SandboxFileLinkNotice origin={{ status: 'closed', serverId: 'local', sandboxId: 'sb1', repos: [] }} targets={[]} onOpen={vi.fn()} />);
        expect(screen.getByRole('status')).toHaveTextContent('This file was in a sandbox that is closed.');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('names the checkout on its open button and wraps for phone-width layouts', () => {
        render(<SandboxFileLinkNotice origin={{ status: 'parked', serverId: 'local', sandboxId: 'sb1', repos: [] }} targets={[{
            repoId: 'shortcuts', repoName: 'shortcuts', placeName: 'this device',
            input: { kind: 'file', ownerWorkspaceId: 'shortcuts', ownerRoutingRef: null, chatId: 'chat', resourceId: 'src/file.rs', label: 'file.rs' },
        }]} onOpen={vi.fn()} />);
        expect(screen.getByRole('status')).toHaveTextContent('This file was in a sandbox that is parked.');
        expect(screen.getByRole('button', { name: 'Open it in shortcuts' })).toBeVisible();
        expect(screen.getByTestId('sandbox-file-link-notice').className).toContain('flex-wrap');
        expect(screen.getByRole('button').className).toContain('tap-target');
    });
});
