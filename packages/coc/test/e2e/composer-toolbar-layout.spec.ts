import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

let script: string;
let css: string;
test.beforeAll(async () => {
    script = await readFile(path.resolve('../coc-dashboard/dist/bundle.js'), 'utf8');
    css = await readFile(path.resolve('../coc-dashboard/dist/bundle.css'), 'utf8');
});

declare global {
    interface Window {
        composerOverflows: { width: number; right: number; sendRight: number; buttons: (string | null)[] }[];
        captureComposerOverflow(html: string): Promise<void>;
        feedReplyAudio(): void;
    }
}

// Use the full dashboard and real CSS/layout. Only server replies are faked;
// ResizeObserver, the composer, Plugins and Dictate are not mocked.
async function open(page: Page, hash: string, width: number, answerText = 'Message received.', running = false) {
    await page.setViewportSize({ width, height: 768 });
    await page.addInitScript(() => {
        Object.assign(window, {
            __COC_RPC_BATCH__: false,
            __COC_RPC_WS__: false,
            __DASHBOARD_CONFIG__: { apiBasePath: '/api', wsPath: '/ws', features: {
                projectsShellEnabled: true, effortLevelsEnabled: true, voiceDictationEnabled: true,
            } },
        });
        localStorage.setItem('coc-projects-shell-panel-open', 'true');
        window.composerOverflows = [];
        const sample = () => {
            for (const card of document.querySelectorAll('[data-testid="chat-input-bar"]')) {
                const send = card.querySelector('[data-testid="activity-chat-send-btn"]');
                if (!send) continue;
                const box = card.getBoundingClientRect();
                const button = send.getBoundingClientRect();
                if (box.width > 0 && button.right > box.right + 0.5) {
                    if (window.composerOverflows.length === 0) {
                        const snapshot = document.documentElement.cloneNode(true) as HTMLElement;
                        snapshot.querySelectorAll('script, link[rel="stylesheet"]').forEach(el => el.remove());
                        void window.captureComposerOverflow(snapshot.outerHTML);
                    }
                    window.composerOverflows.push({
                        width: box.width, right: box.right, sendRight: button.right,
                        buttons: [...card.querySelectorAll('button')].map(b => b.ariaLabel),
                    });
                }
            }
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    const features = { projectsShellEnabled: true, effortLevelsEnabled: true, voiceDictationEnabled: true };
    const project = { id: 'group-test', name: 'Toolbar layout', projectChatId: 'queue_project', repos: [] };
    const chats = ['queue_project', 'queue_thread'].map(id => ({
        id, title: id === 'queue_project' ? 'Toolbar layout' : 'Fix the composer',
        projectId: project.id, kind: id === 'queue_project' ? 'CHAT_KIND_PROJECT_CHAT' : 'CHAT_KIND_THREAD',
        state: running ? 'CHAT_STATE_RUNNING' : 'CHAT_STATE_IDLE', mode: 'CHAT_MODE_AUTOPILOT',
        model: { provider: 'copilot', model: 'gpt-5', effort: 'medium' },
        createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
        metadata: { workspaceId: project.id, provider: 'copilot', mode: 'autopilot', chatStyle: 'direct' },
        detail: { workspaceId: project.id, type: 'chat', status: running ? 'running' : 'completed', sdkSessionId: `session-${id}`,
            promptPreview: 'Keep Send inside the message box', mode: 'autopilot',
            extra: { config: { mode: 'autopilot' } } },
    }));
    let sent = false;
    await page.route('http://coc.test/**', async route => {
        const method = route.request().url().split('/').pop();
        if (route.request().resourceType() === 'document') return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="app-root"></div><script defer src="/bundle.js"></script>',
        });
        if (method === 'bundle.js') return route.fulfill({ contentType: 'text/javascript', body: script });
        if (method === 'bundle.css') return route.fulfill({ contentType: 'text/css', body: css });
        let body: unknown = {};
        if (method === 'GetServer') body = { server: { id: 'local', name: 'Test', features } };
        if (method === 'ListRepos') body = { repos: [
            { id: 'global-workspace-00', name: 'Global', virtual: true },
            { id: project.id, name: project.name, virtual: true, group: true, project },
        ] };
        if (method === 'ListProjects') body = { projects: [project] };
        if (method === 'GetProject') body = { project };
        if (method === 'GetSettings') body = { values: { hasSeenWelcome: true, onboardingProgress: { hasCompletedTour: true, dismissed: true } } };
        if (method === 'ListChats') body = { chats };
        if (method === 'GetChat') body = { chat: chats.find(chat => chat.id === route.request().postDataJSON().id) };
        if (method === 'ListMessages') body = { messages: sent ? [{
            id: 'reply', chatId: route.request().postDataJSON().chatId, role: 'ROLE_ASSISTANT',
            turn: { role: 'assistant', content: answerText, turnIndex: 0, timestamp: '2026-12-01T00:00:00Z' },
        }] : [], totalTurns: sent ? 1 : 0 };
        if (method === 'SendMessage') {
            sent = true;
            body = { chat: chats.find(chat => chat.id === route.request().postDataJSON().chatId), delivery: { delivery: 'queued' } };
        }
        if (method === 'ListExtensions') body = { extensions: route.request().postData()?.includes('EXTENSION_KIND_PLUGIN')
            ? [{ id: 'plugin:layout', name: 'Layout tools', kind: 'EXTENSION_KIND_PLUGIN', installed: true, providers: ['copilot'], globalSetting: 'EXTENSION_SETTING_ON' }]
            : [{ id: 'provider:copilot', kind: 'EXTENSION_KIND_PROVIDER', name: 'Copilot', enabled: true, agentProvider: { available: true } }] };
        if (method === 'GetExtension') body = { extension: { id: 'provider:copilot', kind: 'EXTENSION_KIND_PROVIDER', name: 'Copilot', enabled: true, agentProvider: {
            available: true, models: [], effortTiers: {
                low: { model: 'gpt-5', effort: 'low' },
                medium: { model: 'gpt-5', effort: 'medium' },
                high: { model: 'gpt-5', effort: 'high' },
            },
        } } };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(`http://coc.test/${hash}`);
}

async function expectSendInside(card: Locator, name = 'Send') {
    await expect(card.getByRole('button', { name, exact: true })).toBeVisible();
    await expect.poll(() => card.evaluate(el => {
        const send = el.querySelector<HTMLButtonElement>('[data-testid="activity-chat-send-btn"]');
        if (!send) return null;
        const button = send.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(button.right - 2, button.top + button.height / 2);
        let clipped = false;
        for (let parent: Element | null = el; parent; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflowX === 'visible') continue;
            const bounds = parent.getBoundingClientRect();
            clipped ||= button.left < bounds.left - 0.5 || button.right > bounds.right + 0.5;
        }
        return {
            insideBox: button.left >= box.left && button.right <= box.right,
            clipped,
            hittable: hit === send || send.contains(hit),
        };
    })).toEqual({ insideBox: true, clipped: false, hittable: true });
}

test('restored two-line draft has no placeholder', async ({ page }) => {
    await page.exposeFunction('captureComposerOverflow', async () => {});
    await open(page, '#repos/group-test/chats/queue_thread', 1024);
    const input = page.getByTestId('activity-chat-input');
    await expect(input).toBeVisible();
    await expect.poll(() => input.evaluate(el => getComputedStyle(el, '::before').content)).toContain('Reply');
    await input.click();
    await page.keyboard.type('one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('two');
    await expect(input).toHaveJSProperty('innerText', 'one\ntwo');
    await page.reload();
    await expect(input).toHaveJSProperty('innerText', 'one\ntwo');
    await expect(input).toHaveJSProperty('innerHTML', 'one<br>two');
    expect(await input.evaluate(el => el.matches(':has(> br:only-child)'))).toBe(true);
    await expect.poll(() => input.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
    await page.screenshot({ path: test.info().outputPath('restored-draft.png') });
});

for (const scenario of [
    { name: 'desktop', width: 1024, dark: false, escape: false },
    { name: 'phone', width: 390, dark: true, escape: false },
    { name: 'desktop stopped with Escape', width: 1024, dark: false, escape: true },
    { name: 'phone stopped with Escape', width: 390, dark: true, escape: true },
]) {
    test(`quoted reply uses the full composer width: ${scenario.name}`, async ({ page }) => {
        await page.exposeFunction('captureComposerOverflow', async () => {});
        // Feed audio explicitly so the test needs neither a mic nor audio-device timing.
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'mediaDevices', {
                configurable: true,
                value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
            });
            class FakeAudioContext {
                sampleRate = 16000;
                destination = {};
                createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
                createScriptProcessor() {
                    const processor: {
                        onaudioprocess: ((event: { inputBuffer: { getChannelData(): Float32Array } }) => void) | null;
                        connect(): void;
                        disconnect(): void;
                    } = { onaudioprocess: null, connect() {}, disconnect() {} };
                    window.feedReplyAudio = () => {
                        processor.onaudioprocess?.({
                            inputBuffer: { getChannelData: () => new Float32Array(1600).fill(0.001) },
                        });
                        processor.onaudioprocess?.({
                            inputBuffer: { getChannelData: () => new Float32Array(16000).fill(0.1) },
                        });
                    };
                    return processor;
                }
                close() { return Promise.resolve(); }
            }
            Object.defineProperty(window, 'AudioContext', {
                configurable: true,
                value: FakeAudioContext,
            });
        });
        await open(page, '#repos/group-test/chats/queue_thread', scenario.width);
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), scenario.dark);
        const message = page.getByTestId('activity-chat-input');
        await message.fill('Please confirm receipt.');
        await page.getByTestId('activity-chat-send-btn').click();
        const answer = page.getByText('Message received.', { exact: true });
        await expect(answer).toBeVisible();
        await answer.evaluate(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            window.getSelection()?.removeAllRanges();
            window.getSelection()?.addRange(range);
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });

        const transcript = 'For this reply, I want to understand what happens to the repository when the sandbox is removed.';
        let stopping = false;
        let finishTranscribing!: () => void;
        const transcriptionFinished = new Promise<void>(resolve => { finishTranscribing = resolve; });
        await page.route('**/coc.v1.ServerService/TranscribeVoice', async route => {
            if (stopping) await transcriptionFinished;
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: transcript }) });
        });
        await page.getByTestId('quick-reply-voice-pill').click();
        const composer = page.getByTestId('chat-input-bar');
        const input = page.getByTestId('activity-chat-input');
        const mic = page.getByTestId('follow-up-voice-btn');
        const waveform = page.getByTestId('follow-up-voice-waveform');
        const quote = composer.getByTestId('composer-reply-quote');
        await expect(quote).toHaveText('Message received.');
        await expect(page.getByTestId('quick-reply-popover')).toHaveCount(0);
        await expect(mic).toHaveAttribute('data-state', 'recording');
        await page.evaluate(() => window.feedReplyAudio());
        await expect(input).toHaveText(transcript);

        const expectFullWidth = async () => {
            await expect.poll(() => input.evaluate(el => {
                const composer = el.closest('[data-testid="chat-input-bar"]')!;
                const box = composer.getBoundingClientRect();
                const style = getComputedStyle(composer);
                const available = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
                    - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
                const text = el.getBoundingClientRect();
                const send = composer.querySelector('[data-testid="activity-chat-send-btn"]')!.getBoundingClientRect();
                return {
                    fullWidth: Math.abs(text.width - available) < 0.5,
                    controlsBelow: send.top >= text.bottom,
                    sendInside: send.right <= box.right,
                };
            })).toEqual({ fullWidth: true, controlsBelow: true, sendInside: true });
        };
        await expectFullWidth();
        await expect(waveform).toBeVisible();
        await composer.screenshot({ path: test.info().outputPath('reply-recording.png') });

        stopping = true;
        if (scenario.escape) await input.press('Escape');
        else await mic.click();
        await expect(mic).toHaveAttribute('data-state', 'transcribing');
        await expect(waveform).toHaveAttribute('data-frozen', 'true');
        await expectFullWidth();
        if (scenario.escape) {
            await input.press('Escape');
            await expect(quote).toBeVisible();
            await expect(input).toHaveText(transcript);
        }
        finishTranscribing();
        await expect(mic).toHaveAttribute('data-state', 'idle');
        await expect(waveform).toHaveCount(0);
        await expectFullWidth();
        await expect(input).toHaveText(transcript);
        if (scenario.escape) await composer.screenshot({ path: test.info().outputPath('reply-escape-stopped.png') });
        await input.press('Escape');
        await expect(quote).toBeVisible();
        const sentReply = page.waitForRequest(request => request.url().endsWith('/SendMessage'));
        await input.press('Enter');
        expect((await sentReply).postDataJSON().text).toBe(`> Message received.\n\n${transcript}`);
        await expect(quote).toHaveCount(0);
        await expect(input).toHaveText('');
    });
}

for (const width of [1024, 390]) {
    test(`reply quote keeps the draft through reload, failed send and removal: ${width}px`, async ({ page }) => {
        await page.exposeFunction('captureComposerOverflow', async () => {});
        const selectedText = 'The iPhone app can now record why it closed, and it needs your OK to go on your phone. '.repeat(4).trim();
        await open(page, '#repos/group-test/chats/queue_thread', width, selectedText);
        const input = page.getByTestId('activity-chat-input');
        await input.fill('Please confirm receipt.');
        await input.press('Enter');
        const answer = page.getByText(selectedText, { exact: true });
        await expect(answer).toBeVisible();
        await input.fill('Keep my existing draft.');
        const selectReply = async () => {
            await answer.evaluate(el => {
                const range = document.createRange();
                range.selectNodeContents(el);
                window.getSelection()?.removeAllRanges();
                window.getSelection()?.addRange(range);
                document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            });
            await page.getByTestId('quick-reply-pill').click();
        };
        await selectReply();
        const composer = page.getByTestId('chat-input-bar');
        const quote = composer.getByTestId('composer-reply-quote');
        await expect(input).toBeFocused();
        await expect(input).toHaveText('Keep my existing draft.');
        await expect(quote.locator('span[title]')).toHaveAttribute('title', selectedText);
        expect(await quote.locator('span[title]').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
        await page.screenshot({ path: test.info().outputPath('composer-reply.png') });
        await page.reload();
        await expect(quote).toHaveText(selectedText);
        await expect(input).toHaveText('Keep my existing draft.');

        const endpoint = '**/coc.v1.ChatService/SendMessage';
        await page.route(endpoint, route => route.fulfill({
            status: 503, contentType: 'application/json',
            body: JSON.stringify({ code: 'unavailable', message: 'Reply admission failed.' }),
        }));
        const failedReply = page.waitForResponse(response => response.url().endsWith('/SendMessage'));
        await input.press('Enter');
        expect((await failedReply).request().postDataJSON().text).toBe(`> ${selectedText}\n\nKeep my existing draft.`);
        await expect(input).toHaveText('Keep my existing draft.');
        await expect(quote).toHaveText(selectedText);
        await page.unroute(endpoint);
        await composer.getByTestId('composer-reply-remove').click();
        await expect(quote).toHaveCount(0);
        await expect(input).toHaveText('Keep my existing draft.');
        await expect(input).toBeFocused();
        await page.getByTestId('chat-input-stack').locator('input[type="file"]').setInputFiles({
            name: 'reply.txt', mimeType: 'text/plain', buffer: Buffer.from('Attached reply details'),
        });
        await expect(page.getByTestId('attachment-preview-file')).toContainText('reply.txt');
        const unquoted = page.waitForRequest(request => request.url().endsWith('/SendMessage'));
        await input.press('Enter');
        const request = (await unquoted).postDataJSON();
        expect(request.text).toBe('Keep my existing draft.');
        expect(request.options.attachments).toEqual([expect.objectContaining({ name: 'reply.txt' })]);
        await expect(input).toHaveText('');
    });
}

for (const scenario of [
    { name: 'idle thread with sidebar and right panel', hash: '#repos/group-test/chats/queue_thread', width: 1024 },
    { name: 'project chat with sidebar and right panel', hash: '#repos/group-test', width: 1024 },
    { name: 'thread opened in the right panel', hash: '#repos/group-test?thread=queue_thread', width: 1024, panel: true },
    { name: 'desktop chat resized with every control enabled', hash: '#repos/group-test/chats/queue_thread', width: 1600, resize: true },
    { name: 'phone chat', hash: '#repos/group-test/chats/queue_thread', width: 375 },
    { name: 'small phone chat', hash: '#repos/group-test/chats/queue_thread', width: 320 },
]) {
    test(`Send stays inside the box: ${scenario.name}`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.exposeFunction('captureComposerOverflow', async (html: string) => {
            // Freeze the failing DOM: screenshot() itself can otherwise wait
            // long enough for the delayed ResizeObserver update to hide it.
            const snapshot = await page.context().newPage();
            await snapshot.setViewportSize(page.viewportSize()!);
            await snapshot.setContent(html);
            await snapshot.addStyleTag({ content: css });
            await snapshot.screenshot({ path: test.info().outputPath('overflow.png') });
            await snapshot.close();
        });
        await open(page, scenario.hash, scenario.width);
        const host = scenario.panel ? page.getByTestId('projects-panel-thread') : page;
        const card = host.locator('[data-testid="chat-input-bar"]:visible').first();
        await expect(card).toBeVisible({ timeout: 15_000 });
        await expect(card.getByTestId('agent-selector-chip-btn')).toHaveAttribute('aria-label', /Agent: Copilot/);
        await expect(card.getByTestId('chat-plugins-btn')).toBeVisible();
        await expect(card.getByRole('button', { name: 'Dictate', exact: true })).toBeVisible();
        const toolbar = card.getByTestId('chat-input-toolbar');
        if (!scenario.panel && scenario.width === 1024) {
            const bounds = (await card.boundingBox())!;
            expect(bounds.width).toBeGreaterThan(300);
            expect(bounds.width).toBeLessThan(350);
        }
        await expectSendInside(card);
        await page.screenshot({ path: test.info().outputPath('loaded.png') });

        const checkSelectors = async (capture = false) => {
            const narrow = await toolbar.evaluate(el => {
                const style = getComputedStyle(el);
                return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) < 400;
            });
            const more = card.getByRole('button', { name: 'More actions', exact: true });
            if (narrow) await more.click();
            const settings = narrow ? card.getByTestId('chat-toolbar-overflow-selectors') : card;
            await expect(settings.getByRole('button', { name: 'Effort tier: Medium', exact: true })).toBeVisible();
            await expect(settings.getByRole('button', { name: 'Style: Direct', exact: true })).toBeVisible();
            if (narrow) {
                await expect(toolbar.locator(':scope > [data-testid="follow-up-effort-tier-selector"]')).toBeHidden();
                await expect(toolbar.locator(':scope > [data-testid="follow-up-chat-style-selector"]')).toBeHidden();
                if (capture) await page.screenshot({ path: test.info().outputPath('more-actions.png') });
                await more.click();
            }
        };
        await checkSelectors(true);
        if (scenario.resize) {
            await expect(toolbar.locator(':scope > [data-testid="follow-up-chat-style-selector"]')).toBeVisible();
            for (const width of [500, 420, 399, 335, 300, 500]) {
                await card.evaluate((el, next) => { el.style.width = `${next}px`; }, width);
                await expectSendInside(card);
                await checkSelectors();
            }
        }

        const input = card.getByRole('textbox', { name: 'Message' });
        await input.fill('Check the toolbar after sending.');
        const sent = page.waitForResponse(response => response.url().endsWith('.ChatService/SendMessage'));
        await card.getByRole('button', { name: 'Send', exact: true }).click();
        await sent;
        await expect(input).toHaveText('');
        await expectSendInside(card);
        await checkSelectors();
        expect(await page.evaluate(() => window.composerOverflows)).toEqual([]);
        expect(errors).toEqual([]);
        await page.screenshot({ path: test.info().outputPath('after-send.png') });

        await page.reload();
        await expect(card.getByTestId('chat-plugins-btn')).toBeVisible();
        await checkSelectors();
        await expectSendInside(card);
        expect(await page.evaluate(() => window.composerOverflows)).toEqual([]);
    });
}

for (const width of [1024, 375, 320]) {
    test(`a message can be sent by click while a reply runs: ${width}px`, async ({ page }) => {
        await page.exposeFunction('captureComposerOverflow', async () => {});
        await open(page, '#repos/group-test/chats/queue_thread', width, undefined, true);
        const card = page.locator('[data-testid="chat-input-bar"]:visible').first();
        await expectSendInside(card, 'Up next');
        const stop = card.getByRole('button', { name: 'Stop', exact: true });
        await expect(stop).toBeVisible();
        const box = (await card.boundingBox())!;
        const stopBox = (await stop.boundingBox())!;
        expect(stopBox.x + stopBox.width).toBeLessThanOrEqual(box.x + box.width);
        const input = card.getByRole('textbox', { name: 'Message' });
        await input.fill('One more thing.');
        await page.screenshot({ path: test.info().outputPath('running.png') });
        const sent = page.waitForRequest(request => request.url().endsWith('/SendMessage'));
        await card.getByRole('button', { name: 'Up next', exact: true }).click();
        const request = (await sent).postDataJSON();
        expect(request.text).toBe('One more thing.');
        expect(request.options.deliveryMode).toBe('up-next');
        await expect(input).toHaveText('');
    });
}
