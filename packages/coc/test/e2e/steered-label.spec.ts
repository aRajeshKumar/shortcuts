import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

let script: string;
let css: string;
test.beforeAll(async () => {
    css = await readFile(path.resolve('../coc-dashboard/dist/bundle.css'), 'utf8');
    const result = await build({
        stdin: {
            resolveDir: process.cwd(), loader: 'tsx', contents: `
                import React from 'react';
                import { createRoot } from 'react-dom/client';
                import { ConversationTurnBubble } from '../coc-dashboard/src/react/features/chat/conversation/ConversationTurnBubble';
                import { QueuedFollowUps } from '../coc-dashboard/src/react/features/chat/QueuedBubble';
                const turn = { role: 'user', content: 'Please check the attached screenshot and keep the message content intact.', timestamp: '2026-01-15T10:00:00Z', timeline: [] };
                createRoot(document.getElementById('fixture')).render(<>
                    <ConversationTurnBubble turn={{ ...turn, steered: true, images: ['data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#57606a"/></svg>')] }} />
                    <ConversationTurnBubble turn={{ ...turn, content: 'A normal message' }} />
                    <QueuedFollowUps queue={[{ id: 'queued', content: 'A queued follow-up', status: 'queued' }]} />
                </>);
            `,
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
        conditions: ['production'], loader: { '.css': 'empty', '.ttf': 'dataurl' },
        alias: {
            '@spa/features': '../coc-dashboard/src/react/features',
            '@spa/ui': '../coc-dashboard/src/react/ui',
            '@spa/shared': '../coc-dashboard/src/react/shared',
            '@plusplusoneplusplus/coc-api': '../coc-api/src/index.ts',
        },
    });
    script = result.outputFiles[0].text;
});

test('steered messages have no label and queued delivery remains visible', async ({ page }, testInfo) => {
    await page.route('http://steered.test/**', route => route.fulfill(
        new URL(route.request().url()).pathname === '/'
            ? { contentType: 'text/html', body: '<html><body style="margin:0"><main id="fixture" class="p-4 bg-white dark:bg-page-dark"></main></body></html>' }
            : { json: {} },
    ));
    await page.goto('http://steered.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await expect(page.getByTestId('steered-label')).toHaveCount(0);
    await expect(page.getByTestId('queued-label')).toHaveText('Queued · 1');
    await expect(page.getByTestId('user-plain-text').first()).toHaveText('Please check the attached screenshot and keep the message content intact.');
    await expect(page.getByTestId('image-gallery').locator('img')).toBeVisible();

    for (const width of [375, 1440]) {
        await page.setViewportSize({ width, height: 700 });
        for (const dark of [false, true]) {
            await page.locator('html').evaluate((el, enabled) => el.classList.toggle('dark', enabled), dark);
            const metrics = await page.getByTestId('user-plain-text').first().evaluate(el => {
                const card = el.closest('.turn-bubble')!;
                return {
                    overflow: document.documentElement.scrollWidth - innerWidth,
                    cardOverflow: card.scrollWidth - card.clientWidth,
                };
            });
            expect(metrics.overflow).toBeLessThanOrEqual(0);
            expect(metrics.cardOverflow).toBeLessThanOrEqual(0);
            await page.screenshot({ path: testInfo.outputPath(`steered-${width}-${dark ? 'dark' : 'light'}.png`) });
        }
    }
});
