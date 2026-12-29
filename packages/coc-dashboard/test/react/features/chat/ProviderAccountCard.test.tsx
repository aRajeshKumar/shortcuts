import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AskUserInline } from '../../../../src/react/features/chat/AskUserInline';
import type { ProviderAccountApproval } from '../../../../src/react/features/chat/hooks/useChatSSE';

const mocks = vi.hoisted(() => ({
    answerQuestion: vi.fn(),
    api: { signIn: vi.fn(), getSignIn: vi.fn(), cancelSignIn: vi.fn() },
    apiOf: vi.fn(),
    client: { ofTheChat: true },
}));

vi.mock('../../../../src/react/repos/cloneRouting', async original => ({ ...await original<object>(), useCocClient: () => mocks.client }));
vi.mock('../../../../src/react/api/chatRpc', async original => ({ ...await original<object>(), chatRpc: () => ({ answerQuestion: mocks.answerQuestion }) }));
vi.mock('../../../../src/react/api/agentProviders', async original => ({
    ...await original<object>(),
    agentProvidersApi: (client: unknown) => { mocks.apiOf(client); return mocks.api; },
}));

const show = (approval: Partial<ProviderAccountApproval> = {}) => {
    render(<AskUserInline processId="p" workspaceId="w" onAnswered={vi.fn()} batch={{ batchId: 'b', questions: [{
        batchId: 'b', questionId: 'q', question: 'Copilot …', type: 'select', defaultValue: 'deny', turnIndex: 0, index: 0, batchSize: 1,
        options: [{ value: 'approve-session', label: 'Use work' }, { value: 'approve-once', label: 'Check again' }, { value: 'deny', label: 'Stop' }],
        approval: { kind: 'provider-account', provider: 'copilot', name: 'Copilot', used: 'work', source: 'gh-cli', wanted: 'me', computer: 'studio', ...approval },
    }] }} />);
    return screen.getByTestId('provider-account-card');
};

describe('ProviderAccountCard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        mocks.answerQuestion.mockResolvedValue({});
    });

    it('names both accounts, the computer and where the new one comes from', () => {
        const card = show();
        for (const text of ['Copilot now uses work on studio', 'Your chats use me.', 'work is signed in to GitHub CLI there.', 'Your message is kept.', 'Sign in as me']) {
            expect(card).toHaveTextContent(text);
        }
    });

    it.each([
        [{ used: null, source: '' }, 'Copilot is signed out on studio', 'Sign in as me', false],
        [{ wanted: null }, 'Copilot is signed out on studio', 'Sign in', true],
        [{ used: null, source: '', wanted: null }, 'Copilot is not signed in on studio', 'Sign in', false],
    ])('offers only an account that is there: %j', (approval, title, signIn, offers) => {
        expect(show(approval)).toHaveTextContent(title);
        expect(screen.getByTestId('provider-account-sign-in').textContent).toBe(signIn);
        expect(screen.queryByTestId('provider-account-use') !== null).toBe(offers);
    });

    it('signs in to Codex on ChatGPT', () => {
        const card = show({ provider: 'codex', name: 'Codex', used: 'work@example.com', source: 'sign-in', wanted: 'me@example.com' });
        expect(card).toHaveTextContent('Codex now uses work@example.com on studio');
        fireEvent.click(screen.getByTestId('provider-account-sign-in'));
        expect(screen.getByTestId('provider-sign-in-codex')).toHaveTextContent('On ChatGPT, approve as me@example.com.');
    });

    it.each([['use', 'approve-session'], ['check', 'approve-once'], ['stop', 'deny']])('answers with one click on %s', async (button, value) => {
        show();
        fireEvent.click(screen.getByTestId(`provider-account-${button}`));
        await waitFor(() => expect(mocks.answerQuestion).toHaveBeenCalledOnce());
        expect(mocks.answerQuestion.mock.calls[0][0]).toMatchObject({ chatId: 'p', batchId: 'b', answers: [{ questionId: 'q', text: value }] });
    });

    it('signs in on the chat\'s own server as the account of the chats', async () => {
        mocks.api.signIn.mockResolvedValue({ id: 's', status: { state: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: Date.now() + 60_000 } });
        mocks.api.cancelSignIn.mockResolvedValue(undefined);
        show();
        fireEvent.click(screen.getByTestId('provider-account-sign-in'));
        expect(mocks.apiOf).toHaveBeenCalledWith(mocks.client);
        expect(screen.getByTestId('provider-sign-in-copilot')).toHaveTextContent('On GitHub, approve as me.');
        fireEvent.click(screen.getByTestId('provider-sign-in-start'));
        expect((await screen.findByTestId('device-code')).textContent).toBe('ABCD-1234');
        expect(mocks.api.signIn).toHaveBeenCalledWith('copilot', 'me');
        fireEvent.click(screen.getByTestId('device-code-cancel'));
        expect(mocks.api.cancelSignIn).toHaveBeenCalledWith('s');
        expect(screen.getByTestId('provider-account-stop')).toBeTruthy();
        expect(mocks.answerQuestion).not.toHaveBeenCalled();
    });
});
