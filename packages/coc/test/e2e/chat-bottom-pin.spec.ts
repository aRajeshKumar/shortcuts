/**
 * Opening a chat lands on the newest message and stays there while content
 * keeps growing after the first render (PR chips, relay rows, settings rows,
 * checklist cards), until the user scrolls up. An explicit turnIndex target
 * wins over the pin. Unread messages that start above the view get a button.
 *
 * Sending a message while scrolled up jumps to the newest message and pins
 * there as the reply grows; scrolling up afterwards still releases the pin.
 *
 * Before the fix the view scrolled to the bottom only when `turns` changed,
 * so anything that grew later left the last reply cut off with the
 * jump-down button showing (153px at 800x600 in a project chat).
 * Source: packages/coc-dashboard/src/react/features/chat/hooks/useStickToBottom.ts
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Page } from '@playwright/test';
import { test, expect, safeRmSync } from './fixtures/server-fixture';
import { request, seedConversationTurns, seedQueueTask, seedWorkspace } from './fixtures/seed';

const SCROLLER = '[data-testid="activity-chat-conversation"]';

function gap(page: Page): Promise<number> {
    return page.locator(SCROLLER).evaluate(el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
}

/** Late content growth after the newest turn, like a PR chip, relay row or checklist card appearing. */
function growLastMessage(page: Page, px: number): Promise<void> {
    return page.locator(SCROLLER).evaluate((el, height) => {
        const turns = el.querySelectorAll('[data-turn-index]');
        const late = document.createElement('div');
        late.setAttribute('data-testid', 'late-growth');
        late.style.height = `${height}px`;
        turns[turns.length - 1].parentElement!.appendChild(late);
    }, px);
}

test.describe('chat opens pinned to the newest message', () => {
    test.use({ viewport: { width: 800, height: 600 } });

    test('stays at the bottom through late growth, never pulls down a user who scrolled up, and yields to a turnIndex target', async ({ page, serverUrl, mockAI }) => {
        const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bottom-pin-'));
        const wsId = `pin-${Date.now().toString(36)}`;
        try {
            await seedWorkspace(serverUrl, wsId, 'pin', rootPath);
            mockAI.mockSendMessage.mockResolvedValueOnce({
                success: true, sessionId: 'sess-pin',
                response: Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the reply.`).join('\n\n'),
            });
            const task = await seedQueueTask(serverUrl, {
                repoId: wsId,
                payload: { workspaceId: wsId, prompt: Array.from({ length: 12 }, (_, i) => `Line ${i} of the question.`).join('\n\n') },
            });
            const chatUrl = (id: string) => `${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(`queue_${id}`)}`;
            const url = chatUrl(task.id as string);
            const other = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Another chat' } });

            await page.goto(url);
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });

            // Full reload: lands at the bottom and stays there as content grows late.
            await page.reload();
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect.poll(() => gap(page)).toBe(0);
            await growLastMessage(page, 160);
            await expect.poll(() => gap(page)).toBe(0);
            await page.waitForTimeout(300);
            await growLastMessage(page, 200);
            await expect.poll(() => gap(page)).toBe(0);
            await expect(page.getByTestId('scroll-to-bottom-btn')).not.toHaveClass(/visible/);

            // The user scrolls up: late growth must not pull them down.
            await page.locator(SCROLLER).hover();
            await page.mouse.wheel(0, -400);
            await expect.poll(() => gap(page)).toBeGreaterThan(300);
            const before = await page.locator(SCROLLER).evaluate(el => el.scrollTop);
            await growLastMessage(page, 250);
            await page.waitForTimeout(500);
            expect(await page.locator(SCROLLER).evaluate(el => el.scrollTop)).toBe(before);
            await expect(page.getByTestId('scroll-to-bottom-btn')).toHaveClass(/visible/);

            // Growth before the jump's scroll event must not lose the pin.
            await page.getByTestId('scroll-to-bottom-btn').evaluate((button, selector) => {
                (button as HTMLButtonElement).click();
                const scroller = document.querySelector(selector)!;
                const turns = scroller.querySelectorAll('[data-turn-index]');
                const late = document.createElement('div');
                late.setAttribute('data-testid', 'late-growth');
                late.style.height = '120px';
                turns[turns.length - 1].parentElement!.appendChild(late);
            }, SCROLLER);
            await expect.poll(() => gap(page)).toBe(0);

            // Cached reopen: open another chat, then come back without a reload.
            await page.goto(chatUrl(other.id as string));
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.chat-message').first()).toContainText('Another chat');
            await page.goto(url);
            await expect(page.locator('.chat-message').first()).toContainText('Line 0 of the question');
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect.poll(() => gap(page)).toBe(0);
            await growLastMessage(page, 180);
            await expect.poll(() => gap(page)).toBe(0);

            // An explicit turnIndex target wins over the pin, even as content grows.
            await page.goto(`${url}?turnIndex=1`);
            await page.reload();
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            const target = page.locator(`${SCROLLER} [data-turn-index="1"]`).first();
            await expect(target).toBeInViewport();
            await growLastMessage(page, 200);
            await page.waitForTimeout(500);
            await expect(target).toBeInViewport();
            expect(await gap(page)).toBeGreaterThan(300);
        } finally {
            safeRmSync(rootPath);
        }
    });

    test('opens at the newest message and goes up to the unread divider from the new messages button', async ({ page, serverUrl, mockAI }) => {
        const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bottom-pin-unread-'));
        const wsId = `pin-unread-${Date.now().toString(36)}`;
        try {
            await seedWorkspace(serverUrl, wsId, 'pin', rootPath);
            mockAI.mockSendMessage.mockResolvedValueOnce({
                success: true, sessionId: 'sess-pin-unread',
                response: Array.from({ length: 40 }, (_, i) => `Unread paragraph ${i}.`).join('\n\n'),
            });
            const task = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Question' } });
            const url = `${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(`queue_${task.id as string}`)}`;
            await page.goto(url);
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });
            await expect.poll(() => gap(page)).toBe(0);
            await expect(page.getByTestId('unread-divider')).toHaveCount(0);

            // The user last read up to just before the reply: the reply is unread.
            await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('coc-chat-last-read:')).length)).toBeGreaterThan(0);
            await page.evaluate(() => {
                for (const key of Object.keys(localStorage).filter(k => k.startsWith('coc-chat-last-read:'))) {
                    localStorage.setItem(key, String(Number(localStorage.getItem(key)) - 1));
                }
            });
            await page.reload();
            const button = page.getByTestId('new-messages-btn');
            await expect(button).toBeVisible({ timeout: 15_000 });
            await expect(button).toHaveText('1 new message');
            await growLastMessage(page, 200);
            await expect.poll(() => gap(page)).toBe(0);
            await expect(button).toBeVisible();

            const message = page.locator('.chat-message').last();
            const bar = message.getByTestId('turn-action-bar');
            const pillBox = await button.boundingBox();
            expect(pillBox).not.toBeNull();
            // Align a real message action bar with the pill to exercise their stacking order.
            await bar.evaluate((el, box) => {
                const rect = el.getBoundingClientRect();
                el.style.transform = `translate(${box!.x + box!.width - rect.right}px, ${box!.y - rect.top}px)`;
            }, pillBox);
            await page.mouse.move(pillBox!.x + pillBox!.width / 2, pillBox!.y + pillBox!.height + 8);
            await expect(bar).toBeVisible();
            await expect(button).toBeVisible();
            await expect.poll(() => button.evaluate(el => {
                const rect = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(rect.right - 4, rect.top + rect.height / 2));
            })).toBe(true);
            await bar.evaluate(el => { el.style.transform = ''; });

            await button.click();
            const divider = page.getByTestId('unread-divider');
            await expect(divider).toBeInViewport();
            await expect(button).toBeHidden();
            await growLastMessage(page, 200);
            await page.waitForTimeout(500);
            await expect(divider).toBeInViewport();
            expect(await gap(page)).toBeGreaterThan(300);

            // Seen: it does not come back at the end of the chat.
            await page.getByTestId('scroll-to-bottom-btn').click();
            await expect.poll(() => gap(page)).toBe(0);
            await expect(button).toBeHidden();
        } finally {
            safeRmSync(rootPath);
        }
    });

    test('the new messages button also shows on a chat reopened from memory', async ({ page, serverUrl, mockAI }) => {
        const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bottom-pin-reopen-'));
        const wsId = `pin-reopen-${Date.now().toString(36)}`;
        try {
            await seedWorkspace(serverUrl, wsId, 'pin', rootPath);
            const paragraphs = (name: string) => Array.from({ length: 40 }, (_, i) => `${name} paragraph ${i}.`).join('\n\n');
            mockAI.mockSendMessage.mockResolvedValueOnce({ success: true, sessionId: 'sess-reopen', response: paragraphs('First') });
            const task = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Question' } });
            const chatId = `queue_${task.id as string}`;
            const chatUrl = (id: string) => `${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(id)}`;
            await page.goto(chatUrl(chatId));
            await expect(page.locator('.chat-message.assistant').last()).toContainText('First paragraph 39', { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });
            const other = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Another chat' } });
            await page.goto(chatUrl(`queue_${other.id as string}`));
            await expect(page.locator('.chat-message').first()).toContainText('Another chat', { timeout: 15_000 });
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });

            // A reply lands in the first chat while the other one is open.
            mockAI.mockSendMessage.mockResolvedValueOnce({ success: true, sessionId: 'sess-reopen', response: paragraphs('Second') });
            const processUrl = `${serverUrl}/api/processes/${encodeURIComponent(chatId)}`;
            await request(`${processUrl}/message`, { method: 'POST', body: JSON.stringify({ content: 'Follow-up' }) });
            await expect.poll(async () => (await request(processUrl)).body, { timeout: 15_000 }).toContain('Second paragraph 39');

            await page.goto(chatUrl(chatId));
            await expect(page.locator('.chat-message.assistant').last()).toContainText('Second paragraph 39', { timeout: 15_000 });
            const button = page.getByTestId('new-messages-btn');
            await expect(button).toHaveText('1 new message');
            await expect(button).toBeVisible();
            await expect.poll(() => gap(page)).toBe(0);
            await button.click();
            await expect(page.getByTestId('unread-divider')).toBeInViewport();
            await expect(button).toBeHidden();
        } finally {
            safeRmSync(rootPath);
        }
    });

    test('the new messages button loads older messages when the unread ones start there', async ({ page, serverUrl }) => {
        const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bottom-pin-older-'));
        const wsId = `pin-older-${Date.now().toString(36)}`;
        try {
            await seedWorkspace(serverUrl, wsId, 'pin', rootPath);
            const task = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Question' } });
            const chatId = `queue_${task.id as string}`;
            await page.goto(`${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(chatId)}`);
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });
            const lastRead = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('coc-chat-last-read:')).length);
            await expect.poll(lastRead).toBeGreaterThan(0);

            // Three pages of messages come while the page is closed.
            await page.goto('about:blank');
            const now = Date.now() + 1000;
            await seedConversationTurns(serverUrl, chatId, Array.from({ length: 120 }, (_, i) => ({
                type: 'assistant' as const, content: `Update ${i}.`, timestamp: new Date(now + i).toISOString(),
            })));
            await page.goto(`${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(chatId)}`);
            const button = page.getByTestId('new-messages-btn');
            await expect(button).toHaveText('50+ new messages', { timeout: 15_000 });
            await expect(button).toBeVisible();
            await expect.poll(() => gap(page)).toBe(0);
            await button.click();
            await expect(page.getByTestId('unread-divider')).toBeInViewport({ timeout: 15_000 });
            await expect(page.getByText('Update 0.', { exact: true })).toBeInViewport();
            await expect(button).toBeHidden();
        } finally {
            safeRmSync(rootPath);
        }
    });

    test('sending while scrolled up jumps to the newest message and stays pinned as the reply grows', async ({ page, serverUrl, mockAI }) => {
        const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bottom-pin-send-'));
        const wsId = `pin-send-${Date.now().toString(36)}`;
        try {
            await seedWorkspace(serverUrl, wsId, 'pin', rootPath);
            mockAI.mockSendMessage.mockResolvedValueOnce({
                success: true, sessionId: 'sess-pin-send',
                response: Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the reply.`).join('\n\n'),
            });
            const task = await seedQueueTask(serverUrl, { repoId: wsId, payload: { workspaceId: wsId, prompt: 'Question' } });
            const url = `${serverUrl}/#repos/${encodeURIComponent(wsId)}/activity/${encodeURIComponent(`queue_${task.id as string}`)}`;
            await page.goto(url);
            await expect(page.locator('.chat-message')).toHaveCount(2, { timeout: 15_000 });
            await expect(page.locator('.streaming-indicator')).toHaveCount(0, { timeout: 15_000 });
            await expect.poll(() => gap(page)).toBe(0);

            // The user scrolls up to reread, then sends.
            await page.locator(SCROLLER).hover();
            await page.mouse.wheel(0, -600);
            await expect.poll(() => gap(page)).toBeGreaterThan(300);
            await expect(page.getByTestId('scroll-to-bottom-btn')).toHaveClass(/visible/);
            let finish: (() => void) | undefined;
            mockAI.mockSendMessage.mockImplementationOnce(async () => {
                await new Promise<void>(resolve => { finish = resolve; });
                return { success: true, response: Array.from({ length: 30 }, (_, i) => `Follow-up line ${i}.`).join('\n\n'), sessionId: 'sess-pin-send' };
            });
            await page.fill('[data-testid="activity-chat-input"]', 'Follow-up question');
            await page.keyboard.press('Enter');

            // At once at the bottom, with the sent message in view.
            await expect.poll(() => gap(page)).toBe(0);
            await expect(page.locator('.chat-message.user').last()).toContainText('Follow-up question', { timeout: 15_000 });
            await expect(page.locator('.chat-message.user').last()).toBeInViewport();
            await expect(page.getByTestId('scroll-to-bottom-btn')).not.toHaveClass(/visible/);

            // The reply grows and lands: still pinned.
            await growLastMessage(page, 200);
            await expect.poll(() => gap(page)).toBe(0);
            await expect.poll(() => finish !== undefined).toBe(true);
            finish!();
            await expect(page.locator('.chat-message.assistant').last()).toContainText('Follow-up line 29', { timeout: 15_000 });
            await expect.poll(() => gap(page)).toBe(0);

            // Scrolling up after the send still releases the pin.
            await page.locator(SCROLLER).hover();
            await page.mouse.wheel(0, -400);
            await expect.poll(() => gap(page)).toBeGreaterThan(300);
            const before = await page.locator(SCROLLER).evaluate(el => el.scrollTop);
            await growLastMessage(page, 250);
            await page.waitForTimeout(500);
            expect(await page.locator(SCROLLER).evaluate(el => el.scrollTop)).toBe(before);
        } finally {
            safeRmSync(rootPath);
        }
    });
});
