import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PhonePairingCard } from '../../../src/react/admin/PhonePairingCard';
import { locale } from '../../../src/i18n';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), server: {} as object }));
vi.mock('../../../src/react/admin/adminTarget', () => ({ useAdminServer: () => mocks.server }));
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn(() => Promise.resolve()) } }));

const PAIRED = '2026-12-13T03:00:00Z';
const LATER = '2026-12-20T09:30:00Z';
const at = (iso: string) => new Date(iso).toLocaleString(locale);
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

describe('PhonePairingCard', () => {
    let devices: object[];
    beforeEach(() => {
        localStorage.clear();
        devices = [{ id: 'dev-1', name: 'iPhone', mode: 'PAIRING_MODE_SSH', pairedAt: PAIRED, lastSeenAt: PAIRED }];
        mocks.fetch.mockReset();
        mocks.fetch.mockImplementation(async (url: string, init: RequestInit) => {
            const method = url.split('/').pop();
            if (method === 'ListDevices') return json({ devices });
            if (method === 'CreatePairing') return json({ pairingId: 'pair-1', qrText: 'coc-pair:abc', expiresAt: new Date(Date.now() + 600_000).toISOString(), echo: JSON.parse(String(init.body)) });
            if (method === 'DeleteDevice') { devices = []; return json({}); }
            if (method === 'DeletePairing') return json({});
            return json({ code: 'unimplemented', message: 'nope' }, 404);
        });
        mocks.server = { fetch: mocks.fetch, resolveUrl: (p: string) => `https://box.test${p}` };
    });
    const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    const calls = (method: string) => mocks.fetch.mock.calls.filter(([url]) => String(url).endsWith(`/${method}`));

    it('asks before removing a phone and removes it once on confirm, even after a double click', async () => {
        render(<PhonePairingCard />);
        await flush();
        expect(calls('ListDevices')[0][0]).toBe('https://box.test/rpc/coc.v1.ServerService/ListDevices');
        expect(screen.getByTestId('phone-pairing-devices').textContent).toContain('iPhone · SSH');
        fireEvent.click(screen.getByText('Remove'));
        expect(screen.getByText('Remove iPhone?')).toBeTruthy();
        expect(screen.getByText(/pair it again with a QR code/)).toBeTruthy();
        expect(calls('DeleteDevice')).toHaveLength(0);
        const confirm = screen.getByTestId('phone-remove-confirm');
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await flush();
        expect(calls('DeleteDevice')).toHaveLength(1);
        expect(JSON.parse(String(calls('DeleteDevice')[0][1].body))).toEqual({ id: 'dev-1' });
        expect(screen.queryByText('Remove iPhone?')).toBeNull();
        expect(screen.getByTestId('phone-pairing-devices').textContent).toContain('No phones paired.');
    });

    it('keeps the phone when the question is cancelled or closed with Escape', async () => {
        render(<PhonePairingCard />);
        await flush();
        fireEvent.click(screen.getByText('Remove'));
        fireEvent.click(screen.getByText('Cancel'));
        expect(screen.queryByText('Remove iPhone?')).toBeNull();
        fireEvent.click(screen.getByText('Remove'));
        expect(screen.getByText('Remove iPhone?')).toBeTruthy();
        fireEvent.keyDown(document, { key: 'Escape' });
        await flush();
        expect(screen.queryByText('Remove iPhone?')).toBeNull();
        expect(calls('DeleteDevice')).toHaveLength(0);
        expect(screen.getByTestId('phone-pairing-devices').textContent).toContain('iPhone · SSH');
    });

    it('shows a failed removal as an error and keeps the phone', async () => {
        render(<PhonePairingCard />);
        await flush();
        mocks.fetch.mockImplementationOnce(async () => json({ code: 'internal', message: 'store is locked' }, 500));
        fireEvent.click(screen.getByText('Remove'));
        fireEvent.click(screen.getByTestId('phone-remove-confirm'));
        await flush();
        expect(screen.getByRole('alert').textContent).toBe('store is locked');
        expect(screen.queryByText('Remove iPhone?')).toBeNull();
        expect(screen.getByTestId('phone-pairing-devices').textContent).toContain('iPhone · SSH');
    });

    it('shows "last used" only when a phone was seen after pairing, and "paired" for SSH phones', async () => {
        devices = [
            { id: 'a', name: 'Unused', mode: 'PAIRING_MODE_TAILSCALE', pairedAt: PAIRED, lastSeenAt: PAIRED },
            { id: 'b', name: 'Used', mode: 'PAIRING_MODE_DEV_TUNNEL', pairedAt: PAIRED, lastSeenAt: LATER },
            { id: 'c', name: 'Over SSH', mode: 'PAIRING_MODE_SSH', pairedAt: PAIRED, lastSeenAt: LATER },
        ];
        render(<PhonePairingCard />);
        await flush();
        const rows = Array.from(screen.getByTestId('phone-pairing-devices').querySelectorAll('li')).map(li => li.textContent);
        expect(rows[0]).toContain(`paired ${at(PAIRED)}`);
        expect(rows[1]).toContain(`last used ${at(LATER)}`);
        expect(rows[2]).toContain(`paired ${at(PAIRED)}`);
        expect(rows[0]).not.toContain('last used');
        expect(rows[2]).not.toContain('last used');
    });

    it('starts SSH pairing with the host, shows the QR code, and cancels it on Done', async () => {
        render(<PhonePairingCard />);
        await flush();
        expect((screen.getByTestId('phone-pairing-start') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(screen.getByTestId('phone-pairing-host'), { target: { value: ' box.example.com ' } });
        fireEvent.click(screen.getByTestId('phone-pairing-start'));
        await flush();
        expect(JSON.parse(String(calls('CreatePairing')[0][1].body))).toEqual({ mode: 'PAIRING_MODE_SSH', sshHost: 'box.example.com' });
        expect(screen.getByLabelText('Phone pairing QR code')).toBeTruthy();
        expect(screen.getByTestId('phone-pairing-qr').textContent).toContain('10 more min');
        expect(localStorage.getItem('coc-pair-ssh-host')).toBe('box.example.com');
        fireEvent.click(screen.getByText('Done'));
        await flush();
        expect(JSON.parse(String(calls('DeletePairing')[0][1].body))).toEqual({ pairingId: 'pair-1' });
        expect(screen.queryByTestId('phone-pairing-qr')).toBeNull();
    });

    it('starts Dev Tunnel pairing without a host and shows server errors', async () => {
        mocks.fetch.mockImplementationOnce(async () => json({ devices: [] }));
        render(<PhonePairingCard />);
        await flush();
        fireEvent.change(screen.getByTestId('phone-pairing-mode'), { target: { value: 'PAIRING_MODE_DEV_TUNNEL' } });
        mocks.fetch.mockImplementationOnce(async () => json({ code: 'failed_precondition', message: 'Dev Tunnel sharing is not set up on this server' }, 400));
        fireEvent.click(screen.getByTestId('phone-pairing-start'));
        await flush();
        expect(JSON.parse(String(mocks.fetch.mock.calls.at(-1)![1].body))).toEqual({ mode: 'PAIRING_MODE_DEV_TUNNEL' });
        expect(screen.getByRole('alert').textContent).toBe('Dev Tunnel sharing is not set up on this server');
    });

    it('starts Tailscale pairing with no host', async () => {
        mocks.fetch.mockImplementationOnce(async () => json({ devices: [] }));
        render(<PhonePairingCard />);
        await flush();
        fireEvent.change(screen.getByTestId('phone-pairing-mode'), { target: { value: 'PAIRING_MODE_TAILSCALE' } });
        expect(screen.queryByTestId('phone-pairing-host')).toBeNull();
        mocks.fetch.mockImplementationOnce(async () => json({ code: 'failed_precondition', message: 'Tailscale is not running on this server' }, 400));
        fireEvent.click(screen.getByTestId('phone-pairing-start'));
        await flush();
        expect(JSON.parse(String(mocks.fetch.mock.calls.at(-1)![1].body))).toEqual({ mode: 'PAIRING_MODE_TAILSCALE' });
        expect(screen.getByRole('alert').textContent).toBe('Tailscale is not running on this server');
    });
});
