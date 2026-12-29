import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerUsePanel } from '../../../src/react/features/chat/ComputerUsePanel';
import { getSpaCocClient } from '../../../src/react/api/cocClient';

const rpc = vi.hoisted(() => ({
    getComputerUse: vi.fn(),
    updateChat: vi.fn(),
}));
vi.mock('../../../src/react/api/chatRpc', () => ({ chatRpc: () => rpc }));
vi.mock('../../../src/i18n', () => ({ tr: (key: string) => key }));

describe('ComputerUsePanel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        rpc.updateChat.mockResolvedValue({});
        rpc.getComputerUse.mockResolvedValue({ active: true, approved: true, mimeType: 'image/png', imageBase64: 'YQ==' });
    });

    function show(overrides: Partial<React.ComponentProps<typeof ComputerUsePanel>> = {}) {
        const props = {
            client: getSpaCocClient(),
            workspaceId: 'workspace',
            chatId: 'chat',
            enabled: true,
            running: true,
            readOnly: false,
            onStop: vi.fn(),
            ...overrides,
        };
        render(<ComputerUsePanel {...props} />);
        return props;
    }

    it('reads only this chat on the supplied owning client and shows approved images', async () => {
        const props = show();
        fireEvent.click(screen.getByText('chat.computerView'));
        await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,YQ=='));
        expect(rpc.getComputerUse).toHaveBeenCalledWith({ workspaceId: 'workspace', chatId: 'chat' });
        fireEvent.click(screen.getByText('chat.stopControl'));
        expect(props.onStop).toHaveBeenCalledOnce();
        expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('never displays an unapproved image', async () => {
        rpc.getComputerUse.mockResolvedValue({ active: true, approved: false, mimeType: 'image/png', imageBase64: 'YQ==' });
        show();
        fireEvent.click(screen.getByText('chat.computerView'));
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('chat.computerAwaitingApproval'));
        expect(screen.queryByRole('img')).toBeNull();
    });

    it('does not add a bar to ordinary chats with computer use off', () => {
        show({ enabled: false, running: false });
        expect(screen.queryByTestId('computer-use-panel')).toBeNull();
        expect(rpc.getComputerUse).not.toHaveBeenCalled();
    });

    it('reports failed snapshot reads without showing a stale image', async () => {
        rpc.getComputerUse.mockRejectedValue(new Error('Disconnected'));
        show();
        fireEvent.click(screen.getByText('chat.computerView'));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Disconnected'));
        expect(screen.queryByRole('img')).toBeNull();
    });
});
