import { test, expect } from './fixtures/server-fixture';
import { patchUserSettings, seedWorkspace, updateServerSettings } from './fixtures/seed';
import { seedSchedule } from './fixtures/schedule-seed';

for (const width of [1200, 375]) {
    test.describe(`Scheduled row at ${width}px`, () => {
        test.use({ viewport: { width, height: 844 } });

        test('shows the full schedule timing without clipping', async ({ page, serverUrl }) => {
            await updateServerSettings(serverUrl, { 'features.projectsShell': true });
            await patchUserSettings(serverUrl, {
                hasSeenWelcome: true,
                onboardingProgress: { hasCompletedTour: true, dismissed: true },
            });
            const workspaceName = 'shortcuts dashboard schedule layout regression workspace with a long name';
            await seedWorkspace(serverUrl, 'ws-scheduled-layout', workspaceName, '/ws/shortcuts');
            await seedSchedule(serverUrl, {
                workspaceId: 'ws-scheduled-layout', name: 'Daily review', cron: '0 9 * * *',
            });
            await page.goto(`${serverUrl}/#scheduled`);
            const timing = page.getByTestId('projects-scheduled-row').filter({ hasText: 'Daily review' })
                .getByTestId('projects-scheduled-timing');
            await expect(timing).toBeVisible();
            await expect(timing).toContainText(workspaceName);
            const layout = await timing.evaluate(element => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(element);
                return {
                    wraps: range.getClientRects().length > 1,
                    whiteSpace: style.whiteSpace,
                    overflow: style.overflow,
                    fits: element.scrollWidth <= element.clientWidth,
                    inViewport: rect.left >= 0 && rect.right <= innerWidth,
                };
            });
            expect(layout).toEqual({ wraps: true, whiteSpace: 'normal', overflow: 'visible', fits: true, inViewport: true });
        });
    });
}
