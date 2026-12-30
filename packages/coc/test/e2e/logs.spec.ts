/**
 * Tests the Logs tab: rendering, level filtering, search and clearing
 * (`logs-navigation.spec.ts` opens it). A stand-in answers the log stream with
 * the lines of the test; `rust-front-logs` has the server's own stream.
 */

import * as http from 'http';
import type { AddressInfo } from 'net';
import type { Page } from '@playwright/test';
import { test as base, expect } from './fixtures/server-fixture';

type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

interface FakeEntry { level?: LogLevel; msg: string; component?: string; fields?: Record<string, unknown> }

const test = base.extend<{ showLog(entries: FakeEntry[]): Promise<void> }>({
    /** The log is these lines, and no line follows: the stream stays open. */
    showLog: async ({ page }, use) => {
        let body: Buffer;
        const server = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/connect+json' });
            res.write(body);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        await use(async entries => {
            const json = Buffer.from(JSON.stringify({ entries: entries.map(({ level = 'info', msg, component, fields }) => ({
                time: new Date().toISOString(), level: `LOG_LEVEL_${level.toUpperCase()}`, message: msg, component, fields,
            })) }));
            const head = Buffer.alloc(5);
            head.writeUInt32BE(json.length, 1);
            body = Buffer.concat([head, json]);
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
            await page.route('**/rpc/coc.v1.ServerService/WatchLogs', route => route.continue({ url }));
        });
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    },
});

function logRows(page: Page, level?: LogLevel) {
    return page.locator(`[data-testid="log-row"]${level ? `[data-level="${level}"]` : ''}`);
}

// ── Empty state ────────────────────────────────────────────────────────────

test.describe('Logs view — empty state', () => {
    test('shows empty state when no entry matches', async ({ page, serverUrl }) => {
        await page.goto(serverUrl + '/#logs');

        // coc-server's own lines, of its start.
        await expect(page.locator('[data-testid="log-row"]').first()).toBeVisible({ timeout: 8000 });
        await page.locator('[data-testid="log-search"]').fill('in no line');
        await expect(page.locator('[data-testid="log-empty-state"]')).toBeVisible({ timeout: 5000 });
    });
});

// ── Log rendering ──────────────────────────────────────────────────────────

test.describe('Logs view — rendering fake log data', () => {
    test('uses full-width messages and normal detail padding at 375px, preserving wide rows', async ({ page, serverUrl, showLog }) => {
        await page.setViewportSize({ width: 375, height: 812 });
        await showLog([{
            msg: 'Request completed with a message that should use the full phone width rather than a narrow strip.',
            component: 'http-server-with-a-long-name',
            fields: {
                method: 'GET', path: '/api/logs', status: 200, durationMs: 12,
                resource: 'resource-'.repeat(30), id: 'request-1',
                reason: 'detail-'.repeat(50),
            },
        }, { msg: 'A message without a component' }]);
        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page)).toHaveCount(2);
        const row = logRows(page).first();
        await row.getByTestId('log-expand-toggle').click();

        const measure = () => row.evaluate(el => {
            const rect = (testId: string) => el.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.getBoundingClientRect();
            const rowRect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const time = rect('log-time');
            const level = rect('log-level');
            const component = rect('log-component');
            const message = rect('log-message');
            const details = el.nextElementSibling as HTMLElement;
            const detailsStyle = getComputedStyle(details);
            return {
                contentWidth: rowRect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                messageWidth: message.width,
                messageLeft: message.left - rowRect.left,
                metadataTops: [time.top, level.top, component.top],
                metadataBottom: Math.max(time.bottom, level.bottom, component.bottom),
                metadataWidths: [time.width, level.width, component.width],
                messageTop: message.top,
                fieldTop: rect('log-field-method').top,
                messageBottom: message.bottom,
                detailPadding: [parseFloat(detailsStyle.paddingLeft), parseFloat(detailsStyle.paddingRight)],
                detailContentWidth: details.clientWidth - parseFloat(detailsStyle.paddingLeft) - parseFloat(detailsStyle.paddingRight),
                overflows: [el.scrollWidth > el.clientWidth, details.scrollWidth > details.clientWidth],
            };
        });

        const phone = await measure();
        expect(phone.metadataWidths).toEqual([90, 44, 80]);
        expect(Math.max(...phone.metadataTops) - Math.min(...phone.metadataTops)).toBeLessThanOrEqual(1);
        expect(phone.messageTop).toBeGreaterThanOrEqual(phone.metadataBottom);
        expect(phone.messageWidth).toBeGreaterThan(300);
        expect(Math.abs(phone.messageWidth - phone.contentWidth)).toBeLessThanOrEqual(1);
        expect(phone.messageLeft).toBe(12);
        expect(phone.fieldTop).toBeGreaterThanOrEqual(phone.messageBottom);
        expect(phone.detailPadding).toEqual([12, 12]);
        expect(phone.detailContentWidth).toBeGreaterThan(300);
        expect(phone.overflows).toEqual([false, false]);
        const plainMessage = await logRows(page).nth(1).getByTestId('log-message').boundingBox();
        expect(plainMessage!.width).toBeGreaterThan(300);

        await page.setViewportSize({ width: 1440, height: 900 });
        const wide = await measure();
        expect(wide.metadataWidths).toEqual([90, 44, 80]);
        expect(wide.messageTop).toBe(wide.metadataTops[0]);
        expect(wide.messageLeft).toBe(250);
        expect(wide.detailPadding).toEqual([130, 130]);
    });

    test('history entries are rendered in the log list', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'info', msg: 'Server started successfully', component: 'http' },
            { level: 'warn', msg: 'Queue depth is high', component: 'queue' },
            { level: 'error', msg: 'Token limit exceeded', component: 'ai-service' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(page.locator('[data-testid="logs-view"]')).toBeVisible({ timeout: 8000 });

        // Wait for SSE history event to populate
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });

        const rows = logRows(page);
        await expect(rows).toHaveCount(3, { timeout: 5000 });
    });

    test('log entries show level badge', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'error', msg: 'Critical failure' },
        ]);

        await page.goto(serverUrl + '/#logs');

        // Wait for log rows
        await expect(logRows(page, 'error')).toBeVisible({ timeout: 8000 });
        await expect(logRows(page, 'error')).toContainText('error');
        await expect(logRows(page, 'error')).toContainText('Critical failure');
    });

    test('each level badge has correct data-level attribute', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'debug', msg: 'Debug entry' },
            { level: 'info', msg: 'Info entry' },
            { level: 'warn', msg: 'Warn entry' },
        ]);

        await page.goto(serverUrl + '/#logs');

        await expect(logRows(page, 'debug')).toBeVisible({ timeout: 8000 });
        await expect(logRows(page, 'info')).toBeVisible({ timeout: 5000 });
        await expect(logRows(page, 'warn')).toBeVisible({ timeout: 5000 });
    });
});

// ── Level filter ───────────────────────────────────────────────────────────

test.describe('Logs view — level filter', () => {
    test('filter button "Warn+" hides debug and info entries', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'debug', msg: 'Debug message' },
            { level: 'info', msg: 'Info message' },
            { level: 'warn', msg: 'Warn message' },
            { level: 'error', msg: 'Error message' },
        ]);

        await page.goto(serverUrl + '/#logs');

        // Wait for rows
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });
        await expect(logRows(page)).toHaveCount(4, { timeout: 5000 });

        // Click Warn+ filter
        await page.locator('[data-testid="level-filter-warn"]').click();

        // Only warn and error should be visible
        await expect(logRows(page)).toHaveCount(2, { timeout: 5000 });
        await expect(logRows(page, 'warn')).toBeVisible();
        await expect(logRows(page, 'error')).toBeVisible();
        await expect(logRows(page, 'debug')).not.toBeVisible();
        await expect(logRows(page, 'info')).not.toBeVisible();
    });

    test('filter button "Error+" shows only error entries', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'info', msg: 'Normal info' },
            { level: 'error', msg: 'Something broke' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });

        await page.locator('[data-testid="level-filter-error"]').click();

        await expect(logRows(page)).toHaveCount(1, { timeout: 5000 });
        await expect(logRows(page).first()).toContainText('Something broke');
    });

    test('"All" filter resets to show all entries', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { level: 'debug', msg: 'Debug log' },
            { level: 'error', msg: 'Error log' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });

        // Apply error filter first
        await page.locator('[data-testid="level-filter-error"]').click();
        await expect(logRows(page)).toHaveCount(1, { timeout: 5000 });

        // Reset with All
        await page.locator('[data-testid="level-filter-all"]').click();
        await expect(logRows(page)).toHaveCount(2, { timeout: 5000 });
    });
});

// ── Search ─────────────────────────────────────────────────────────────────

test.describe('Logs view — free-text search', () => {
    test('typing in search box filters log entries', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { msg: 'Token limit exceeded for model GPT-4' },
            { msg: 'Handling incoming HTTP request' },
            { msg: 'Token refresh completed' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });
        await expect(logRows(page)).toHaveCount(3, { timeout: 5000 });

        // Search for "token"
        await page.locator('[data-testid="log-search"]').fill('token');

        // Only the two "token" entries should remain
        await expect(logRows(page)).toHaveCount(2, { timeout: 5000 });
    });

    test('clearing search shows all entries again', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { msg: 'Alpha entry' },
            { msg: 'Beta entry' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });

        await page.locator('[data-testid="log-search"]').fill('alpha');
        await expect(logRows(page)).toHaveCount(1, { timeout: 5000 });

        await page.locator('[data-testid="log-search"]').clear();
        await expect(logRows(page)).toHaveCount(2, { timeout: 5000 });
    });
});

// ── Pause / Resume ─────────────────────────────────────────────────────────

test.describe('Logs view — pause / resume', () => {
    test('clicking Resume restores live label', async ({ page, serverUrl }) => {
        await page.goto(serverUrl + '/#logs');

        const pauseBtn = page.locator('[data-testid="pause-btn"]');
        await pauseBtn.click();
        await expect(pauseBtn).toContainText('Resume');
        await pauseBtn.click();
        await expect(pauseBtn).toContainText('Pause');
    });
});

// ── Clear ──────────────────────────────────────────────────────────────────

test.describe('Logs view — clear button', () => {
    test('clicking Clear removes all displayed log entries', async ({ page, serverUrl, showLog }) => {
        await showLog([
            { msg: 'Entry to clear A' },
            { msg: 'Entry to clear B' },
        ]);

        await page.goto(serverUrl + '/#logs');
        await expect(logRows(page).first()).toBeVisible({ timeout: 8000 });
        await expect(logRows(page)).toHaveCount(2, { timeout: 5000 });

        await page.locator('[data-testid="clear-btn"]').click();

        await expect(page.locator('[data-testid="log-empty-state"]')).toBeVisible({ timeout: 5000 });
        await expect(logRows(page)).toHaveCount(0);
    });
});
