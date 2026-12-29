/**
 * Tests the ProviderTokensSection component rendered inside the AdminPanel.
 * All provider API calls are intercepted so no real provider config is needed.
 *
 * Scenarios covered:
 *  - No GitHub token field (GitHub accounts live in Settings > Accounts)
 *  - ADO section has no PAT input (removed); org URL can be saved
 */

import { test, expect } from './fixtures/server-fixture';

// ================================================================
// Helpers
// ================================================================

/** Navigate to admin page, then open the Accounts page. */
async function navigateToAdmin(page: import('@playwright/test').Page, serverUrl: string): Promise<void> {
    await page.goto(serverUrl);
    await page.click('#admin-toggle');
    await expect(page.locator('#view-admin')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#admin-page-content')).not.toBeEmpty({ timeout: 5000 });
    await page.click('[data-testid="settings-subtab-providers"]');
    await expect(page.locator('[data-testid="settings-providers"]')).toBeVisible({ timeout: 5000 });
}

const SETTINGS_RPC = '**/rpc/coc.v1.SettingService/*Settings';

/** Answer the SERVER "integrations.*" settings reads with the given ADO org URL /
 *  Tavily state and their writes with the saved values; every other settings
 *  call goes to the server. */
async function mockCredentials(
    page: import('@playwright/test').Page,
    credentials: { adoOrgUrl?: string; hasTavilyApiKey?: boolean },
): Promise<void> {
    await page.route(SETTINGS_RPC, (route, req) => {
        const raw = req.postData() ?? '';
        if (!raw.includes('integrations.')) {return route.continue();}
        const body = JSON.parse(raw || '{}');
        const saved = body.values?.['integrations.adoOrgUrl'];
        return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ values: {
                'integrations.adoOrgUrl': saved ?? credentials.adoOrgUrl ?? '',
                'integrations.hasTavilyApiKey': credentials.hasTavilyApiKey ?? false,
            } }),
        });
    });
}

// ================================================================
// Tests
// ================================================================

test.describe('Admin: Provider Tokens section', () => {

    // ----------------------------------------------------------------
    // TC1: GitHub tokens moved to Settings > Accounts; only ADO + Tavily remain
    // ----------------------------------------------------------------

    test('provider tokens section renders without a GitHub token field', async ({ page, serverUrl }) => {
        await mockCredentials(page, {});
        await navigateToAdmin(page, serverUrl);

        await expect(page.locator('[data-testid="provider-tokens-section-inner"]')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('[data-testid="ado-subsection"]')).toBeVisible();
        await expect(page.locator('[data-testid="github-subsection"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="github-token-input"]')).toHaveCount(0);
    });

    // ----------------------------------------------------------------
    // TC6: ADO section has no PAT input (removed)
    // ----------------------------------------------------------------

    test('ADO section does not contain a PAT input', async ({ page, serverUrl }) => {
        await mockCredentials(page, {});
        await navigateToAdmin(page, serverUrl);

        await expect(page.locator('[data-testid="ado-subsection"]')).toBeVisible({ timeout: 5000 });

        // PAT input must not exist
        await expect(page.locator('[data-testid="ado-token-input"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="ado-toggle-visibility"]')).toHaveCount(0);

        // Org URL input must still exist
        await expect(page.locator('[data-testid="ado-org-url-input"]')).toBeVisible();
    });

    // ----------------------------------------------------------------
    // TC7: ADO org URL can be saved (only the org URL is written)
    // ----------------------------------------------------------------

    test('saving ADO org URL writes only the org URL', async ({ page, serverUrl }) => {
        await mockCredentials(page, {});
        await navigateToAdmin(page, serverUrl);

        await expect(page.locator('[data-testid="ado-subsection"]')).toBeVisible({ timeout: 5000 });

        const putPromise = page.waitForRequest(req => req.url().endsWith('/rpc/coc.v1.SettingService/UpdateSettings') && (req.postData() ?? '').includes('integrations.'));

        await page.fill('[data-testid="ado-org-url-input"]', 'https://dev.azure.com/myorg');
        await page.click('[data-testid="ado-save-button"]');

        const putReq = await putPromise;
        const body = JSON.parse(putReq.postData() ?? '{}');
        expect(body).toEqual({ scope: { kind: 'SETTING_SCOPE_KIND_SERVER' }, values: { 'integrations.adoOrgUrl': 'https://dev.azure.com/myorg' } });

        await expect(page.locator('[data-testid="ado-save-success"]')).toBeVisible({ timeout: 5000 });
    });

    // ----------------------------------------------------------------
    // TC8: ADO org URL pre-populated from saved config
    // ----------------------------------------------------------------

    test('ADO org URL is pre-filled from saved config', async ({ page, serverUrl }) => {
        await mockCredentials(page, { adoOrgUrl: 'https://dev.azure.com/saved-org' });
        await navigateToAdmin(page, serverUrl);

        const input = page.locator('[data-testid="ado-org-url-input"]');
        await expect(input).toBeVisible({ timeout: 5000 });
        expect(await input.inputValue()).toBe('https://dev.azure.com/saved-org');
    });

    // ----------------------------------------------------------------
    // TC9: ADO save button disabled when org URL is empty
    // ----------------------------------------------------------------

    test('ADO save button is disabled when org URL is empty', async ({ page, serverUrl }) => {
        await mockCredentials(page, {});
        await navigateToAdmin(page, serverUrl);

        await expect(page.locator('[data-testid="ado-subsection"]')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('[data-testid="ado-save-button"]')).toBeDisabled();
    });

});

for (const width of [1280, 375]) {
    for (const populated of [false, true]) {
        test(`account card spacing at ${width}px, populated=${populated}`, async ({ page, serverUrl }) => {
            // Open the Settings sidebar at desktop width before testing the phone layout.
            await page.setViewportSize({ width: 1280, height: 1000 });
            await mockCredentials(page, {});
            await page.route('**/rpc/coc.v1.SettingService/ListAccounts', route => route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({
                    accounts: populated ? [{ id: 'sample', provider: 'ACCOUNT_PROVIDER_GITHUB', host: 'github.com', login: 'sample-dev', source: 'ACCOUNT_SOURCE_PAT', isDefault: true }, { id: 'sample-ado', provider: 'ACCOUNT_PROVIDER_ADO', host: 'dev.azure.com', login: 'sample-ado', source: 'ACCOUNT_SOURCE_AZURE_CLI', isDefault: true }] : [],
                    rules: populated ? [{ pattern: 'github.com/sample-team', login: 'sample-dev' }] : [],
                    githubSignIn: false,
                }),
            }));
            await page.route('**/rpc/coc.v1.ShareService/ListStorageAccounts', route => route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({ accounts: populated ? [{ id: 'sample-storage', providerId: 'onedrive', login: 'sample-storage' }] : [], providers: [{ id: 'onedrive', name: 'OneDrive', fields: [] }] }),
            }));
            await navigateToAdmin(page, serverUrl);
            await expect(page.getByTestId('accounts-rules-card')).toBeVisible();
            await page.setViewportSize({ width, height: 1000 });
            for (const id of ['accounts-github-card', 'accounts-ado-card', 'accounts-rules-card', 'accounts-storage-card', 'settings-providers']) {
                const card = page.getByTestId(id);
                const metrics = await card.evaluate(el => {
                    const bounds = el.getBoundingClientRect();
                    return { width: el.clientWidth, scroll: el.scrollWidth, right: bounds.right };
                });
                expect(metrics.scroll).toBeLessThanOrEqual(metrics.width + 1);
                expect(metrics.right).toBeLessThanOrEqual(width);
            }
            for (const id of ['github-sign-in', 'azure-cli-list', 'account-rule-add', 'ado-org-url-input', 'tavily-api-key-input', 'storage-connect-onedrive']) {
                const inset = await page.getByTestId(id).evaluate(el => {
                    const row = el.closest('.ar-row')!;
                    const card = el.closest('.ar-card')!;
                    const r = row.getBoundingClientRect();
                    const c = card.getBoundingClientRect();
                    const b = el.getBoundingClientRect();
                    return { left: b.left - c.left, right: c.right - b.right, top: b.top - r.top, bottom: r.bottom - b.bottom };
                });
                expect(inset.left).toBeGreaterThanOrEqual(20);
                expect(inset.right).toBeGreaterThanOrEqual(20);
                expect(inset.top).toBeGreaterThanOrEqual(12);
                expect(inset.bottom).toBeGreaterThanOrEqual(12);
            }
            if (!populated) {
                await expect(page.getByTestId('accounts-github-empty')).toHaveClass(/ar-muted/);
                await expect(page.getByTestId('accounts-ado-empty')).toHaveClass(/ar-muted/);
            }
        });
    }
}
