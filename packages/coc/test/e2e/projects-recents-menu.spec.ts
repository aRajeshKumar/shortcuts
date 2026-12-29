import { test, expect } from './fixtures/server-fixture';
import { seedProcess, updateServerSettings } from './fixtures/seed';

for (const touch of [false, true]) {
    test.describe(`Recents menu (${touch ? 'touch' : 'desktop'})`, () => {
        test.use(touch ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
            : { viewport: { width: 1280, height: 900 } });

        test('renames inline, then removes a resolved chat from Recents', async ({ page, serverUrl }) => {
            await updateServerSettings(serverUrl, { 'features.projectsShell': true });
            await seedProcess(serverUrl, 'queue_recents_menu', {
                workspaceId: 'global-workspace-00', type: 'chat', status: 'completed',
                customTitle: 'Recent menu example', promptPreview: 'Recent menu example',
                metadata: { type: 'chat', workspaceId: 'global-workspace-00' },
            });
            await page.goto(`${serverUrl}/#repos/global-workspace-00/chats`);
            const showSidebar = async () => {
                if (touch) await page.getByTestId('projects-menu-btn').tap();
            };
            await showSidebar();
            const row = page.getByTestId('projects-recent-row').filter({ hasText: 'Recent menu example' });
            await expect(row).toBeVisible();
            if (touch) await row.locator('..').getByTestId('projects-recent-menu-btn').tap();
            else await row.click({ button: 'right' });
            await expect(page.getByTestId('projects-recent-menu')).toBeVisible();
            await expect(page.getByRole('menuitem', { name: /Delete/ })).toHaveCount(0);
            await page.getByTestId('projects-recent-menu-rename').click();
            const input = page.getByTestId('projects-thread-rename-input');
            await input.fill('Renamed recent chat');
            await input.press('Enter');
            const renamed = page.getByTestId('projects-recent-row').filter({ hasText: 'Renamed recent chat' });
            await expect(renamed).toBeVisible();
            const trigger = renamed.locator('..').getByTestId('projects-recent-menu-btn');
            if (touch) await trigger.tap();
            else { await trigger.focus(); await trigger.press('Enter'); }
            const saved = page.waitForResponse(response => response.url().endsWith('/rpc/coc.v1.ChatService/UpdateChat') && response.ok());
            await page.getByTestId('projects-recent-menu-resolve').click();
            await expect(renamed).toHaveCount(0);
            await saved;
            await page.reload();
            await showSidebar();
            await expect(renamed).toHaveCount(0);
        });

        test('restores an archived row and shows the save error', async ({ page, serverUrl }) => {
            await updateServerSettings(serverUrl, { 'features.projectsShell': true });
            await seedProcess(serverUrl, 'queue_recents_archive', {
                workspaceId: 'global-workspace-00', type: 'chat', status: 'completed',
                customTitle: 'Archive example', promptPreview: 'Archive example',
                metadata: { type: 'chat', workspaceId: 'global-workspace-00' },
            });
            await page.goto(`${serverUrl}/#repos/global-workspace-00/chats`);
            if (touch) await page.getByTestId('projects-menu-btn').tap();
            const row = page.getByTestId('projects-recent-row').filter({ hasText: 'Archive example' });
            await expect(row).toBeVisible();
            await page.route('**/rpc/coc.v1.ChatService/UpdateChat', route => route.fulfill({
                status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'Archive refused' }),
            }));
            if (touch) await row.locator('..').getByTestId('projects-recent-menu-btn').tap();
            else await row.click({ button: 'right' });
            await page.getByTestId('projects-recent-menu-archive').click();
            await expect(row).toBeVisible();
            await expect(row.locator('..').getByRole('alert')).toContainText('Archive refused');
        });
    });
}
