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
                import React, { useState } from 'react';
                import { createRoot } from 'react-dom/client';
                import { ConversationTurnBubble } from '../coc-dashboard/src/react/features/chat/conversation/ConversationTurnBubble';
                import { usePhoneSwipe } from '../coc-dashboard/src/react/hooks/ui/usePhoneSwipe';
                function Fixture() {
                    const [quote, setQuote] = useState('');
                    const [page, setPage] = useState('');
                    const swipe = usePhoneSwipe({ onSwipeLeft: () => setPage('threads'), onSwipeRight: () => setPage('back') });
                    return <main {...swipe}>
                        <ConversationTurnBubble turn={{ role: 'assistant', content: 'A response worth quoting.', timestamp: '2026-10-11T14:25:00Z', timeline: [] }}
                            onReplyToSelection={text => setQuote(text)} />
                        <div data-testid="composer-reply-quote">{quote}</div>
                        <div data-testid="page-action">{page}</div>
                    </main>;
                }
                createRoot(document.getElementById('fixture')).render(<Fixture />);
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

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

async function openPhoneFixture(page: import('@playwright/test').Page) {
    await page.route('http://phone-reply.test/**', route => route.fulfill(
        new URL(route.request().url()).pathname === '/'
            ? { contentType: 'text/html', body: '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><main id="fixture"></main></body></html>' }
            : { json: {} },
    ));
    await page.goto('http://phone-reply.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
}

async function swipe(page: import('@playwright/test').Page, from: number, to: number) {
    return page.locator('.chat-message').evaluate((row, points) => {
        const dispatch = (name: string, x: number) => {
            const event = new Event(name, { bubbles: true, cancelable: true });
            const touch = { identifier: 1, target: row, clientX: x, clientY: 300 };
            Object.defineProperties(event, {
                touches: { value: name === 'touchend' ? [] : [touch] },
                changedTouches: { value: [touch] },
            });
            row.dispatchEvent(event);
        };
        dispatch('touchstart', points.from);
        dispatch('touchmove', points.to);
        const moved = {
            transform: row.style.transform,
            replyIndicatorOpacity: row.querySelector<HTMLElement>('[data-reply-swipe-indicator]')?.style.opacity,
        };
        dispatch('touchend', points.to);
        return moved;
    }, { from, to });
}

test('a moderate right swipe quotes the message without leaving the chat', async ({ page }, testInfo) => {
    await openPhoneFixture(page);
    const moved = await swipe(page, 100, 180);

    expect(moved.transform).toContain('translateX');
    expect(moved.replyIndicatorOpacity).toBe('1');
    await expect(page.getByTestId('composer-reply-quote')).toHaveText('A response worth quoting.');
    await expect(page.getByTestId('page-action')).toBeEmpty();
    await page.screenshot({ path: testInfo.outputPath('phone-swipe-reply.png') });
});

test('a long right swipe and a left swipe still navigate pages', async ({ page }) => {
    await openPhoneFixture(page);
    const moved = await swipe(page, 100, 280);
    expect(moved.transform).toBe('');
    expect(moved.replyIndicatorOpacity).toBe('0');
    await expect(page.getByTestId('composer-reply-quote')).toBeEmpty();
    await expect(page.getByTestId('page-action')).toHaveText('back');

    await page.reload();
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await swipe(page, 300, 150);
    await expect(page.getByTestId('page-action')).toHaveText('threads');
});
