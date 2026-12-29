import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

let script: string;
let css: string;
const title = 'Research Copilot SDK computer use on Mac and Windows with a very long thread title';

test.beforeAll(async () => {
    css = await readFile(path.resolve('../coc-dashboard/dist/bundle.css'), 'utf8');
    const result = await build({
        stdin: {
            resolveDir: process.cwd(), loader: 'tsx', contents: `
                import React from 'react';
                import { createRoot } from 'react-dom/client';
                import { ProjectThreadBar } from '../coc-dashboard/src/react/features/projects-shell/ProjectView';
                import { ProjectsNavMenuContext } from '../coc-dashboard/src/react/features/projects-shell/ProjectsNavMenu';
                createRoot(document.getElementById('fixture')).render(
                    <ProjectsNavMenuContext.Provider value={{ open: false, inboxCount: 0, onOpen() {}, host: () => () => {} }}>
                        <ProjectThreadBar project={{ name: 'CoC', selectionId: 'group-p', workspaceId: 'group-p', kind: 'group', icon: 'code', color: 'blue' }}
                            title={${JSON.stringify(title)}} onBack={() => {}} onOpenPanel={() => {}} />
                    </ProjectsNavMenuContext.Provider>
                );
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

test('phone thread title fills the available space and stays within two lines', async ({ page }, testInfo) => {
    await page.route('http://phone-title.test/**', route => route.fulfill(
        new URL(route.request().url()).pathname === '/'
            ? { contentType: 'text/html', body: '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><main id="fixture"></main></body></html>' }
            : { json: {} },
    ));
    await page.goto('http://phone-title.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    const label = page.getByTestId('projects-thread-bar-title');
    await expect(label).toHaveText(title);
    await expect(label).toHaveAttribute('title', title);
    const metrics = await page.getByTestId('projects-thread-bar').evaluate(bar => {
        const label = bar.querySelector('[data-testid="projects-thread-bar-title"]')!;
        const back = bar.querySelector('[data-testid="projects-thread-bar-back"]')!;
        const panel = bar.querySelector('[data-testid="projects-narrow-panel-open"]')!;
        const box = label.getBoundingClientRect();
        return {
            width: box.width,
            available: panel.getBoundingClientRect().left - back.getBoundingClientRect().right,
            gap: parseFloat(getComputedStyle(bar).columnGap),
            height: box.height,
            lineHeight: parseFloat(getComputedStyle(label).lineHeight),
        };
    });
    expect(Math.abs(metrics.width - (metrics.available - 2 * metrics.gap))).toBeLessThanOrEqual(1);
    expect(metrics.height).toBeLessThanOrEqual(2 * metrics.lineHeight + 1);
    await page.screenshot({ path: testInfo.outputPath('phone-thread-title.png') });
});
