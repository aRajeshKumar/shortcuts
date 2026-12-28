import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { FileSchema } from '@plusplusoneplusplus/coc-api';
import type { CocClient } from '../../../src/react/api/coc-client';
import { CanvasPanelHeader, type CanvasPanelHeaderProps } from '../../../src/react/features/canvas/components/CanvasPanelHeader';
import { ShareMenu } from '../../../src/react/features/canvas/components/ShareMenu';
import type { CanvasDoc } from '../../../src/react/features/canvas/canvasRecords';
import { rpcFetch } from '../../helpers/rpc-fetch';

const fetch = rpcFetch({
    'ShareService/ListShares': () => ({ shares: [] }),
    'ShareService/ListStorageAccounts': () => ({ accounts: [{ id: 'home', providerId: 'onedrive', login: 'ada@outlook.example', audiences: ['SHARE_AUDIENCE_ANYONE'] }] }),
});
const client = { options: { baseUrl: '', apiBasePath: '/api', fetch } } as unknown as CocClient;

const canvas = Object.assign(create(FileSchema, { path: 'doc', name: 'Notes: three linked PRs', document: { format: 'markdown' } }), { content: '# Notes' }) as CanvasDoc;
const kind = { isCode: false, isSvg: false, isExcalidraw: false, isKusto: false, isHtml: false, isImage: false };

let width = 800;
let notify: () => void = () => {};

function renderHeader(extra: Partial<CanvasPanelHeaderProps> = {}) {
    const exporter = {
        exportOpen: false, setExportOpen: vi.fn(), exportStatus: null,
        copyContent: vi.fn(async () => {}), download: vi.fn(), saveToNotes: vi.fn(async () => {}), exportHtml: vi.fn(async () => {}),
    };
    const props: CanvasPanelHeaderProps = {
        canvas, canvasId: 'doc', title: 'Notes: three linked PRs', kind, availableCanvases: [],
        versions: { versions: [], viewingVersion: null, viewingRevision: 3, olderMeta: undefined, newerMeta: undefined, restoring: false, openVersion: vi.fn(), backToLatest: vi.fn(), restore: vi.fn(async () => {}) },
        exporter, saveState: 'saved', statusLabel: '', mode: 'preview', onModeChange: vi.fn(),
        htmlSurface: 'rendered', onHtmlSurfaceChange: vi.fn(),
        kustoEnabled: false, creatingKusto: false, onCreateKusto: vi.fn(),
        share: inMenu => <ShareMenu client={client} documentId="doc" revision="1" inMenu={inMenu} />,
        comments: { open: false, unresolved: 2, onToggle: vi.fn() },
        isFullscreen: false, onToggleFullscreen: vi.fn(), onClose: vi.fn(),
        ...extra,
    };
    return { exporter, ...render(<CanvasPanelHeader {...props} />) };
}

describe('CanvasPanelHeader on a narrow and a wide panel', () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    beforeEach(() => {
        rect.mockImplementation(() => ({ width, height: 40, top: 0, left: 0, right: width, bottom: 40, x: 0, y: 0, toJSON: () => ({}) }));
        vi.stubGlobal('ResizeObserver', class {
            constructor(cb: () => void) { notify = cb; }
            observe() {}
            disconnect() {}
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); width = 800; });

    it('keeps Export and Share as buttons when wide', async () => {
        renderHeader();
        expect(screen.getByTestId('canvas-panel-export')).toBeTruthy();
        expect(await screen.findByTestId('canvas-panel-share')).toBeTruthy();
        expect(screen.queryByTestId('chat-header-overflow-btn')).toBeNull();
        ['canvas-panel-mode-preview', 'canvas-panel-mode-edit', 'canvas-panel-comments-toggle', 'canvas-panel-fullscreen']
            .forEach(id => expect(screen.getByTestId(id)).toBeTruthy());
        expect(screen.getByTestId('canvas-panel-version-older')).toBeTruthy();
        expect(screen.getByTestId('canvas-panel-version-newer')).toBeTruthy();
    });

    it('moves Export and Share into the "…" menu when narrow, and keeps the other controls', async () => {
        width = 375;
        renderHeader();
        expect(screen.queryByTestId('canvas-panel-export')).toBeNull();
        expect(screen.queryByTestId('canvas-panel-share')).toBeNull();
        expect(screen.queryByTestId('canvas-panel-mode-preview')).toBeNull();
        expect(screen.queryByTestId('canvas-panel-mode-edit')).toBeNull();
        expect(screen.queryByTestId('canvas-panel-comments-toggle')).toBeNull();
        expect(screen.queryByTestId('canvas-panel-fullscreen')).toBeNull();
        expect(screen.getByTestId('canvas-panel-title').textContent).toBe('Notes: three linked PRs');
        expect(screen.getByTestId('chat-header-overflow-btn').className).toContain('max-md:min-h-10');
        expect(screen.getByTestId('canvas-panel-version-older').parentElement?.className).toContain('hidden');
        expect(screen.getByTestId('canvas-panel-version-newer').parentElement?.className).toContain('hidden');
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        expect(screen.getByTestId('overflow-item-version-older')).toBeTruthy();
        expect(screen.getByTestId('overflow-item-version-newer')).toBeTruthy();
        expect(screen.getByTestId('overflow-item-mode-preview')).toBeTruthy();
        expect(screen.getByTestId('overflow-item-mode-edit')).toBeTruthy();
        expect(screen.getByTestId('overflow-item-comments')).toBeTruthy();
        expect(screen.getByTestId('overflow-item-fullscreen')).toBeTruthy();
    });

    it('follows the panel when it is resized', () => {
        renderHeader();
        expect(screen.queryByTestId('chat-header-overflow-btn')).toBeNull();
        width = 400;
        notify();
        return waitFor(() => expect(screen.getByTestId('chat-header-overflow-btn')).toBeTruthy());
    });

    it('runs the export actions from the menu', () => {
        width = 375;
        const { exporter } = renderHeader();
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        expect(['copy', 'download', 'html', 'notes'].map(key => !!screen.queryByTestId(`overflow-item-export-${key}`))).toEqual([true, true, true, true]);
        fireEvent.click(screen.getByTestId('overflow-item-export-download'));
        expect(exporter.download).toHaveBeenCalledOnce();
        expect(screen.queryByTestId('chat-header-overflow-menu')).toBeNull();
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        fireEvent.click(screen.getByTestId('overflow-item-export-notes'));
        expect(exporter.saveToNotes).toHaveBeenCalledOnce();
    });

    it('shares from the menu', async () => {
        width = 375;
        renderHeader();
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        fireEvent.click(await screen.findByTestId('canvas-panel-share'));
        expect(await screen.findByTestId('share-create')).toBeTruthy();
        expect(screen.getByTestId('chat-header-overflow-menu').contains(screen.getByTestId('share-create'))).toBe(true);
    });

    it('leaves Share and its menu row out while an old version is shown', () => {
        width = 375;
        renderHeader({ versions: { versions: [], viewingVersion: canvas, viewingRevision: 1, olderMeta: undefined, newerMeta: undefined, restoring: false, openVersion: vi.fn(), backToLatest: vi.fn(), restore: vi.fn(async () => {}) } });
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        expect(screen.queryByTestId('canvas-panel-share')).toBeNull();
        expect(screen.getByTestId('overflow-item-export-download')).toBeTruthy();
    });

    it('keeps host controls and the title in the same row when narrow', () => {
        width = 375;
        renderHeader({ headerLeading: <button data-testid="host-back">Back</button>, titleAccessory: <span data-testid="host-accessory">Host</span> });
        const heading = screen.getByTestId('canvas-panel-heading');
        expect(heading.contains(screen.getByTestId('host-back'))).toBe(true);
        expect(heading.contains(screen.getByTestId('canvas-panel-title'))).toBe(true);
        expect(heading.contains(screen.getByTestId('host-accessory'))).toBe(true);
        expect(heading.parentElement?.className).not.toContain('flex-wrap');
        expect(screen.getByTestId('canvas-panel-heading').contains(screen.getByTestId('canvas-panel-title'))).toBe(true);
    });

    it('puts HTML safety and surface controls in the single header row', () => {
        const onHtmlSurfaceChange = vi.fn();
        renderHeader({ kind: { ...kind, isHtml: true }, onHtmlSurfaceChange });
        const heading = screen.getByTestId('canvas-panel-heading');
        const header = heading.parentElement!;
        expect(header.contains(screen.getByTestId('html-artifact-notice'))).toBe(true);
        expect(header.contains(screen.getByTestId('html-artifact-source'))).toBe(true);
        expect(header.contains(screen.getByTestId('html-artifact-rendered'))).toBe(true);
        fireEvent.click(screen.getByTestId('html-artifact-source'));
        expect(onHtmlSurfaceChange).toHaveBeenCalledWith('source');
    });

    it('keeps the HTML safety notice accessible as a compact icon when narrow', () => {
        width = 375;
        renderHeader({ kind: { ...kind, isHtml: true } });
        const notice = screen.getByTestId('html-artifact-notice');
        expect(notice.getAttribute('aria-label')).toBe('Sandboxed: scripts run without network or CoC access');
        expect(notice.querySelector('svg')).toBeTruthy();
    });

    it('moves host actions into the same overflow on a narrow panel', () => {
        width = 375;
        const hostAction = vi.fn();
        renderHeader({
            headerOverflowItems: [{ key: 'host-open', label: 'Open chat', group: 'host', onClick: hostAction }],
        });
        fireEvent.click(screen.getByTestId('chat-header-overflow-btn'));
        fireEvent.click(screen.getByTestId('overflow-item-host-open'));
        expect(hostAction).toHaveBeenCalledOnce();
    });
});
