/**
 * Local addresses first load on this computer. The panel can then offer a page from the chat's
 * remote server, streamed into the panel, while new windows preview over the chat.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import type { Page } from '@playwright/test';
import { test, expect, safeRmSync } from './fixtures/server-fixture';
import { registerRemoteServer, startSecondaryServer } from './fixtures/secondary-server';
import { seedProcess, seedWorkspace, updateServerSettings } from './fixtures/seed';

const PAGE = `<!doctype html><title>Dev app</title>
<style>html{background:#fff} body{margin:0} #go,input,a{position:absolute;left:0;height:60px;width:200px;box-sizing:border-box} #go{top:0;background:#f00;border:0} input{top:80px} a{top:160px;background:#00f}</style>
<button id="go" onclick="this.style.background='#0f0';document.title='Clicked'"></button>
<input oninput="document.title='Typed '+this.value">
<a href="/popup" target="_blank"></a>`;
const SCROLL_COLORS = ['0ff', 'ff0', 'f0f', '0f0', '00f', 'f00'];
const SCROLL_PAGE = `<!doctype html><title>Scroll page 0</title>
<style>body{margin:0} div{height:200px}</style>
${Array.from({ length: 20 }, (_, i) => `<div style="background:#${SCROLL_COLORS[i % SCROLL_COLORS.length]}">Line ${i}</div>`).join('')}
<script>addEventListener('scroll', () => { document.title = 'Scroll page ' + scrollY; });</script>`;

// Compiled dist, like the server fixture.
const { findChromium } = require('@plusplusoneplusplus/coc-native') as { findChromium(): string };

const CHAT_SCROLLER = '[data-testid="activity-chat-conversation"]';

/** The color the stream shows at a point of the page. */
function streamedColor(page: Page, x: number, y: number): Promise<string> {
    return page.getByTestId('unified-right-panel')
        .getByTestId('server-browser-canvas')
        .locator('visible=true')
        .evaluate((node, point) => {
            const canvas = node as HTMLCanvasElement;
            const scale = canvas.width / canvas.clientWidth;
            const [r, g, b] = canvas.getContext('2d')!.getImageData(point.x * scale, point.y * scale, 1, 1).data;
            return [r, g, b].map(value => value > 200 ? 'f' : value < 55 ? '0' : '-').join('');
        }, { x, y });
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
    const html = page.locator('html');
    for (let attempt = 0; attempt < 3 && await html.getAttribute('data-theme') !== theme; attempt++) {
        await page.locator('#theme-toggle').click();
    }
    await expect(html).toHaveAttribute('data-theme', theme);
}

async function expectNewestMessageAbovePreview(page: Page): Promise<void> {
    await expect.poll(async () => {
        const [message, preview] = await Promise.all([
            page.locator(`${CHAT_SCROLLER} [data-turn-index]`).last().boundingBox(),
            page.getByTestId('page-preview').boundingBox(),
        ]);
        return message && preview ? Math.floor(preview.y - message.y - message.height) : -1;
    }).toBeGreaterThanOrEqual(0);
}

test.describe('Server browser', () => {
    // The wrapper that turns off Chromium's sandbox, which CI containers cannot run, is a shell script.
    test.skip(process.platform === 'win32', 'needs a shell wrapper');
    test.use({ deviceScaleFactor: 2 });

    test("streams the remote server's page into the panel and drives it", async ({ page, serverUrl }) => {
        test.setTimeout(90_000);
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-server-browser-'));
        const wrapper = path.join(tmpDir, 'chromium');
        fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${findChromium()}" --no-sandbox "$@"\n`, { mode: 0o755 });
        const previous = process.env.COC_BROWSER_PATH;
        process.env.COC_BROWSER_PATH = wrapper;
        const agents: string[] = [];
        const app = http.createServer((request, response) => {
            agents.push(request.headers['user-agent'] ?? '');
            response.setHeader('Content-Type', 'text/html');
            response.end(request.url === '/popup' ? '<title>Popup page</title>' : request.url === '/scroll' ? SCROLL_PAGE : PAGE);
        });
        await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
        const { port } = app.address() as AddressInfo;
        const remote = await startSecondaryServer();
        try {
            await seedWorkspace(remote.url, 'ws-remote', 'Remote repo', path.join(tmpDir, 'repo'));
            await seedProcess(remote.url, 'queue_remote-chat', { type: 'chat', status: 'completed', workspaceId: 'ws-remote', metadata: { type: 'chat', workspaceId: 'ws-remote', mode: 'autopilot' },
                conversationTurns: [
                    { role: 'user', content: 'Start the dev server', timestamp: new Date(), turnIndex: 0, timeline: [] },
                    {
                        role: 'assistant',
                        content: [
                            `It runs. [Open the app](http://localhost:${port}/)`,
                            ...Array.from({ length: 80 }, (_, index) => `Server log line ${index}.`),
                        ].join('\n\n'),
                        timestamp: new Date(),
                        turnIndex: 1,
                        timeline: [],
                    },
                ] });
            const set = await updateServerSettings(remote.url, { 'browserControl.enabled': true, 'browserControl.serverBrowserEnabled': true });
            expect(set.status, set.body).toBe(200);
            const { id } = await registerRemoteServer(serverUrl, 'Remote host', remote.url);

            await page.setViewportSize({ width: 1600, height: 900 });
            await page.goto(`${serverUrl}/#repos/${encodeURIComponent(`remote:${id}:ws-remote`)}/chats/queue_remote-chat`);
            await expect(page.getByText('It runs.')).toBeVisible({ timeout: 20_000 });
            const panel = page.getByTestId('unified-right-panel');
            if (await panel.getAttribute('data-open') !== 'true') await page.getByTestId('workspace-dock-toggle').first().click();
            await panel.getByTestId('unified-panel-open-menu').click();
            await page.getByTestId('unified-panel-open-browser').click();
            const address = panel.getByRole('combobox', { name: 'Address' }).or(panel.getByLabel('Address')).first();
            await address.fill(`localhost:${port}`);
            await address.press('Enter');

            const activeTab = panel.locator('[role="tab"][aria-selected="true"]');
            await expect(panel.getByTestId('browser-web-fallback')).toBeVisible();
            await expect(panel.getByTestId('server-preview-offer')).toBeVisible();
            const previewOffer = panel.getByRole('button', { name: 'Open a preview from Remote host' }).locator('visible=true');
            await expect(previewOffer).toHaveCount(1);
            await previewOffer.click();
            await expect(activeTab).toContainText('Dev app', { timeout: 20_000 });
            await expect(panel.getByTestId('remote-page-badge')).toContainText('Remote · Remote host');
            await expect.poll(() => streamedColor(page, 20, 20)).toBe('f00');
            expect(agents.length).toBeGreaterThan(0);

            const canvas = panel.getByTestId('server-browser-canvas').locator('visible=true');
            await expect(canvas).toHaveCount(1);
            await canvas.click({ position: { x: 20, y: 20 } });
            await expect.poll(() => streamedColor(page, 20, 20)).toBe('0f0');
            await expect(activeTab).toContainText('Clicked');

            await canvas.click({ position: { x: 20, y: 100 } });
            await page.keyboard.type('hi there');
            await page.keyboard.press('Backspace');
            await expect(activeTab).toContainText('Typed hi ther');
            if (process.env.COC_E2E_SHOT) await page.screenshot({ path: process.env.COC_E2E_SHOT });

            const chatScroller = page.locator(CHAT_SCROLLER);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(400);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBe(0);
            await chatScroller.hover();
            await page.mouse.wheel(0, -400);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeGreaterThan(200);
            const scrollTopBeforePreview = await chatScroller.evaluate(node => node.scrollTop);

            await canvas.click({ position: { x: 20, y: 180 } });
            const popupPreview = page.getByTestId('page-preview');
            await expect(popupPreview).toContainText('Popup page');
            await expect(activeTab).toContainText('Typed hi ther');
            await expect(page.getByTestId('page-preview-clearance')).toHaveCount(1);
            expect(await chatScroller.evaluate(node => node.scrollTop)).toBe(scrollTopBeforePreview);

            await page.getByTestId('scroll-to-bottom-btn').click();
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBe(0);
            await expectNewestMessageAbovePreview(page);

            await chatScroller.locator('[data-turn-index]').last().evaluate(node => {
                const followUp = document.createElement('div');
                followUp.style.height = '80px';
                followUp.setAttribute('data-testid', 'preview-follow-up');
                node.appendChild(followUp);
            });
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBe(0);
            await expectNewestMessageAbovePreview(page);

            const dockToggle = page.getByTestId('workspace-dock-toggle').first();
            const setPanelOpen = async (open: boolean) => {
                for (let attempt = 0; attempt < 2 && await panel.getAttribute('data-open') !== String(open); attempt++) {
                    await dockToggle.click();
                }
                await expect(panel).toHaveAttribute('data-open', String(open));
            };
            for (const theme of ['light', 'dark'] as const) {
                await page.setViewportSize({ width: 1600, height: 900 });
                await setTheme(page, theme);
                await setPanelOpen(true);
                await expectNewestMessageAbovePreview(page);

                await setPanelOpen(false);
                await expectNewestMessageAbovePreview(page);

                await page.setViewportSize({ width: 390, height: 844 });
                await expectNewestMessageAbovePreview(page);
            }
            await page.setViewportSize({ width: 1600, height: 900 });
            await expectNewestMessageAbovePreview(page);
            await popupPreview.getByRole('button', { name: 'Hide until the thread opens another page' }).click();
            await expect(popupPreview).toHaveCount(0);
            await expect(page.getByTestId('page-preview-clearance')).toHaveCount(0);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBe(0);

            await setPanelOpen(true);
            await canvas.click({ position: { x: 20, y: 180 } });
            await expect(popupPreview).toContainText('Popup page');
            await expect(page.getByTestId('page-preview-clearance')).toHaveCount(1);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBe(0);
            await page.evaluate(() => new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(400);
            await chatScroller.hover();
            await page.mouse.wheel(0, -400);
            await expect.poll(() => chatScroller.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeGreaterThan(200);
            const scrollTopBeforeHide = await chatScroller.evaluate(node => node.scrollTop);
            await popupPreview.getByRole('button', { name: 'Hide until the thread opens another page' }).click();
            await expect(popupPreview).toHaveCount(0);
            await expect(page.getByTestId('page-preview-clearance')).toHaveCount(0);
            expect(await chatScroller.evaluate(node => node.scrollTop)).toBe(scrollTopBeforeHide);

            // A chat link opens on the user's own computer; the remote page stays in the panel.
            const opened = page.context().waitForEvent('page');
            await page.getByRole('link', { name: 'Open the app' }).click();
            const local = await opened;
            await expect(local).toHaveURL(`http://localhost:${port}/`);
            await local.close();
            await expect(activeTab).toContainText('Typed hi ther');

            const visibleAddress = panel.getByLabel('Address').locator('visible=true');
            await expect(visibleAddress).toHaveCount(1);
            await visibleAddress.fill(`localhost:${port}/scroll`);
            await visibleAddress.press('Enter');
            await expect(activeTab).toContainText('Scroll page 0');
            await expect.poll(() => streamedColor(page, 20, 40)).toBe(SCROLL_COLORS[0]);
            const scrollPosition = async () => Number((await activeTab.innerText()).match(/Scroll page (\d+(?:\.\d+)?)/)![1]);
            await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).width / node.clientWidth)).toBeGreaterThan(1.8);
            await canvas.hover({ position: { x: 20, y: 20 } });
            for (let scroll = 0; scroll < 2; scroll++) {
                const before = await scrollPosition();
                await page.mouse.wheel(0, 600);
                await expect.poll(scrollPosition).toBeGreaterThan(before);
                await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).width / node.clientWidth)).toBeGreaterThan(1.8);
                await page.waitForTimeout(700);
                const band = Math.floor((await scrollPosition() + 40) / 200);
                await expect.poll(() => streamedColor(page, 20, 40)).toBe(SCROLL_COLORS[band % SCROLL_COLORS.length]);
            }

            // Outside pages open on this computer instead.
            await visibleAddress.fill('https://example.com/');
            await visibleAddress.press('Enter');
            await expect(panel.getByTestId('browser-web-fallback')).toBeVisible();
        } finally {
            await remote.cleanup();
            app.close();
            if (previous === undefined) delete process.env.COC_BROWSER_PATH;
            else process.env.COC_BROWSER_PATH = previous;
            safeRmSync(tmpDir);
        }
    });
});
