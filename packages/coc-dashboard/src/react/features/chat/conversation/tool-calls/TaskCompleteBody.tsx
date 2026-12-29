/**
 * TaskCompleteBody — the expanded body of a `task_complete` tool call.
 *
 * The summary is authored by the model as chat markdown, so it goes through the same pipeline an assistant message
 * uses: `chatMarkdownToHtml` for the HTML and the shared `MarkdownView` for rendering. Workspace-scoped behavior
 * (local image URLs, canvas embeds) comes from the surrounding conversation's `ChatRenderContext`, so nothing global
 * is consulted.
 */
import React, { useMemo, useState } from 'react';
import { MarkdownView } from '../../../../shared/MarkdownView';
import { chatMarkdownToHtml } from '../markdownHtml';
import { useChatRenderContext } from '../ChatRenderContext';
import { tr } from '../../../../../i18n';

export function TaskCompleteBody({ summary }: { summary: string }) {
    const { wsId, htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled } = useChatRenderContext();

    const html = useMemo(
        () => chatMarkdownToHtml(summary, wsId, { htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled }),
        [summary, wsId, htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled],
    );

    if (!html) return null;

    return (
        <div className="task-complete-body" data-testid="task-complete-markdown">
            <MarkdownView html={html} tableWrapToggle />
        </div>
    );
}

function taskCompleteBlockKey(block: Element): string | undefined {
    // The chat renderer wraps code with a Copy button. Compare the code itself.
    const content = block.matches('.code-block-container') ? block.querySelector('pre') : block;
    if (!content?.matches('p, pre, blockquote, ul, ol, table, h1, h2, h3, h4, h5, h6')) return;
    // Images and interactive embeds are not safe to treat as duplicate text.
    if (![content, ...content.querySelectorAll('*')].every(node =>
        /^(P|STRONG|EM|DEL|S|CODE|PRE|SPAN|A|BLOCKQUOTE|UL|OL|LI|TABLE|THEAD|TBODY|TFOOT|TR|TH|TD|H[1-6]|BR)$/.test(node.tagName))) return;
    const links = [...content.querySelectorAll('a')];
    if (links.some(link => !link.hasAttribute('href'))) return;
    const hrefs = links.map(link => link.getAttribute('href'));
    const text = (content.textContent ?? '').replace(/\s+/g, '');
    if (!text) return;
    // Keep list membership and table cells distinct from prose and differently structured lists/tables.
    return content.matches('ul, ol, table') || content.querySelector('ul, ol, table')
        ? JSON.stringify([content.tagName, [...content.querySelectorAll('ul, ol, li, tr, th, td')]
            .map(node => [node.tagName, (node.textContent ?? '').replace(/\s+/g, '')]), hrefs])
        : JSON.stringify(['text', text, hrefs]);
}

function messageBlockKeys(source: string): Array<string | undefined> {
    const body = new DOMParser().parseFromString(source, 'text/html').body;
    body.querySelectorAll('script, style, template, [hidden], [aria-hidden="true"], details:not([open])').forEach(node => node.remove());
    return [...body.children].map(taskCompleteBlockKey);
}

/**
 * '' when every block of the summary is already shown in `visibleHtml`, else the
 * summary unchanged: a part of it is never cut, or a lead-in would end mid-sentence.
 */
export function hideRepeatedTaskCompleteHtml(html: string, visibleHtml: readonly string[]): string {
    const seen = new Set(visibleHtml.flatMap(messageBlockKeys).filter((key): key is string => key !== undefined));
    if (!seen.size) return html;
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const blocks = [...body.children];
    const headingLevel = (block: Element) => /^H[1-6]$/.test(block.tagName) ? Number(block.tagName[1]) : 0;
    const hidden = new Set(blocks.filter(block => {
        const key = taskCompleteBlockKey(block);
        return !headingLevel(block) && key !== undefined && seen.has(key);
    }));
    // Work backwards so parent headings see whether their subsections remain.
    for (let i = blocks.length - 1; i >= 0; i--) {
        const level = headingLevel(blocks[i]);
        if (!level) continue;
        let end = i + 1;
        while (end < blocks.length && (!headingLevel(blocks[end]) || headingLevel(blocks[end]) > level)) end++;
        const section = blocks.slice(i + 1, end);
        if (section.length && section.every(block => hidden.has(block))) hidden.add(blocks[i]);
    }
    return blocks.length > 0 && blocks.every(block => hidden.has(block)) ? '' : html;
}

const EMPTY_VISIBLE_HTML: readonly string[] = [];

/** Only fold when the summary and preceding message have matching visible content and block structure. */
function matchesPreviousMessage(closingHtml: readonly string[], summaryHtml: string): boolean {
    const previous = closingHtml.flatMap(messageBlockKeys);
    const summary = messageBlockKeys(summaryHtml);
    return previous.length > 0 && summary.length > 0
        && previous.every((key): key is string => key !== undefined)
        && summary.every((key): key is string => key !== undefined)
        && previous.length === summary.length
        && previous.every((key, index) => key === summary[index]);
}

/**
 * A finished call keeps its completion divider. A distinct summary stays expanded; a summary identical to the preceding
 * message can be folded, while blocks already shown earlier in the turn are omitted.
 */
export function TaskCompleteMessage({ summary, visibleHtml = EMPTY_VISIBLE_HTML, closingHtml = EMPTY_VISIBLE_HTML }: { summary: string; visibleHtml?: readonly string[]; closingHtml?: readonly string[] }) {
    const [open, setOpen] = useState(false);
    const { wsId, htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled } = useChatRenderContext();

    const html = useMemo(
        () => hideRepeatedTaskCompleteHtml(
            chatMarkdownToHtml(summary, wsId, { htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled }), visibleHtml,
        ),
        [summary, wsId, htmlEmbedEnabled, excalidrawEmbedEnabled, canvasEmbedEnabled, visibleHtml],
    );

    const folded = !!html && matchesPreviousMessage(closingHtml, html);
    const dividerClass = "flex items-center gap-2 text-xs font-semibold text-[#1a7f37] dark:text-success-dark after:content-[''] after:flex-1 after:border-t after:border-[#d8dee4] dark:after:border-line-dark";
    return (
        <div className="task-complete-message mt-3" data-testid="task-complete-message">
            {folded ? (
                <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open} data-testid="task-complete-divider"
                    className={`${dividerClass} w-full cursor-pointer border-0 bg-transparent p-0 text-left`}>
                    <span aria-hidden="true">✓</span>
                    <span>{tr('chat.taskComplete')}</span>
                    <span aria-hidden="true" className="font-normal text-[#8a8a8a]">{open ? '▾' : '▸'}</span>
                </button>
            ) : (
                <div className={dividerClass} data-testid="task-complete-divider">
                    <span aria-hidden="true">✓</span>
                    <span>{tr('chat.taskComplete')}</span>
                </div>
            )}
            {html && (!folded || open) && <div data-testid="task-complete-markdown">
                <MarkdownView html={html} tableWrapToggle />
            </div>}
        </div>
    );
}

/** Status values that still show the regular tool card (no final summary yet). */
const NON_FINAL_STATUSES = new Set(['running', 'pending', 'failed', 'error', 'cancelled']);

/**
 * The summary to show inline for a `task_complete` call, or '' when the call should keep its regular tool card (still
 * running, failed, or empty).
 */
export function getInlineTaskCompleteSummary(toolCall: {
    toolName?: string;
    name?: string;
    status?: string;
    error?: string;
    result?: unknown;
    args?: unknown;
}): string {
    if ((toolCall.toolName ?? toolCall.name) !== 'task_complete') return '';
    if (toolCall.error || (toolCall.status && NON_FINAL_STATUSES.has(toolCall.status))) return '';
    const fromResult = typeof toolCall.result === 'string' ? toolCall.result.trim() : '';
    if (fromResult) return fromResult;
    let args: unknown = toolCall.args;
    if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { return ''; }
    }
    const summary = args && typeof args === 'object' ? (args as { summary?: unknown }).summary : undefined;
    return typeof summary === 'string' ? summary.trim() : '';
}
