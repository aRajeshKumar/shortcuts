/**
 * Chat pages at phone width (375×812, touch) — real-browser layout checks.
 *
 * jsdom has no layout, so these cover what unit tests cannot:
 *   1. Projects look: the sidebar becomes a drawer behind a menu button (a
 *      repo is reached through its Repos section), so a thread gets the full
 *      width; the composer stays on screen (the thread
 *      pane is height-constrained, not pushed below the fold).
 *   2. Classic look: chat header buttons are finger-sized on touch, a chat
 *      table keeps short header words whole, and nothing scrolls the page
 *      sideways.
 *
 * The server runs from `dist/`, so rebuild the client before this spec after
 * changing dashboard code.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test, expect, safeRmSync } from '../fixtures/server-fixture';
import { request, seedQueueTask, seedWorkspace, updateServerSettings } from '../fixtures/seed';
import type { Page } from '@playwright/test';
import { MOBILE } from './viewports';

test.use({ viewport: MOBILE, hasTouch: true, isMobile: true });

const ANSWER = [
    'Summary of the findings.',
    '',
    '| Resource | Location | Notes |',
    '| --- | --- | --- |',
    '| docs | /var/lib/service/a/deeply/nested/directory/structure/config.yaml | plain words that wrap normally |',
].join('\n');

async function seedCompletedChat(serverUrl: string, mockAI: any, prefix: string) {
    mockAI.mockSendMessage.mockResolvedValue({ success: true, response: ANSWER, sessionId: 's1' });
    const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-mchat-${prefix}-`));
    const wsId = `${prefix}-${Date.now().toString(36)}`;
    await seedWorkspace(serverUrl, wsId, `${prefix}-repo`, rootPath);
    const task = await seedQueueTask(serverUrl, {
        type: 'chat',
        repoId: wsId,
        payload: { workspaceId: wsId, prompt: 'Explain the flaky test' },
    });
    const processId = `queue_${task.id as string}`;
    await expect.poll(async () => {
        const res = await request(`${serverUrl}/api/processes/${processId}`);
        if (res.status !== 200) return 'missing';
        const json = JSON.parse(res.body);
        return (json.process ?? json).status;
    }, { timeout: 15_000 }).toBe('completed');
    return { wsId, processId, cleanup: () => safeRmSync(rootPath) };
}

async function expectNoSidewaysScroll(page: Page) {
    const widths = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: window.innerWidth }));
    expect(widths.doc).toBeLessThanOrEqual(widths.vw);
}

test.describe('Mobile chat layout', () => {
    test('projects look: sidebar is a drawer and the thread composer stays on screen', async ({ page, serverUrl, mockAI }, testInfo) => {
        const { wsId, processId, cleanup } = await seedCompletedChat(serverUrl, mockAI, 'mproj');
        try {
            const res = await updateServerSettings(serverUrl, { 'features.projectsShell': true });
            expect(res.status).toBe(200);

            await page.goto(`${serverUrl}/#projects`);
            await expect(page.getByTestId('projects-shell')).toBeVisible({ timeout: 10_000 });
            await expect(page.getByTestId('projects-sidebar')).toHaveCount(0);

            // Single repos live in the drawer's collapsed Repos section.
            const menu = page.getByTestId('projects-menu-btn');
            await expect(menu).toBeVisible();
            await menu.tap();
            const drawer = page.getByTestId('projects-sidebar-drawer');
            await expect(drawer).toBeVisible();
            await drawer.getByTestId('projects-repos-toggle').tap();
            const repoRow = drawer.locator(`[data-testid="projects-repo-row"][href*="${encodeURIComponent(wsId)}"]`);
            await expect(repoRow).toBeVisible({ timeout: 10_000 });
            await repoRow.tap();
            await expect(drawer).toHaveCount(0);

            // The repo's landing page lists its chats.
            const chatRow = page.getByTestId('projects-landing-chat').first();
            await expect(chatRow).toBeVisible({ timeout: 10_000 });
            await chatRow.tap();

            // The thread takes the full width.
            await expect(page).toHaveURL(new RegExp(`chats/${processId}`));
            const detail = page.getByTestId('activity-chat-detail');
            await expect(detail).toBeVisible({ timeout: 10_000 });
            const box = await detail.boundingBox();
            expect(box!.width).toBeGreaterThanOrEqual(MOBILE.width - 1);

            // The composer's send button is inside the viewport, not below it.
            const send = page.getByTestId('activity-chat-send-btn');
            await expect(send).toBeVisible();
            const sendBox = await send.boundingBox();
            expect(sendBox!.y + sendBox!.height).toBeLessThanOrEqual(MOBILE.height);
            await expectNoSidewaysScroll(page);

            // The resource panel and chat follow a real touch drag, then settle open and closed.
            const touch = await page.context().newCDPSession(page);
            const sendTouch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) => touch.send('Input.dispatchTouchEvent', {
                type, touchPoints: x === undefined ? [] : [{ x, y: 180 }],
            });
            await sendTouch('touchStart', 320);
            await sendTouch('touchMove', 220);
            const panel = page.getByTestId('projects-side-panel');
            await expect.poll(async () => (await panel.boundingBox())?.x).toBeCloseTo(275, 0);
            await page.screenshot({ path: testInfo.outputPath('phone-panel-drag.png') });
            await sendTouch('touchMove', 90);
            await sendTouch('touchEnd');
            await expect(panel).toBeVisible();
            await expect.poll(async () => (await panel.boundingBox())?.x).toBeCloseTo(0, 0);
            await sendTouch('touchStart', 80);
            await sendTouch('touchMove', 300);
            await sendTouch('touchEnd');
            await expect(panel).toBeHidden();
            await touch.detach();

            // Tapping the backdrop closes a reopened drawer.
            await menu.tap();
            await expect(drawer).toBeVisible();
            await page.getByTestId('projects-sidebar-backdrop').tap({ position: { x: MOBILE.width - 10, y: 10 } });
            await expect(drawer).toHaveCount(0);

            await page.setViewportSize({ width: 1280, height: 812 });
            await expect.poll(() => panel.evaluate(element => (element as HTMLElement).inert)).toBe(false);
            await expect.poll(() => panel.evaluate(element => (element as HTMLElement).style.transform)).toBe('');
            await page.getByRole('button', { name: 'Show right panel', exact: true }).click();
            await expect(panel).toBeVisible();
            const automation = panel.getByRole('tab', { name: 'Automation', exact: true });
            await automation.click();
            await expect(automation).toHaveAttribute('aria-selected', 'true');
        } finally {
            cleanup();
        }
    });

    test('classic look: touch-sized header buttons and readable chat tables', async ({ page, serverUrl, mockAI }) => {
        const { wsId, processId, cleanup } = await seedCompletedChat(serverUrl, mockAI, 'mclassic');
        try {
            await page.goto(`${serverUrl}/#repos/${encodeURIComponent(wsId)}/chats/${processId}`);
            await expect(page.getByTestId('activity-chat-detail')).toBeVisible({ timeout: 10_000 });

            const more = page.getByTestId('chat-header-overflow-btn').first();
            await expect(more).toBeVisible();
            const moreBox = await more.boundingBox();
            expect(moreBox!.width).toBeGreaterThanOrEqual(36);
            expect(moreBox!.height).toBeGreaterThanOrEqual(36);

            const header = page.locator('.chat-message-content .markdown-body th', { hasText: 'Resource' }).first();
            await expect(header).toBeVisible({ timeout: 10_000 });
            // One line: the word is not split a few letters per line.
            const lineHeight = await header.evaluate(el => parseFloat(getComputedStyle(el).lineHeight) || 20);
            const th = await header.evaluate(el => {
                const cs = getComputedStyle(el);
                return el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
            });
            expect(th).toBeLessThan(lineHeight * 1.5);
            await expectNoSidewaysScroll(page);
        } finally {
            cleanup();
        }
    });
});
