/**
 * The AI Providers page with its real controller: what new chats use, the provider rows, installs, and the Claude and Codex proxies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { quotaList } from '../../helpers/provider-quota';

const mocks = vi.hoisted(() => ({
    updateServerConfig: vi.fn(),
    checkClaudeProxy: vi.fn(),
    fetchProviderQuota: vi.fn(),
    applyRuntimeConfigPatch: vi.fn(),
    fetchRemoteServers: vi.fn(),
    remoteAccounts: vi.fn(),
    api: { accounts: vi.fn(), list: vi.fn(), sdkAvailability: vi.fn(), installProvider: vi.fn(), getProviderInstallStatus: vi.fn(), signIn: vi.fn(), getSignIn: vi.fn(), cancelSignIn: vi.fn(), signOut: vi.fn() },
}));
vi.mock('../../../src/react/api/settings', async original => ({ ...await original<object>(), updateServerConfig: mocks.updateServerConfig, checkClaudeProxy: mocks.checkClaudeProxy }));
vi.mock('../../../src/react/api/agentProviders', async original => ({ ...await original<object>(), agentProvidersApi: (client: { options: { baseUrl?: string } }) =>
    client.options.baseUrl ? { accounts: () => mocks.remoteAccounts(client.options.baseUrl) } : mocks.api }));
vi.mock('../../../src/react/utils/serverRegistry', async original => ({ ...await original<object>(), fetchRemoteServers: mocks.fetchRemoteServers }));
vi.mock('../../../src/react/shared/useAgentProvidersQuota', async original => ({ ...await original<object>(), fetchProviderQuota: mocks.fetchProviderQuota }));
vi.mock('../../../src/react/features/terminal/TerminalPanel', () => ({
    TerminalPanel: ({ workspaceId, signInServer }: { workspaceId: string; signInServer?: string }) => <div data-testid="sign-in-terminal">{workspaceId} at &quot;{signInServer}&quot;</div>,
}));
vi.mock('../../../src/react/utils/config', async original => ({ ...await original<object>(), applyRuntimeConfigPatch: mocks.applyRuntimeConfigPatch }));

const { AIProviderPage } = await import('../../../src/react/admin/AIProviderPage');
const { useAdminProviderSettings } = await import('../../../src/react/admin/useAdminProviderSettings');

const addToast = vi.fn();

function Harness({ resolved }: { resolved: object }) {
    const providers = useAdminProviderSettings({ addToast, quotaActive: true });
    const { hydrate } = providers;
    useEffect(() => { hydrate(resolved); }, [hydrate, resolved]);
    return <AIProviderPage providers={providers} />;
}

const window5h = (left: number, extra: object = {}) => ({
    type: 'five_hour', unlimited: false, usedRequests: 100 - left * 100, entitlementRequests: 100,
    remainingPercentage: left, usageAllowedWithExhaustedQuota: false, overage: 0, resetDate: '', ...extra,
});

const ALL_ON = { defaultProvider: 'claude', claude: { enabled: true, baseUrl: '' }, codex: { enabled: true, baseUrl: '' }, freehand: { enabled: false } };

async function show(resolved: object = ALL_ON) {
    const view = render(<Harness resolved={resolved} />);
    await waitFor(() => expect(mocks.fetchProviderQuota).toHaveBeenCalled());
    await act(async () => { });
    return view;
}
const click = (testId: string) => act(async () => { fireEvent.click(screen.getByTestId(testId)); });
const saves = () => mocks.updateServerConfig.mock.calls.map(call => call[0]);

beforeEach(() => {
    vi.clearAllMocks();
    window.location.hash = '';
    mocks.updateServerConfig.mockResolvedValue({ restartRequired: false });
    mocks.fetchProviderQuota.mockResolvedValue(quotaList([]));
    mocks.fetchRemoteServers.mockResolvedValue([]);
    mocks.api.accounts.mockResolvedValue({});
    mocks.api.sdkAvailability.mockResolvedValue({ claude: { available: true }, codex: { available: true }, freehand: { available: true } });
    mocks.api.list.mockResolvedValue({ providers: [{ id: 'claude', installStatus: 'installed' }, { id: 'codex', installStatus: 'installed' }] });
    mocks.api.installProvider.mockResolvedValue({ status: 'installing' });
});
afterEach(() => { vi.useRealTimers(); });

describe('what new chats use', () => {
    it('offers Automatic and the providers that are on, with the current one selected', async () => {
        await show();
        expect(screen.getAllByRole('radio').map(r => r.textContent)).toEqual(['✦Automatic', 'Claude', 'Copilot', 'Codex']);
        expect(screen.getByRole('radio', { name: 'Claude' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByTestId('auto-provider-routing')).toBeNull();
    });

    it('keeps a default that is turned off on screen, so it can be changed', async () => {
        await show({ ...ALL_ON, codex: { enabled: false }, defaultProvider: 'codex' });
        expect(screen.getByTestId('select-default-provider-codex')).toHaveAttribute('aria-checked', 'true');
    });

    it('saves a new choice at once and applies it to the open dashboard', async () => {
        await show();
        await click('select-default-provider-codex');
        expect(saves()).toEqual([{ defaultProvider: 'codex' }]);
        expect(mocks.applyRuntimeConfigPatch).toHaveBeenCalledWith(expect.objectContaining({ defaultProvider: 'codex', autoAgentProviderRoutingEnabled: false }));
        expect(screen.queryByTestId('aip-restart-note')).toBeNull();
    });

    it('does not save when the current choice is clicked again', async () => {
        await show();
        await click('select-default-provider-claude');
        expect(saves()).toEqual([]);
    });

    it('says what a restart still changes when the server asks for one', async () => {
        mocks.updateServerConfig.mockResolvedValue({ restartRequired: true });
        await show();
        await click('select-default-provider-codex');
        expect(screen.getByTestId('aip-restart-note')).toBeTruthy();
    });

    it('goes back to the saved choice when a save fails', async () => {
        mocks.updateServerConfig.mockRejectedValue(new Error('disk full'));
        await show();
        await click('select-default-provider-codex');
        expect(addToast).toHaveBeenCalledWith('disk full', 'error');
        expect(screen.getByTestId('select-default-provider-claude')).toHaveAttribute('aria-checked', 'true');
        expect(mocks.applyRuntimeConfigPatch).not.toHaveBeenCalled();
    });

    it('saves quick changes one after another, each with only what changed', async () => {
        let finishFirst!: (value: object) => void;
        mocks.updateServerConfig.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
        await show();
        await click('select-default-provider-codex');
        await click('toggle-freehand-enabled');
        expect(saves()).toEqual([{ defaultProvider: 'codex' }]);
        await act(async () => { finishFirst({ restartRequired: false }); });
        expect(saves()).toEqual([{ defaultProvider: 'codex' }, { 'freehand.enabled': true }]);
    });
});

describe('Automatic', () => {
    const AUTO = { ...ALL_ON, features: { autoAgentProviderRouting: true } };
    const lastRules = () => saves().at(-1)!['agentProviderRouting.auto'].rules;

    it('turns on from its tile and off when a provider is picked', async () => {
        await show();
        await click('select-default-provider-auto');
        expect(saves()).toEqual([{ 'features.autoAgentProviderRouting': true }]);
        expect(screen.getByTestId('auto-provider-routing')).toBeTruthy();
        await click('select-default-provider-claude');
        expect(saves().at(-1)).toEqual({ 'features.autoAgentProviderRouting': false });
        expect(screen.queryByTestId('auto-provider-routing')).toBeNull();
    });

    it('names the provider it would use now and why another is skipped', async () => {
        mocks.fetchProviderQuota.mockResolvedValue(quotaList([
            { id: 'claude', snapshots: [window5h(0.1)] },
            { id: 'codex', snapshots: [window5h(0.9)] },
        ]));
        await show(AUTO);
        expect(screen.getByTestId('auto-provider-preview')).toHaveTextContent("Right now that's Codex.");
        expect(screen.getByTestId('auto-provider-skipped-claude')).toHaveTextContent('10% left');
        expect(screen.queryByTestId('auto-provider-skipped-codex')).toBeNull();
    });

    it('says plainly when a provider reports no usage', async () => {
        mocks.fetchProviderQuota.mockResolvedValue(quotaList([{ id: 'codex', snapshots: [window5h(0.9)] }]));
        await show(AUTO);
        expect(screen.getByTestId('auto-provider-skipped-claude')).toHaveTextContent(/^Usage not reported$/);
    });

    it('marks a provider that is turned off', async () => {
        await show({ ...AUTO, codex: { enabled: false } });
        expect(screen.getByTestId('auto-provider-skipped-codex')).toHaveTextContent('Turned off below');
    });

    it('saves a limit when the box is left, not on every key', async () => {
        await show(AUTO);
        const box = screen.getByTestId('auto-provider-threshold-claude');
        fireEvent.change(box, { target: { value: '3' } });
        fireEvent.change(box, { target: { value: '35' } });
        expect(saves()).toEqual([]);
        await act(async () => { fireEvent.blur(box); });
        expect(saves()).toHaveLength(1);
        expect(lastRules()[0]).toMatchObject({ provider: 'claude', minimumRemainingPercent: 35 });
    });

    it('reorders, and keeps the weekly limit and Include behind More options', async () => {
        await show(AUTO);
        expect(screen.getByTestId('auto-provider-move-up-claude')).toBeDisabled();
        await click('auto-provider-move-down-claude');
        expect(lastRules().map((r: { provider: string }) => r.provider)).toEqual(['codex', 'claude', 'copilot']);

        expect(screen.queryByTestId('auto-provider-more-claude')).toBeNull();
        await click('auto-provider-more-toggle');
        await click('auto-provider-weekly-enabled-codex');
        expect(lastRules()[0].weeklyGuard.enabled).toBe(false);
        await click('auto-provider-rule-enabled-codex');
        expect(lastRules()[0].enabled).toBe(false);
        expect(screen.getByTestId('auto-provider-skipped-codex')).toHaveTextContent('Not included');
    });

    it('changes the provider used when none qualify', async () => {
        await show(AUTO);
        const select = screen.getByTestId('auto-provider-fallback');
        expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual(['Claude', 'Copilot', 'Codex']);
        await act(async () => { fireEvent.change(select, { target: { value: 'codex' } }); });
        expect(saves().at(-1)!['agentProviderRouting.auto'].fallbackProvider).toBe('codex');
    });
});

describe('provider rows', () => {
    it('turns a provider on and off, and Copilot has no switch', async () => {
        await show();
        await click('toggle-freehand-enabled');
        expect(saves()).toEqual([{ 'freehand.enabled': true }]);
        expect(within(screen.getByTestId('provider-row-copilot')).queryByRole('checkbox')).toBeNull();
    });

    it('moves new chats and the Automatic fallback to Copilot when their provider is turned off', async () => {
        await show({ ...ALL_ON, agentProviderRouting: { auto: { rules: [], fallbackProvider: 'claude' } } });
        await click('toggle-claude-enabled');
        expect(saves()).toEqual([{
            defaultProvider: 'copilot', 'claude.enabled': false,
            'agentProviderRouting.auto': expect.objectContaining({ fallbackProvider: 'copilot' }),
        }]);
        expect(screen.getByTestId('select-default-provider-copilot')).toHaveAttribute('aria-checked', 'true');
    });

    it('says when a provider is ready, off, or not working and why', async () => {
        mocks.api.sdkAvailability.mockResolvedValue({ claude: { available: true }, codex: { available: false, error: 'Run codex login' } });
        await show();
        expect(screen.getByTestId('provider-status-claude')).toHaveTextContent('Ready');
        expect(screen.getByTestId('provider-status-freehand')).toHaveTextContent('Off');
        expect(screen.getByTestId('provider-status-codex')).toHaveTextContent('Not ready');
        expect(screen.getByTestId('provider-problem-codex')).toHaveTextContent('Run codex login');
    });

    it('installs a provider and turns it on once it is there', async () => {
        mocks.api.list.mockResolvedValue({ providers: [{ id: 'claude', installStatus: 'installed' }, { id: 'codex', installStatus: 'not-installed' }] });
        mocks.api.getProviderInstallStatus.mockResolvedValue({ status: 'installed' });
        await show({ ...ALL_ON, codex: { enabled: false } });
        expect(screen.queryByTestId('toggle-codex-enabled')).toBeNull();
        expect(screen.getByTestId('install-note-codex')).toHaveTextContent('Installs the version this CoC ships with.');
        expect(screen.queryByTestId('provider-version-codex')).toBeNull();
        mocks.api.list.mockResolvedValue({ providers: [{ id: 'codex', installStatus: 'installed', toolVersion: '0.179.0' }] });
        vi.useFakeTimers();
        await click('btn-install-codex');
        expect(screen.getByTestId('provider-status-codex')).toHaveTextContent('Installing…');
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(mocks.api.installProvider).toHaveBeenCalledWith('codex');
        expect(saves()).toEqual([{ 'codex.enabled': true }]);
        // The version that now runs.
        expect(screen.getByTestId('provider-version-codex')).toHaveTextContent('Version 0.179.0');
        expect(screen.queryByTestId('install-note-codex')).toBeNull();
    });

    it('shows why an install failed and offers another try', async () => {
        mocks.api.list.mockResolvedValue({ providers: [{ id: 'codex', installStatus: 'not-installed' }] });
        mocks.api.installProvider.mockRejectedValue(new Error('npm not found'));
        await show();
        await click('btn-install-codex');
        expect(screen.getByTestId('provider-problem-codex')).toHaveTextContent('npm not found');
        expect(screen.getByTestId('btn-install-codex')).toHaveTextContent('Try again');
    });

    it('shows usage left on the row and the details when opened', async () => {
        mocks.fetchProviderQuota.mockResolvedValue(quotaList([
            { id: 'claude', snapshots: [window5h(0.62), window5h(0.81, { type: 'seven_day' })] },
            { id: 'copilot', snapshots: [window5h(0.9, { type: 'chat' }), window5h(0, { type: 'premium', overage: 7, usageAllowedWithExhaustedQuota: true })] },
            { id: 'codex', snapshots: [], error: 'Sign in to see usage' },
        ]));
        await show();
        expect(screen.getByTestId('provider-row-claude').textContent).toMatch(/5h62%Weekly81%/);
        // Copilot's pools aren't separate limits, so only the tightest shows.
        expect(screen.getByTestId('provider-row-copilot').textContent).toContain('Premium0%');
        expect(screen.getByTestId('provider-row-copilot').textContent).not.toContain('Chat');
        await click('provider-open-copilot');
        expect(screen.getByTestId('provider-row-copilot')).toHaveTextContent('100 of 100 used · Overage allowed (7 over)');
        await click('provider-open-codex');
        expect(screen.getByTestId('provider-row-codex')).toHaveTextContent('Sign in to see usage');
    });

    it('refreshes usage and readiness together, and reports a usage failure', async () => {
        await show();
        mocks.fetchProviderQuota.mockRejectedValue(new Error('timed out'));
        await click('btn-refresh-quota');
        expect(mocks.fetchProviderQuota).toHaveBeenLastCalledWith(expect.anything(), true);
        expect(mocks.api.sdkAvailability).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('quota-error-banner')).toHaveTextContent('timed out');
    });

    it('links to the Models page instead of listing models', async () => {
        await show();
        await click('provider-open-codex');
        await click('provider-models-codex');
        expect(window.location.hash).toBe('#admin/models?provider=codex');
    });
});

describe('accounts', () => {
    const account = (source: string, name = '', extra: object = {}) => ({ source, name, variable: '', error: '', ...extra });
    const status = (id: string) => screen.getByTestId(`provider-status-${id}`);

    it('names the account on the row, and warns when a provider is signed out', async () => {
        mocks.api.accounts.mockResolvedValue({ copilot: account('sign-in', 'octocat'), codex: account(''), claude: account('', '', { error: 'it did not answer' }) });
        await show();
        expect(status('copilot').textContent).toBe('Ready · octocat');
        expect(status('codex')).toHaveTextContent('Signed out');
        expect(status('codex')).toHaveClass('is-warn');
        expect(status('claude')).toHaveTextContent("Couldn't check the account");
        expect(screen.getByTestId('provider-problem-claude')).toHaveTextContent('it did not answer');
    });

    it.each([
        [account('sign-in', 'octocat'), 'octocat'],
        [account('sign-in'), 'Signed in'],
        [account('gh-cli', 'octocat'), "octocatFrom the GitHub command line (gh)"],
        [account('environment', 'octocat', { variable: 'GH_TOKEN' }), "octocatFrom GH_TOKEN in CoC's environment"],
        [account('environment'), "Token in the environmentFrom CoC's environment"],
        [account('api-key'), 'API key'],
        [account('cloud'), 'Cloud credentials'],
        [account('not-needed'), 'No account needed'],
    ])('says where it comes from: %o', async (copilot, text) => {
        mocks.api.accounts.mockResolvedValue({ copilot });
        await show();
        await click('provider-open-copilot');
        expect(screen.getByTestId('provider-account-copilot').textContent).toBe(text);
    });

    describe('signing out of Copilot', () => {
        const open = async (shown: object) => {
            mocks.api.accounts.mockResolvedValue({ copilot: shown });
            await show();
            await click('provider-open-copilot');
        };

        it('asks first, and says who Copilot uses after it', async () => {
            await open(account('sign-in', 'octocat'));
            await click('btn-sign-out-copilot');
            const panel = screen.getByTestId('provider-sign-out-copilot');
            expect(panel).toHaveTextContent('Sign octocat out of Copilot');
            expect(mocks.api.signOut).not.toHaveBeenCalled();
            mocks.api.signOut.mockRejectedValueOnce(new Error('refused')).mockResolvedValue(account('gh-cli', 'other'));
            await click('provider-sign-out-confirm');
            expect(within(panel).getByRole('alert')).toHaveTextContent('refused');
            mocks.api.accounts.mockResolvedValue({ copilot: account('gh-cli', 'other') });
            await click('provider-sign-out-confirm');
            expect(mocks.api.signOut).toHaveBeenLastCalledWith('copilot');
            expect(addToast).toHaveBeenCalledWith('Signed out. Chats ask before they use other, which Copilot also has.', 'success');
            expect(screen.queryByTestId('provider-sign-out-copilot')).toBeNull();
            expect(status('copilot').textContent).toBe('Ready · other');
        });

        it('leaves an account that Copilot did not sign in itself', async () => {
            await open(account('gh-cli', 'octocat'));
            expect(screen.queryByTestId('btn-sign-out-copilot')).toBeNull();
        });
    });

    describe('signing in to Copilot', () => {
        const session = (status: object) => ({ id: 's', status });
        const waiting = session({ state: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: Date.now() + 600_000 });
        const step = () => within(screen.getByTestId('provider-sign-in-copilot')).getAllByRole('listitem').find(item => item.hasAttribute('aria-current'))?.textContent;
        const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        beforeEach(() => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            mocks.api.accounts.mockResolvedValue({ copilot: account(''), claude: account('') });
            mocks.api.signIn.mockResolvedValue(session({ state: 'starting' }));
            mocks.api.cancelSignIn.mockResolvedValue(undefined);
        });

        it('goes from the code to the checked account', async () => {
            await show();
            await click('btn-sign-in-copilot');
            expect(step()).toBe('1Get a code');
            expect(screen.getByTestId('provider-sign-in-copilot')).toHaveTextContent('keeps the sign-in in a plain file');
            expect(mocks.api.signIn).not.toHaveBeenCalled();
            await click('provider-sign-in-start');
            expect(mocks.api.signIn).toHaveBeenCalledWith('copilot', '');
            mocks.api.getSignIn.mockResolvedValue(waiting);
            await poll();
            expect(step()).toBe('2Approve on GitHub');
            expect(screen.getByTestId('device-code')).toHaveTextContent('ABCD-1234');
            mocks.api.getSignIn.mockResolvedValue(session({ state: 'checking' }));
            await poll();
            expect(step()).toBe('3Check the account');
            mocks.api.getSignIn.mockResolvedValue(session({ state: 'done', account: account('sign-in', 'octocat') }));
            mocks.api.accounts.mockResolvedValue({ copilot: account('sign-in', 'octocat') });
            await poll();
            expect(screen.queryByTestId('provider-sign-in-copilot')).toBeNull();
            expect(addToast).toHaveBeenCalledWith('Signed in as octocat', 'success');
            expect(status('copilot').textContent).toBe('Ready · octocat');
            expect(mocks.fetchProviderQuota).toHaveBeenLastCalledWith(expect.anything(), true);
        });

        it('says why it failed and starts again', async () => {
            mocks.api.signIn.mockRejectedValueOnce(new Error('refused')).mockResolvedValue(waiting);
            mocks.api.getSignIn.mockResolvedValue(session({ state: 'failed', error: 'The code expired. Start again.' }));
            await show();
            await click('btn-sign-in-copilot');
            await click('provider-sign-in-start');
            expect(screen.getByRole('alert')).toHaveTextContent('refused');
            await click('provider-sign-in-start');
            expect(screen.queryByRole('alert')).toBeNull();
            await poll();
            expect(screen.getByRole('alert')).toHaveTextContent('The code expired. Start again.');
            expect(step()).toBe('1Get a code');
        });

        it('changes the account, and stops when cancelled', async () => {
            mocks.api.accounts.mockResolvedValue({ copilot: account('gh-cli', 'octocat') });
            mocks.api.signIn.mockResolvedValue(waiting);
            await show();
            expect(screen.queryByTestId('btn-sign-in-copilot')).toBeNull();
            await click('provider-open-copilot');
            await click('btn-change-account-copilot');
            await click('provider-sign-in-start');
            await click('device-code-cancel');
            expect(mocks.api.cancelSignIn).toHaveBeenCalledWith('s');
            expect(screen.queryByTestId('provider-sign-in-copilot')).toBeNull();
        });

        it('signs in to Codex on ChatGPT', async () => {
            mocks.api.accounts.mockResolvedValue({ copilot: account('gh-cli', 'octocat'), codex: account('') });
            mocks.api.signIn.mockResolvedValue(waiting);
            await show();
            await click('btn-sign-in-codex');
            const panel = screen.getByTestId('provider-sign-in-codex');
            for (const text of ['Approve on ChatGPT', 'turn on device code sign-in in its security settings', 'The Codex command line on that computer uses the same sign-in.']) {
                expect(panel).toHaveTextContent(text);
            }
            await click('provider-sign-in-start');
            expect(mocks.api.signIn).toHaveBeenCalledWith('codex', '');
            expect(panel).toHaveTextContent('Approve it while ChatGPT is signed in to the account you want.');
            expect(panel).not.toHaveTextContent('GitHub\'s page');
        });

        it('signs in to Claude in its own terminal', async () => {
            mocks.api.accounts.mockResolvedValue({ copilot: account('gh-cli', 'octocat'), claude: account('') });
            await show();
            await click('btn-sign-in-claude');
            const panel = screen.getByTestId('provider-sign-in-claude');
            const steps = () => within(panel).getAllByRole('listitem').map(item => item.textContent);
            expect(steps()).toEqual(['1Open the terminal', '2Sign in there', '3Check the account']);
            expect(panel).toHaveTextContent('Only Claude Code itself may sign you in to Claude.');
            await click('provider-sign-in-start');
            expect(mocks.api.signIn).toHaveBeenCalledWith('claude', '');
            expect(screen.queryByTestId('sign-in-terminal')).toBeNull();
            mocks.api.getSignIn.mockResolvedValue(session({ state: 'waiting', userCode: '', verificationUri: '', expiresAt: Date.now() + 600_000 }));
            await poll();
            expect(steps()[0]).toBe('✓Open the terminal');
            expect(screen.getByTestId('sign-in-terminal')).toHaveTextContent('s at ""');
            expect(panel).toHaveTextContent('paste it into the terminal and press Enter');
            expect(screen.queryByTestId('sign-in-code')).toBeNull();
            mocks.api.getSignIn.mockResolvedValue(session({ state: 'checking' }));
            await poll();
            expect(screen.queryByTestId('sign-in-terminal')).toBeNull();
        });

        it('is not offered when the environment decides the account', async () => {
            mocks.api.accounts.mockResolvedValue({ copilot: account('environment', 'octocat', { variable: 'GH_TOKEN' }) });
            await show();
            await click('provider-open-copilot');
            expect(screen.queryByTestId('btn-change-account-copilot')).toBeNull();
        });
    });

    it('asks again on Refresh and after a provider is turned on', async () => {
        await show();
        expect(mocks.api.accounts).toHaveBeenCalledTimes(1);
        await click('btn-refresh-quota');
        expect(mocks.api.accounts).toHaveBeenCalledTimes(2);
        await click('toggle-codex-enabled');
        expect(mocks.api.accounts).toHaveBeenCalledTimes(2);
        await click('toggle-codex-enabled');
        expect(mocks.api.accounts).toHaveBeenCalledTimes(3);
    });

    it('shows no other computers when there are none', async () => {
        await show();
        expect(screen.queryByTestId('provider-computers')).toBeNull();
    });

    it('lists the accounts on the other computers, and why one does not say', async () => {
        const server = (id: string, extra: object = {}) => ({ id, label: id, kind: 'ssh', host: id, status: 'online', effectiveUrl: `http://${id}.test`, ...extra });
        mocks.fetchRemoteServers.mockResolvedValue([server('arm'), server('old'), server('broken'), server('asleep', { status: 'offline' }), { ...server('down', { status: 'offline', url: 'http://broken.test' }), kind: 'url' }]);
        mocks.remoteAccounts.mockImplementation(async (url: string) => {
            if (url.includes('broken')) throw new Error('refused');
            return url.includes('arm') ? { copilot: account('gh-cli', 'other'), codex: account('') } : {};
        });
        await show();
        const row = (id: string) => screen.getByTestId(`provider-computer-${id}`);
        await waitFor(() => expect(row('arm')).toHaveTextContent('other'));
        expect(within(row('arm')).getAllByRole('cell').map(cell => cell.textContent)).toEqual([
            "otherFrom the GitHub command line (gh)", 'Signed out', 'Off',
        ]);
        expect(row('old')).toHaveTextContent('Update CoC there to see its accounts');
        expect(row('broken')).toHaveTextContent('refused');
        expect(row('asleep')).toHaveTextContent('Offline');
        expect(row('down')).toHaveTextContent('Offline');
        expect(mocks.remoteAccounts).toHaveBeenCalledTimes(4);
        await click('btn-refresh-quota');
        await waitFor(() => expect(mocks.remoteAccounts).toHaveBeenCalledTimes(8));
    });
});

describe('Claude connection', () => {
    const PROXY = 'http://127.0.0.1:8080';
    const type = (value: string) => fireEvent.change(screen.getByTestId('claude-proxy-url'), { target: { value } });

    it('starts on Anthropic with no address box', async () => {
        await show();
        await click('provider-open-claude');
        expect(screen.getByTestId('claude-connection-anthropic')).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByTestId('claude-proxy-url')).toBeNull();
    });

    it('saves a proxy address, and going back to Anthropic clears it', async () => {
        await show();
        await click('provider-open-claude');
        await click('claude-connection-proxy');
        expect(saves()).toEqual([]);
        type(` ${PROXY} `);
        await click('claude-proxy-save');
        expect(saves()).toEqual([{ 'claude.baseUrl': PROXY }]);
        expect(screen.getByTestId('provider-status-claude')).toHaveTextContent('Ready, through a proxy');
        expect(screen.getByTestId('claude-proxy-save')).toBeDisabled();

        await click('claude-connection-anthropic');
        expect(saves().at(-1)).toEqual({ 'claude.baseUrl': '' });
        expect(screen.getByTestId('provider-status-claude').textContent).toBe('Ready');
        // The address is still there if they switch back.
        await click('claude-connection-proxy');
        expect(screen.getByTestId('claude-proxy-url')).toHaveValue(PROXY);
    });

    it('explains a bad address and does not save it, even with Ctrl+S', async () => {
        await show();
        await click('provider-open-claude');
        await click('claude-connection-proxy');
        expect(screen.queryByTestId('claude-proxy-error')).toBeNull();
        type('localhost');
        expect(screen.getByTestId('claude-proxy-error')).toBeTruthy();
        expect(screen.getByTestId('claude-proxy-save')).toBeDisabled();
        const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
        await act(async () => { window.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(true);
        expect(saves()).toEqual([]);
        type(PROXY);
        await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true })); });
        expect(saves()).toEqual([{ 'claude.baseUrl': PROXY }]);
    });

    it('tests the typed address without saving it, and forgets the result when it changes', async () => {
        mocks.checkClaudeProxy.mockRejectedValueOnce(new Error('Nothing answered')).mockResolvedValueOnce(undefined);
        await show();
        await click('provider-open-claude');
        await click('claude-connection-proxy');
        expect(screen.getByTestId('claude-proxy-test')).toBeDisabled();
        type(PROXY);
        await click('claude-proxy-test');
        expect(mocks.checkClaudeProxy).toHaveBeenCalledWith(PROXY, expect.anything());
        expect(screen.getByTestId('claude-proxy-test-result')).toHaveTextContent('Nothing answered');
        type('http://127.0.0.1:9090');
        expect(screen.queryByTestId('claude-proxy-test-result')).toBeNull();
        await click('claude-proxy-test');
        expect(screen.getByTestId('claude-proxy-test-result')).toHaveTextContent('The proxy answered');
        expect(saves()).toEqual([]);
    });

    it('is hidden for a server without the setting', async () => {
        await show({ ...ALL_ON, claude: { enabled: true } });
        await click('provider-open-claude');
        expect(screen.queryByTestId('claude-connection-proxy')).toBeNull();
    });

    it.each([['https://proxy.example/base', true], ['http://localhost:8080', true], ['http://proxy.example', false], ['ftp://x', false]])(
        'uses the server\'s rule for %s', async (value, ok) => {
            await show();
            await click('provider-open-claude');
            await click('claude-connection-proxy');
            type(value);
            expect(screen.queryByTestId('claude-proxy-error') === null).toBe(ok);
        });
});

describe('Codex connection', () => {
    const type = (value: string) => fireEvent.change(screen.getByTestId('codex-proxy-url'), { target: { value } });

    it('saves its own address, apart from an unsaved Claude one', async () => {
        await show();
        await click('provider-open-claude');
        await click('claude-connection-proxy');
        fireEvent.change(screen.getByTestId('claude-proxy-url'), { target: { value: 'https://proxy.example' } });
        await click('provider-open-codex');
        expect(screen.getByTestId('codex-connection-openai')).toHaveAttribute('aria-pressed', 'true');
        await click('codex-connection-proxy');
        type('http://127.0.0.1:8080');
        await click('codex-proxy-save');
        expect(saves()).toEqual([{ 'codex.baseUrl': 'http://127.0.0.1:8080' }]);
        expect(screen.getByTestId('provider-status-codex')).toHaveTextContent('Ready, through a proxy');
        expect(screen.getByTestId('provider-status-claude').textContent).toBe('Ready');
        await click('codex-connection-openai');
        expect(saves().at(-1)).toEqual({ 'codex.baseUrl': '' });
    });

    it('takes only an address on this computer', async () => {
        await show();
        await click('provider-open-codex');
        await click('codex-connection-proxy');
        type('https://proxy.example');
        expect(screen.getByTestId('codex-proxy-error')).toHaveTextContent('on this computer');
        expect(screen.getByTestId('codex-proxy-save')).toBeDisabled();
    });

    it('is hidden for a server without the setting', async () => {
        await show({ ...ALL_ON, codex: { enabled: true } });
        await click('provider-open-codex');
        expect(screen.queryByTestId('codex-connection-proxy')).toBeNull();
    });
});
