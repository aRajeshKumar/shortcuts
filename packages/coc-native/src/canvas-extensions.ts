/**
 * Canvas-extension storage and planning, in Rust
 * (`rust/core/src/canvas_extensions/`): where an owner's session state and
 * generated packages live, the extension folder scan, saved instance checks
 * and lookup, generated package staging, publishing, replacing, recovering
 * and deleting packages with their records, the managed-path guard, and the
 * `session.mcp.list` mapping. coc keeps the registry of running hosts and
 * the owner operation queue, and runs the extension during a publication.
 *
 * Package records cross as JSON text so their key order survives. Thrown
 * errors keep the TypeScript's class, message and Node `code`; where the
 * TypeScript reported `JSON.parse`'s own message, this wrapper asks
 * `JSON.parse` for it. There is no JavaScript fallback.
 *
 * Pinned by `rust/core/tests/fixtures/canvas_extensions/golden.json`,
 * recorded from the pre-port TypeScript.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The exact addon slice this module requires. */
export interface NativeCanvasExtensionsAddon {
    canvasExtSessionWorkspacePath: typeof Bindings.canvasExtSessionWorkspacePath;
    canvasExtListSessionOwners: typeof Bindings.canvasExtListSessionOwners;
    canvasExtDiscoverDirectory: typeof Bindings.canvasExtDiscoverDirectory;
    canvasExtCheckInstance: typeof Bindings.canvasExtCheckInstance;
    canvasExtGeneratedOwnerRoot: typeof Bindings.canvasExtGeneratedOwnerRoot;
    canvasExtGeneratedPackageRoot: typeof Bindings.canvasExtGeneratedPackageRoot;
    canvasExtGeneratedExtensionKey: typeof Bindings.canvasExtGeneratedExtensionKey;
    canvasExtAssertManagedPath: typeof Bindings.canvasExtAssertManagedPath;
    canvasExtRemoveManagedPath: typeof Bindings.canvasExtRemoveManagedPath;
    canvasExtReadGeneratedPackage: typeof Bindings.canvasExtReadGeneratedPackage;
    canvasExtListGeneratedPackages: typeof Bindings.canvasExtListGeneratedPackages;
    canvasExtWriteGeneratedPublication: typeof Bindings.canvasExtWriteGeneratedPublication;
    canvasExtReadSource: typeof Bindings.canvasExtReadSource;
    canvasExtStageGeneratedPackage: typeof Bindings.canvasExtStageGeneratedPackage;
    canvasMcpServerStatuses: typeof Bindings.canvasMcpServerStatuses;
    canvasExtListInstances: typeof Bindings.canvasExtListInstances;
    canvasExtResolveInstance: typeof Bindings.canvasExtResolveInstance;
    canvasExtDeleteGeneratedRecords: typeof Bindings.canvasExtDeleteGeneratedRecords;
    canvasExtReconcilePublications: typeof Bindings.canvasExtReconcilePublications;
    canvasExtBeginDeletion: typeof Bindings.canvasExtBeginDeletion;
    canvasExtFinishDeletion: typeof Bindings.canvasExtFinishDeletion;
    canvasExtConfirmPackage: typeof Bindings.canvasExtConfirmPackage;
    NativeCanvasPublication: typeof Bindings.NativeCanvasPublication;
}

const EXPORTS = [
    'canvasExtSessionWorkspacePath', 'canvasExtListSessionOwners', 'canvasExtDiscoverDirectory', 'canvasExtCheckInstance',
    'canvasExtGeneratedOwnerRoot', 'canvasExtGeneratedPackageRoot',
    'canvasExtGeneratedExtensionKey', 'canvasExtAssertManagedPath', 'canvasExtRemoveManagedPath',
    'canvasExtReadGeneratedPackage', 'canvasExtListGeneratedPackages', 'canvasExtWriteGeneratedPublication',
    'canvasExtReadSource', 'canvasExtStageGeneratedPackage', 'canvasMcpServerStatuses',
    'canvasExtListInstances', 'canvasExtResolveInstance', 'canvasExtDeleteGeneratedRecords', 'canvasExtReconcilePublications',
    'canvasExtBeginDeletion', 'canvasExtFinishDeletion', 'canvasExtConfirmPackage', 'NativeCanvasPublication',
] as const;

let cached: NativeCanvasExtensionsAddon | undefined;

/** Throws {@link NativeAddonLoadError} for a missing, unloadable or capability-stale binary. */
export function loadNativeCanvasExtensions(): NativeCanvasExtensionsAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && EXPORTS.every(name => typeof addon[name] === 'function')) {
        cached = addon as unknown as NativeCanvasExtensionsAddon;
        return cached;
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the canvas extensions capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

const ERROR_CLASSES: Record<string, ErrorConstructor> = { Error, TypeError, SyntaxError, RangeError };

/** The error the TypeScript threw, from the `[canvasext:<Class>:<code>] ` prefix. */
function rethrow(error: unknown): never {
    if (error instanceof Error) {
        const match = /^\[canvasext:([A-Za-z]+)(?::([A-Z0-9_]+))?\] ([\s\S]*)$/.exec(error.message);
        if (match) {
            // A publication `JSON.parse` rejects: let V8 word the SyntaxError.
            if (match[2] === 'JSON_SYNTAX') JSON.parse(match[3]);
            // A tool answers with `data`; everything else reads the message.
            if (match[2] === 'REVISION_CONFLICT') {
                throw Object.assign(new Error(match[3]), {
                    data: { code: 'revision-conflict', message: 'Read the canvas and retry with its current revision' },
                });
            }
            const rebuilt = new (ERROR_CLASSES[match[1]] ?? Error)(match[3]);
            if (match[2]) Object.defineProperty(rebuilt, 'code', { value: match[2], enumerable: true, writable: true, configurable: true });
            throw rebuilt;
        }
    }
    throw error;
}

function call<T>(fn: () => T): T {
    try {
        return fn();
    } catch (error) {
        return rethrow(error);
    }
}

/**
 * Ill-formed UTF-16 cannot cross into Rust intact (it would arrive as
 * U+FFFD); the TypeScript's `Buffer` round trip rejected such an id.
 */
function assertOwnerId(owner: SessionOwner): void {
    if (Buffer.from(owner.processId, 'utf8').toString('utf8') !== owner.processId) {
        throw new Error('Invalid canvas conversation ID');
    }
}

// ============================================================================
// Shapes
// ============================================================================

/** A conversation that owns extension state. */
export interface SessionOwner {
    workspaceId: string;
    processId: string;
}

export interface DiscoveredCanvasExtension {
    extensionKey: string;
    generatedId?: string;
    skipSavedInstances?: boolean;
    name: string;
    /** Registered member workspace ID, or "global" for the user scope. */
    ownerWorkspaceId: string;
    extensionPath: string;
    /** Owning repository root, or the extension folder for user extensions. */
    cwd: string;
    description?: string;
    /** SHA-256 of the entry point and optional package metadata. */
    contentHash: string;
}

/** What a tab or tool asks the extension runtime to open. */
export interface CanvasInstanceRequest {
    canvasId: string;
    instanceId: string;
    input?: Record<string, unknown>;
}
export interface GeneratedPublication {
    id: string;
    revision: string;
    contentHash: string;
    cwd: string;
    assets: string[];
    /** A crash during replacement requires explicit reload, never action replay. */
    status: 'committed' | 'failed' | 'deleting';
}
export interface GeneratedPackage extends GeneratedPublication {
    extension: DiscoveredCanvasExtension;
    sourcePath: string;
    assetPaths: { path: string; sourcePath: string }[];
}

/** Wire shape of the Copilot SDK `CurrentToolMetadata`, which the SDK does not export. */
export interface CanvasToolMetadata {
    name: string;
    description: string;
    mcpServerName?: string;
    mcpToolName?: string;
    input_schema?: Record<string, unknown> | boolean;
}

/** Wire shape of `session.tools.getCurrentMetadata`. The owner catalog lists executable tools. */
export interface CanvasToolMetadataResult {
    tools: CanvasToolMetadata[] | null;
}

/** Wire shape of the Copilot SDK `session.mcp.list` result (`McpServerList`), which the SDK does not export. */
export interface CanvasMcpServerList {
    servers: { name: string; status: 'pending' | 'disabled' | 'connected' | 'failed'; source: 'user' | 'workspace'; error?: string }[];
}

// ============================================================================
// Session workspaces
// ============================================================================

/** `<dataDir>/repos/<workspaceId>/canvas-ext/session-state/p-<hex(processId)>`. */
export function sessionWorkspacePath(dataDir: string, owner: SessionOwner): string {
    assertOwnerId(owner);
    const native = loadNativeCanvasExtensions();
    return call(() => native.canvasExtSessionWorkspacePath(dataDir, owner.workspaceId, owner.processId));
}

// ============================================================================
// Generated packages
// ============================================================================

export function generatedOwnerRoot(dataDir: string, owner: SessionOwner): string {
    assertOwnerId(owner);
    const native = loadNativeCanvasExtensions();
    return call(() => native.canvasExtGeneratedOwnerRoot(dataDir, owner.workspaceId, owner.processId));
}

export function listGeneratedPackages(dataDir: string, owner: SessionOwner): GeneratedPackage[] {
    assertOwnerId(owner);
    const native = loadNativeCanvasExtensions();
    return JSON.parse(call(() => native.canvasExtListGeneratedPackages(dataDir, owner.workspaceId, owner.processId))) as GeneratedPackage[];
}
