import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const adminRedesignCss = readFileSync(
    resolve(__dirname, '../../../src/react/admin/admin-redesign.css'),
    'utf-8'
);

/**
 * AC-04 — the shell now renders inside AdminDialog, which caps it at
 * ~1100px however wide the window is. Viewport media queries are therefore
 * the wrong axis: on a 1440px monitor the main pane is only ~830px, yet
 * `@media (max-width: 900px)` would never fire and the 4-up summary grid
 * would stay 4-up and clip. Everything responsive keys off a query
 * container instead.
 */
describe('AdminPanel responsive layout inside the admin dialog', () => {
    it('shows a visible keyboard focus ring on interactive admin elements', () => {
        expect(adminRedesignCss).toMatch(
            /\.admin-redesign :is\(button, a, \[role="button"\], summary\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ar-accent\)[^}]*outline-offset:\s*2px/
        );
    });

    it('uses the page Save bar instead of duplicate card Save buttons', () => {
        expect(adminRedesignCss).toMatch(
            /\.ar-page:has\(\.ar-page-save-bar\)\s+\.ar-card-foot\s+\.ar-btn-primary\s*\{\s*display:\s*none/
        );
    });

    it('uses consistent row height and hover feedback for settings controls', () => {
        expect(adminRedesignCss).toMatch(
            /\.ar-row\s*\{[^}]*min-height:\s*56px[^}]*padding:\s*12px 20px/
        );
        expect(adminRedesignCss).toMatch(
            /\.ar-row:hover\s*\{[^}]*background:\s*color-mix/
        );
    });

    it('keeps Browser section links usable on narrow panes and shows keyboard focus', () => {
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 600px\)[\s\S]*?\.ar-section-jump\s*\{[^}]*flex-wrap:\s*nowrap[^}]*overflow-x:\s*auto/
        );
        expect(adminRedesignCss).toMatch(
            /\.admin-redesign :is\(button, a, \[role="button"\], summary\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ar-accent\)/
        );
    });

    it('keys the page-content responsive blocks off the main pane, not the viewport', () => {
        // Provider rows drop their usage bars to a second line in a narrow pane.
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 660px\)[\s\S]*?\.aip-row-head\s*\{[^}]*flex-wrap:\s*wrap/
        );
        // The toolbar rule may list more selectors (the 5-column toolbar) before its block.
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 600px\)[\s\S]*?\.aip-toolbar\s*(?:,[^{]*)?\{[^}]*grid-template-columns:\s*1fr/
        );
    });

    it('keeps the Browser section jump bar scrollable on one line in a narrow pane', () => {
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 600px\)[\s\S]*?\.ar-section-jump\s*\{[^}]*flex-wrap:\s*nowrap[^}]*overflow-x:\s*auto/
        );
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 600px\)[\s\S]*?\.ar-section-jump > \.ar-btn\s*\{[^}]*flex-shrink:\s*0/
        );
    });

    it('stacks provider actions below usage and wraps their metadata in a narrow pane', () => {
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 660px\)[\s\S]*?\.aip-row-head \.aip-row-action\s*\{[^}]*order:\s*2[^}]*flex-basis:\s*100%[^}]*justify-content:\s*flex-start[^}]*padding:\s*0 0 12px 82px/
        );
        expect(adminRedesignCss).toMatch(
            /@container ar-main \(max-width: 660px\)[\s\S]*?\.aip-row-action \.aip-provider-meta\s*\{[^}]*max-width:\s*none[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/
        );
    });

    it('has no viewport media queries left in the admin stylesheet', () => {
        // A stray @media would silently not fire at dialog width — the exact
        // bug this conversion fixes. Guard against one creeping back in.
        expect(adminRedesignCss).not.toMatch(/@media\b/);
    });
});
