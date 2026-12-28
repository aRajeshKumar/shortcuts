/**
 * HtmlArtifactView: an HTML page artifact, rendered in a sandboxed iframe.
 *
 * The page may run its own inline scripts, but `sandbox="allow-scripts"` without `allow-same-origin` gives it an
 * opaque origin (no CoC cookies, API or parent DOM), and the injected CSP blocks every network request.
 */

import { MarkdownView } from '../../shared/MarkdownView';

/** The server's ACTIVE_ARTIFACT_CSP, minus `sandbox` (the iframe attribute does that). */
export const HTML_ARTIFACT_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
].join('; ');

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_ARTIFACT_CSP}">`;

/**
 * The page with the CSP meta placed before any of its own content, so it applies to every script and resource. It
 * goes inside `<head>` (or right after `<html>`) so a leading doctype keeps the page in standards mode.
 */
export function withArtifactCsp(html: string): string {
    const head = /<head(\s[^>]*)?>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + CSP_META + html.slice(head.index + head[0].length);
    const root = /<html(\s[^>]*)?>/i.exec(html);
    if (root) return html.slice(0, root.index + root[0].length) + CSP_META + html.slice(root.index + root[0].length);
    const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
    if (doctype) return doctype[0] + CSP_META + html.slice(doctype[0].length);
    return CSP_META + html;
}

export interface HtmlArtifactViewProps {
    source: string;
    /** Highlighted source for the Source view. */
    sourceHtml: string;
    title: string;
    surface: HtmlArtifactSurface;
}

export type HtmlArtifactSurface = 'rendered' | 'source';

export function HtmlArtifactView({ source, sourceHtml, title, surface }: HtmlArtifactViewProps) {
    return (
        <div className="flex h-full min-h-[200px] flex-col" data-testid="html-artifact-view">
            {surface === 'rendered' ? (
                <iframe
                    className="flex-1 min-h-0 w-full border-0 bg-white"
                    title={title}
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    srcDoc={withArtifactCsp(source)}
                    data-testid="html-artifact-frame"
                />
            ) : (
                <div className="flex-1 overflow-auto p-3" data-testid="html-artifact-source-view">
                    <MarkdownView html={sourceHtml} />
                </div>
            )}
        </div>
    );
}
