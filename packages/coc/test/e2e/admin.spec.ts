/**
 * Admin Panel E2E Tests (008)
 *
 * Tests global admin page functionality: navigation, preview wipe, data wipe
 * with confirmation, export and import.
 *
 * Admin is rendered at #admin as a centered overlay dialog over the current
 * page (see `admin-dialog.spec.ts`).
 */

import { test, expect } from './fixtures/server-fixture';
import { seedProcess, seedWorkspace, request } from './fixtures/seed';

// ================================================================
// Helpers
// ================================================================

/** Open the global admin dialog via the gear icon. */
async function navigateToAdmin(page: import('@playwright/test').Page, serverUrl: string): Promise<void> {
    await page.goto(serverUrl);
    await page.click('#admin-toggle');
    // Admin view becomes visible (AdminPanel is hosted by the admin dialog)
    await expect(page.locator('#view-admin')).toBeVisible({ timeout: 5000 });
    // Wait for page to initialize (stats load)
    await expect(page.locator('#admin-page-content')).not.toBeEmpty({ timeout: 5000 });
}

// ================================================================
// Tests
// ================================================================

test.describe('Admin Panel (008)', () => {

    // ----------------------------------------------------------------
    // TC1: Navigate to Admin via Gear Icon
    // ----------------------------------------------------------------

    test('8.1 gear icon navigates to admin page', async ({ page, serverUrl }) => {
        await page.goto(serverUrl);

        // Default tab is repos — repos view should be visible
        await expect(page.locator('#view-repos')).toBeVisible();

        // Click gear icon (navigates to #admin)
        await page.click('#admin-toggle');

        // Admin view should be visible (AdminPanel is a separate route)
        await expect(page.locator('#view-admin')).toBeVisible({ timeout: 5000 });

        // Hash should be #admin
        expect(page.url()).toContain('#admin');
    });

    test('8.2 sidebar groups admin sections by user task', async ({ page, serverUrl }) => {
        await navigateToAdmin(page, serverUrl);

        const groups = await page.locator('.ar-sidebar .ar-nav-group').evaluateAll(nodes =>
            nodes.map(group => ({
                label: group.querySelector('.ar-nav-group-label')?.textContent?.trim() ?? '',
                items: Array.from(group.querySelectorAll('.ar-nav-label')).map(node => node.textContent?.trim() ?? ''),
            })),
        );
        const byLabel = Object.fromEntries(groups.map(group => [group.label, group.items]));

        expect(byLabel).toEqual({
            General: ['Appearance', 'Chat', 'Voice'],
            AI: ['AI providers', 'Models', 'AI behavior', 'System prompts', 'Skills', 'Plugins', 'Dreams'],
            Workspace: ['Code & tools', 'Browser', 'Sandboxes'],
            Connections: ['Git accounts', 'Integrations', 'Servers'],
            Devices: ['Phones'],
            'Chat apps': ['Teams', 'Slack', 'Telegram', 'WhatsApp'],
            System: ['Usage & costs', 'Server', 'Logs', 'Backup & reset'],
        });

        await page.getByTestId('stats-toggle').click();
        await expect(page.locator('.ar-breadcrumb')).toContainText('System');
        await expect(page.locator('.ar-breadcrumb')).toContainText('Usage & costs');
    });

    test('8.3 mobile admin picker exposes the same grouped destinations', async ({ page, serverUrl }) => {
        await page.setViewportSize({ width: 500, height: 900 });
        await navigateToAdmin(page, serverUrl);

        const picker = page.locator('.ar-mobile-tab-select');
        await expect(picker).toBeVisible({ timeout: 5000 });

        const groups = await picker.locator('optgroup').evaluateAll(nodes =>
            nodes.map(group => ({
                label: group.getAttribute('label') ?? '',
                values: Array.from(group.querySelectorAll('option')).map(option => option.value),
            })),
        );
        const byLabel = Object.fromEntries(groups.map(group => [group.label, group.values]));

        expect(byLabel).toEqual({
            General: ['settings:appearance', 'settings:chat', 'admin:voice'],
            AI: ['admin:agents', 'admin:models', 'settings:ai', 'admin:prompts', 'tool:skills', 'admin:plugins', 'tool:dreams-admin'],
            Workspace: ['settings:features', 'admin:browser', 'admin:sandboxes'],
            Connections: ['settings:providers', 'settings:integrations', 'tool:servers'],
            Devices: ['admin:phones'],
            'Chat apps': ['admin:messaging', 'admin:slack', 'admin:telegram', 'admin:whatsapp'],
            System: ['tool:stats', 'admin:server', 'tool:logs', 'admin:data'],
        });

        await picker.selectOption('settings:ai');
        await expect(page.locator('.ar-breadcrumb')).toContainText('AI behavior');
        await expect(page.getByTestId('settings-ai-execution')).toBeVisible({ timeout: 5000 });

        await picker.selectOption('tool:stats');
        await expect(page.locator('[data-testid="admin-tool-embed-stats"]')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('.ar-breadcrumb')).toContainText('System');
        await expect(page.locator('.ar-breadcrumb')).toContainText('Usage & costs');
    });

    test('8.2 navigating away from admin closes the admin dialog', async ({ page, serverUrl }) => {
        await navigateToAdmin(page, serverUrl);

        // Admin is a modal dialog, so the topbar tabs sit behind its backdrop —
        // leaving admin means changing the hash (what the × / Escape do), not
        // clicking a tab underneath.
        await page.evaluate(() => { location.hash = '#repos'; });

        // Repos view is on screen and the admin dialog is gone.
        await expect(page.locator('#view-repos')).toBeVisible();
        await expect(page.locator('#admin-dialog')).toHaveCount(0);
    });

    test('usage and costs stacks phone rows without page overflow and keeps the wide table', async ({ page, serverUrl }) => {
        const usage = {
            inputTokens: '14100000', outputTokens: '125400', cacheReadTokens: '9500000',
            cacheWriteTokens: '18200', totalTokens: '14225400', turnCount: 2,
            displayedUsdCost: 4.25, displayedUsdCostSource: 'estimated',
        };
        const unknown = {
            inputTokens: '1000', outputTokens: '500', cacheReadTokens: '0',
            cacheWriteTokens: '0', totalTokens: '1500', turnCount: 1,
            pricingUnavailable: true,
        };
        const partial = {
            ...usage, inputTokens: '14101000', outputTokens: '125900',
            totalTokens: '14226900', turnCount: 3, pricingUnavailable: true,
        };
        const model = 'gpt-5.3-codex-with-a-long-model-name';
        await page.route('**/rpc/coc.v1.ServerService/ListTokenUsage', route => route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
                days: [
                    { date: '2026-12-28', byModel: { [model]: usage, auto: unknown }, total: partial },
                    { date: '2026-12-29', byModel: { 'gpt-4o': usage }, total: usage },
                ],
                models: [model, 'auto', 'gpt-4o'], generatedAt: '2026-12-29T12:00:00Z', timeZone: 'UTC',
            }),
        }));
        await page.route('**/rpc/coc.v1.ServerService/ListTurnPerformance', route => route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
                groups: [{
                    key: { provider: 'copilot' }, turnCount: 2, outputTokens: '125400',
                    ttftMs: { p50: 3200, p90: 8100, p99: 19400 },
                    tpsGeneration: { p50: 27.4, p90: 41.2, p99: 52 },
                }],
                groupBy: ['provider'], totalEvents: 2, generatedAt: '2026-12-29T12:00:00Z',
            }),
        }));
        await page.setViewportSize({ width: 375, height: 900 });
        await navigateToAdmin(page, serverUrl);
        await page.locator('.ar-mobile-tab-select').selectOption('tool:stats');
        const view = page.locator('.usage-stats-view');
        const table = view.locator('.usage-stats-table');
        await expect(table.locator('tbody tr')).toHaveCount(5);
        const texts = await table.locator('td').allTextContents();
        await expect(table.locator('thead')).toBeHidden();
        const first = table.locator('tbody tr').first();
        const date = await first.locator('td').nth(0).boundingBox();
        const summary = await first.locator('td').nth(1).boundingBox();
        expect(date!.y + date!.height).toBeLessThanOrEqual(summary!.y);
        const row = table.locator('tbody tr').nth(1);
        const name = await row.locator('td').nth(0).boundingBox();
        const tokens = await row.locator('td').nth(1).boundingBox();
        const tableBox = await table.boundingBox();
        expect(tokens!.y).toBeGreaterThanOrEqual(name!.y + name!.height);
        expect(tokens!.width).toBeGreaterThanOrEqual(tableBox!.width - 26);
        expect((await row.boundingBox())!.height).toBeLessThan(120);
        expect(await row.locator('td').first().evaluate(el => getComputedStyle(el).whiteSpace)).toBe('nowrap');
        await expect(row).toContainText('· USD $4.25');
        await expect(first).toContainText('· at least USD $4.25, some usage has no price');
        await expect(first.locator('[title]')).toHaveAttribute('title', /Some usage has no price/);
        const unknownRow = table.locator('tbody tr').nth(2);
        await expect(unknownRow).toContainText('auto');
        await expect(unknownRow).toContainText('· no price known');
        await expect(unknownRow.locator('[title]').last()).toHaveAttribute('title', /Displayed USD: no price known/);
        await expect(table.locator('tfoot tr').first()).toContainText('· at least USD $8.50, some usage has no price');
        for (const cell of await table.locator('tbody td:last-child, tfoot td:last-child').all()) {
            expect(await cell.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
        const scroll = view.getByTestId('turn-performance-scroll');
        await expect(scroll.locator('tbody')).toContainText('27.4');
        expect(await scroll.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
        await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        expect(await scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        for (const target of [view, view.locator(':scope > div').last(), page.locator('#admin-dialog'), page.locator('html')]) {
            expect(await target.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(table.locator('thead')).toBeVisible();
        expect(await table.evaluate(el => getComputedStyle(el).display)).toBe('table');
        expect(await row.evaluate(el => getComputedStyle(el).display)).toBe('table-row');
        expect(await table.locator('[data-testid="usage-date-header"]').evaluate(el => (el as HTMLElement).style.width)).toBe('110px');
        expect(await table.locator('thead th').nth(1).evaluate(el => (el as HTMLElement).style.width)).toBe('200px');
        expect(await table.locator('td').allTextContents()).toEqual(texts);
    });

    // ----------------------------------------------------------------
    // TC4: Preview Wipe
    // ----------------------------------------------------------------

    test('8.5 preview shows data summary', async ({ page, serverUrl }) => {
        // Seed data
        await seedProcess(serverUrl, 'admin-preview-1', { status: 'completed' });
        await seedProcess(serverUrl, 'admin-preview-2', { status: 'running' });

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Preview area is not rendered initially (React conditional)
        await expect(page.locator('#admin-wipe-preview')).toHaveCount(0);

        // Click preview button
        await page.click('#admin-preview-wipe');

        // Preview should become visible with content
        await expect(page.locator('#admin-wipe-preview')).toBeVisible({ timeout: 5000 });
        // Preview should contain WipeResult data (JSON or formatted lines)
        await expect(page.locator('#admin-wipe-preview')).not.toHaveText('Loading preview…', {
            timeout: 5000,
        });
        const previewText = await page.locator('#admin-wipe-preview').textContent();
        expect(previewText).toBeTruthy();
        // Should contain process-related data (either field name from WipeResult)
        expect(previewText!.length).toBeGreaterThan(5);
    });

    test('8.6 preview has no include-wikis option and sends no wiki flag', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'admin-preview-nowiki-1');

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        await expect(page.locator('#admin-include-wikis')).toHaveCount(0);

        const apiPromise = page.waitForRequest(req => req.url().includes('/rpc/coc.v1.ServerService/GetServer') && !!req.postData()?.includes('dataStats'));
        await page.click('#admin-preview-wipe');
        const req = await apiPromise;
        expect(req.url()).not.toContain('includeWikis');

        await expect(page.locator('#admin-wipe-preview')).toBeVisible({ timeout: 5000 });
    });
    // ----------------------------------------------------------------
    // TC5: Wipe Data — Cancel
    // ----------------------------------------------------------------

    test('8.7 wipe data dismissed on cancel', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'admin-wipe-cancel-1', { status: 'completed' });

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');
        await expect(page.locator('#admin-wipe-btn')).toBeVisible({ timeout: 5000 });

        // Click "Wipe Data" to get token (two-step flow)
        await page.click('#admin-wipe-btn');

        // "Confirm Wipe" and "Cancel" buttons should appear
        await expect(page.locator('#admin-wipe-cancel')).toBeVisible({ timeout: 5000 });

        // Click cancel
        await page.click('#admin-wipe-cancel');

        // Status should show "Cancelled."
        await expect(page.locator('#admin-wipe-status')).toContainText('Cancelled', { timeout: 5000 });

        // Data should still exist — verify via API
        const res = await request(`${serverUrl}/api/processes/admin-wipe-cancel-1`);
        expect(res.status).toBe(200);
    });

    // ----------------------------------------------------------------
    // TC6: Wipe Data — Confirm
    // ----------------------------------------------------------------

    test('8.8 wipe data removes all processes when confirmed', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'admin-wipe-ok-1', { status: 'completed' });
        await seedProcess(serverUrl, 'admin-wipe-ok-2', { status: 'running' });

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Click "Wipe Data" to get token (two-step flow)
        await page.click('#admin-wipe-btn');

        // "Confirm Wipe" button should appear
        await expect(page.locator('#admin-wipe-confirm')).toBeVisible({ timeout: 5000 });

        // Click confirm
        await page.click('#admin-wipe-confirm');

        // Status should show success
        await expect(page.locator('#admin-wipe-status')).toContainText('wiped successfully', { timeout: 10000 });

        // Verify data is actually wiped via API
        const res = await request(`${serverUrl}/api/processes`);
        const data = JSON.parse(res.body);
        const processes = data.processes ?? data;
        expect(Array.isArray(processes) ? processes.length : 0).toBe(0);
    });

    // ----------------------------------------------------------------
    // TC9: Export Button
    // ----------------------------------------------------------------

    test('8.11 export button triggers download', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'export-ui-1', { status: 'completed' });
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Intercept download
        const downloadPromise = page.waitForEvent('download');
        await page.click('#admin-export-btn');
        const download = await downloadPromise;

        expect(download.suggestedFilename()).toMatch(/^coc-export-.*\.json$/);

        // Status should show success
        await expect(page.locator('#admin-export-status')).toContainText('Exported successfully', { timeout: 5000 });
    });

    test('8.12 export shows error on network failure', async ({ page, serverUrl }) => {
        await page.goto(serverUrl);

        // Intercept export API to return error
        await page.route('**/api/admin/export', route =>
            route.fulfill({
                status: 500,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'Internal Server Error' }),
            }),
        );

        await page.click('#admin-toggle');
        await expect(page.locator('#view-admin')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('#admin-page-content')).not.toBeEmpty({ timeout: 5000 });

        await page.click('[data-testid="admin-tab-data"]');
        await page.click('#admin-export-btn');
        await expect(page.locator('#admin-export-status')).toContainText('Export failed', { timeout: 5000 });
    });

    // ----------------------------------------------------------------
    // TC11: Import — Preview
    // ----------------------------------------------------------------

    test('8.14 import preview shows counts', async ({ page, serverUrl }) => {
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Create a valid export payload file
        const exportPayload = {
            version: 1,
            exportedAt: new Date().toISOString(),
            metadata: { processCount: 2, workspaceCount: 1, queueFileCount: 0 },
            processes: [
                { id: 'p1', promptPreview: 'test', fullPrompt: 'test', status: 'completed', startTime: new Date().toISOString(), type: 'clarification' },
                { id: 'p2', promptPreview: 'test2', fullPrompt: 'test2', status: 'running', startTime: new Date().toISOString(), type: 'clarification' },
            ],
            workspaces: [{ id: 'ws1', name: 'WS1', rootPath: '/tmp/ws1' }],
            queueHistory: [],
            preferences: {},
        };

        // Use file chooser to set the file
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.click('#admin-import-file');
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'test-export.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(exportPayload)),
        });

        // Click preview
        await page.click('#admin-import-preview-btn');

        // Preview should become visible with counts
        await expect(page.locator('#admin-import-preview')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('#admin-import-preview')).not.toContainText('Loading preview…', { timeout: 5000 });

        const previewText = await page.locator('#admin-import-preview').textContent();
        expect(previewText).toContain('Processes: 2');
        expect(previewText).toContain('Workspaces: 1');

        await expect(page.locator('#admin-import-status')).toContainText('Preview loaded', { timeout: 5000 });
    });

    test('8.15 import preview shows error for no file selected', async ({ page, serverUrl }) => {
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        await page.click('#admin-import-preview-btn');
        await expect(page.locator('#admin-import-status')).toContainText('select a JSON file', { timeout: 5000 });
    });

    // ----------------------------------------------------------------
    // TC12: Import — Replace with Confirmation
    // ----------------------------------------------------------------

    test('8.16 import replace executes', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'existing-1', { status: 'completed' });
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        const exportPayload = {
            version: 1,
            exportedAt: new Date().toISOString(),
            metadata: { processCount: 1, workspaceCount: 0, queueFileCount: 0 },
            processes: [
                { id: 'imported-1', promptPreview: 'imported', fullPrompt: 'imported full', status: 'completed', startTime: new Date().toISOString(), type: 'clarification' },
            ],
            workspaces: [],
            queueHistory: [],
            preferences: {},
        };

        // Select file
        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.click('#admin-import-file');
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'test-import.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(exportPayload)),
        });

        // Ensure replace is selected (default)
        await page.click('[data-testid="import-mode-replace"]');

        await page.click('#admin-import-btn');

        // Status should show success
        await expect(page.locator('#admin-import-status')).toContainText('Import complete', { timeout: 10000 });

        // Verify data via API
        const res = await request(`${serverUrl}/api/processes`);
        const data = JSON.parse(res.body);
        const processes = data.processes ?? data;
        const ids = processes.map((p: any) => p.id);
        expect(ids).toContain('imported-1');
    });

    // ----------------------------------------------------------------
    // TC13: Import — Merge with Confirmation
    // ----------------------------------------------------------------

    test('8.17 import merge executes', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'existing-merge-1', { status: 'completed' });
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        const exportPayload = {
            version: 1,
            exportedAt: new Date().toISOString(),
            metadata: { processCount: 1, workspaceCount: 0, queueFileCount: 0 },
            processes: [
                { id: 'merged-1', promptPreview: 'merged', fullPrompt: 'merged full', status: 'completed', startTime: new Date().toISOString(), type: 'clarification' },
            ],
            workspaces: [],
            queueHistory: [],
            preferences: {},
        };

        const fileChooserPromise = page.waitForEvent('filechooser');
        await page.click('#admin-import-file');
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles({
            name: 'test-merge.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(exportPayload)),
        });

        await page.click('[data-testid="import-mode-merge"]');

        await page.click('#admin-import-btn');

        await expect(page.locator('#admin-import-status')).toContainText('Import complete', { timeout: 10000 });
    });

    // ----------------------------------------------------------------
    // TC15: Import — Mode Radio Buttons
    // ----------------------------------------------------------------

    test('8.19 import mode radios are present and default to replace', async ({ page, serverUrl }) => {
        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        const replaceBtn = page.locator('[data-testid="import-mode-replace"]');
        const mergeBtn = page.locator('[data-testid="import-mode-merge"]');

        await expect(replaceBtn).toBeVisible();
        await expect(mergeBtn).toBeVisible();
        // The AdminSeg uses aria-pressed to indicate the active option.
        expect(await replaceBtn.getAttribute('aria-pressed')).toBe('true');
        expect(await mergeBtn.getAttribute('aria-pressed')).toBe('false');
    });

    // ----------------------------------------------------------------
    // TC16: Wipe is one ServerService.WipeData call
    // ----------------------------------------------------------------

    test('8.20 wipe calls ServerService.WipeData with no wiki flag', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'admin-wipe-nowiki-1', { status: 'completed' });

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Click Wipe Data to ask for confirmation
        await page.click('#admin-wipe-btn');
        await expect(page.locator('#admin-wipe-confirm')).toBeVisible({ timeout: 5000 });

        const deletePromise = page.waitForRequest(req =>
            req.method() === 'POST' && req.url().includes('/rpc/coc.v1.ServerService/WipeData'),
        );

        await page.click('#admin-wipe-confirm');

        const deleteReq = await deletePromise;
        expect(deleteReq.postData() ?? '').not.toContain('includeWikis');

        // Wipe should succeed
        await expect(page.locator('#admin-wipe-status')).toContainText('wiped successfully', { timeout: 10000 });
    });
    // ----------------------------------------------------------------
    // TC17: Stats API re-called after wipe
    // ----------------------------------------------------------------

    test('8.21 stats API is called after wipe completes', async ({ page, serverUrl }) => {
        await seedProcess(serverUrl, 'admin-stats-wipe-1', { status: 'completed' });

        await navigateToAdmin(page, serverUrl);
        await page.click('[data-testid="admin-tab-data"]');

        // Wait for wipe button to be ready
        await expect(page.locator('#admin-wipe-btn')).toBeVisible({ timeout: 5000 });

        // Perform wipe
        await page.click('#admin-wipe-btn');
        await expect(page.locator('#admin-wipe-confirm')).toBeVisible({ timeout: 5000 });

        // Intercept the stats re-load that happens after wipe
        const statsReloadPromise = page.waitForRequest(req =>
            req.url().includes('/rpc/coc.v1.ServerService/GetServer') && !!req.postData()?.includes('dataStats'),
        );

        await page.click('#admin-wipe-confirm');
        await expect(page.locator('#admin-wipe-status')).toContainText('wiped successfully', { timeout: 10000 });

        // Stats API should have been called again (loadStats() is called after wipe)
        await statsReloadPromise;
    });
});
