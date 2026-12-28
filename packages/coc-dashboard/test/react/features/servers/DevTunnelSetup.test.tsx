import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DevTunnelSetup } from '../../../../src/react/features/servers/DevTunnelSetup';

const target = vi.hoisted(() => ({ isRemote: false }));
vi.mock('../../../../src/react/admin/adminTarget', () => ({ useAdminServer: () => target }));

afterEach(() => {
    vi.unstubAllGlobals();
    target.isRemote = false;
});

function desktop(platform = 'win32') {
    const bridge = {
        state: vi.fn().mockResolvedValue({ installed: false, installing: false }),
        install: vi.fn().mockResolvedValue({ installed: true, installing: false }),
    };
    vi.stubGlobal('cocDesktop', { isDesktop: true, platform, devTunnelCli: bridge });
    return bridge;
}

describe('Dev Tunnel setup', () => {
    it('installs only on an explicit Windows desktop click and shows readiness', async () => {
        const bridge = desktop();
        render(<DevTunnelSetup />);
        const button = await screen.findByTestId('devtunnel-install');
        await waitFor(() => expect(button).not.toBeDisabled());
        expect(bridge.install).not.toHaveBeenCalled();
        fireEvent.click(button);
        await screen.findByText('Dev Tunnel CLI is installed on this computer.');
        expect(bridge.install).toHaveBeenCalledOnce();
        expect(screen.queryByTestId('devtunnel-install')).toBeNull();
    });

    it('shows an install failure and permits retry', async () => {
        const bridge = desktop();
        bridge.install.mockRejectedValueOnce(new Error('download failed'));
        render(<DevTunnelSetup />);
        await waitFor(() => expect(screen.getByTestId('devtunnel-install')).not.toBeDisabled());
        fireEvent.click(screen.getByTestId('devtunnel-install'));
        expect(await screen.findByRole('alert')).toHaveTextContent('download failed');
        fireEvent.click(screen.getByTestId('devtunnel-install'));
        await screen.findByText('Dev Tunnel CLI is installed on this computer.');
    });

    it('permits an install after a failed readiness check', async () => {
        const bridge = desktop();
        bridge.state.mockRejectedValueOnce(new Error('check failed'));
        render(<DevTunnelSetup />);
        expect(await screen.findByRole('alert')).toHaveTextContent('check failed');
        expect(screen.getByTestId('devtunnel-install')).not.toBeDisabled();
    });

    it.each(['darwin', 'linux', 'browser', 'remote'])('keeps connection help but no local install for %s', platform => {
        const bridge = platform === 'browser' ? undefined : desktop(platform === 'remote' ? 'win32' : platform);
        target.isRemote = platform === 'remote';
        render(<DevTunnelSetup />);
        expect(screen.queryByTestId('devtunnel-install')).toBeNull();
        expect(screen.getByText(/Both computers need the Dev Tunnel CLI/)).toBeTruthy();
        if (bridge) expect(bridge.state).not.toHaveBeenCalled();
    });
});
