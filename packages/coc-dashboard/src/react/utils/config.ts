/**
 * Dashboard config — reads server-provided configuration.
 *
 * Feature flags are read at page load from the server's runtime config (ServerService.GetServer,
 * Server.features), and read again when that server signals a settings change or its change stream reconnects
 * ({@link refreshRuntimeConfig}), so a setting changed on another device takes effect without a reload.
 */
import { ADMIN_SETTING_DEFINITIONS, DEFAULT_CHAT_STYLE, isChatStyle, type ChatStyle } from '@plusplusoneplusplus/coc-shared/coc';
import { fetchRuntimeConfig, type RuntimeConfigAnswer } from '../api/runtimeConfig';

interface DashboardConfig {
    apiBasePath: string;
    wsPath: string;
    hostname?: string;
    /** Raw feature-flag map as embedded by the server / returned by the runtime config (Server.features). */
    features?: Record<string, unknown>;
    terminalEnabled?: boolean;
    myWorkEnabled?: boolean;
    ralphEnabled?: boolean;
    dangerousCommandGuardEnabled?: boolean;
    vimNavigationEnabled?: boolean;
    cronEnabled?: boolean;
    dreamsEnabled?: boolean;
    kustoEnabled?: boolean;
    browserControlEnabled?: boolean;
    browserHumanTakeoverEnabled?: boolean;
    browserCursorOverlayEnabled?: boolean;
    browserDemoRecordingEnabled?: boolean;
    serverBrowserEnabled?: boolean;
    browserShareSignInEnabled?: boolean;
    browserAppPreviewEnabled?: boolean;
    browserOutsideSitesEnabled?: boolean;
    chatAgentTerminalEnabled?: boolean;
    browserNavigationApprovalEnabled?: boolean;
    mcpOauthEnabled?: boolean;
    bindAddress?: string;
    /** Content hash of the dashboard bundle this page loaded. */
    buildId?: string;
    /** Whether the Codex SDK provider is enabled (feature flag). */
    codexEnabled?: boolean;
    /** Whether the Freehand ACP provider is enabled (feature flag). */
    freehandEnabled?: boolean;
    /** Concrete default AI provider when Auto routing is disabled. */
    defaultProvider?: 'copilot' | 'codex' | 'claude' | 'freehand';
    /** Whether Auto agent provider routing is enabled. */
    autoAgentProviderRoutingEnabled?: boolean;
    /** Whether direct commit SHA lookup in the Git tab is enabled (feature flag). */
    /** Whether cross-clone cherry-pick transfer in the Git tab is enabled (feature flag). */
    /** Chat Pad sticky note in chats (feature flag `features.chatPad`, default off). */
    chatPadEnabled?: boolean;
    /** Big tasks as linked pull requests (feature flag `features.linkedPullRequests`, default off). */
    linkedPullRequestsEnabled?: boolean;
    /** Moving threads to another computer (feature flag `features.moveThreads`, default off). */
    moveThreadsEnabled?: boolean;
    /** AI reviews on pull requests (feature flag `features.reviewTesting`, default off). */
    reviewTestingEnabled?: boolean;
    /** Whether opt-in Git worktree execution is enabled (feature flag). */
    gitWorktreeExecutionEnabled?: boolean;
    /**
     * Style new conversations start on, server-wide. Absent on a server that
     * predates the setting, which reads as `'default'` (no style instruction).
     */
    defaultChatStyle?: ChatStyle;
    /** Whether the Effort Tiers selector (Very Low/Low/Medium/High) is enabled in the composer. Enabled by default. */
    effortLevelsEnabled?: boolean;
    /** Whether the read-only native CLI sessions tab is enabled (feature flag). */
    /** Whether the deprecated Plans (Dep.) / Tasks (Dep.) sub-tab is shown. Default false (hidden). */
    /** Whether the remote-first dashboard shell is enabled (feature flag). */
    /** Whether a repo group's Workspace chat list aggregates member chats. Default false. */
    repoGroupAggregatedChatsEnabled?: boolean;
    /** Whether the Projects shell (new look) replaces the classic shell. Default true. */
    projectsShellEnabled?: boolean;
    /** Whether chat composers show the local voice dictation mic button. Default false. */
    voiceDictationEnabled?: boolean;
    /** Whether dictation plays start/stop/error tones. Default true. */
    voiceSoundsEnabled?: boolean;
    /** Whether right-panel web tabs show `coc://` To-do, Settings and Terminal pages. Default false. */
    /** Search engine for non-URL text typed in the browser address bar. Default off. */
    browserSearchEngine?: 'off' | 'google' | 'bing' | 'duckduckgo';
}

/** Cached runtime config loaded from the API. */
let _runtimeConfig: DashboardConfig | null = null;
let _runtimeConfigPromise: Promise<void> | null = null;
let _runtimeConfigLoaded = false;
/** When the server that answered the runtime config started; another value means it restarted. */
let _serverStartedAt: string | undefined;
/** Counts {@link applyRuntimeConfigPatch} calls, so a read that began before a save cannot undo it. */
let _patches = 0;
let _readsStarted = 0;
let _readApplied = 0;

/** Runtime flags of settings that take effect only when the server restarts. */
const RESTART_FLAGS = ADMIN_SETTING_DEFINITIONS
    .filter(def => def.runtime === 'restartRequired' && def.runtimeFlag)
    .map(def => def.runtimeFlag as string);

export const DASHBOARD_CONFIG_UPDATED_EVENT = 'coc-dashboard-config-updated';

function getBootstrapConfig(): DashboardConfig {
    const config = (window as any).__DASHBOARD_CONFIG__;
    if (!config) {
        return { apiBasePath: '/api', wsPath: '/ws' };
    }
    // Flatten the embedded feature map so flags are readable as top-level
    // config fields (legacy flat embeds keep working unchanged).
    if (config.features && typeof config.features === 'object') {
        return { ...config, ...config.features };
    }
    return config;
}

function getConfig(): DashboardConfig {
    if (_runtimeConfig) return _runtimeConfig;
    return getBootstrapConfig();
}

export function applyRuntimeConfigPatch(patch: Record<string, unknown>): void {
    _patches++;
    const current = getConfig();
    const nextFeatures = {
        ...(current.features ?? {}),
        ...patch,
    };
    _runtimeConfig = {
        ...current,
        ...patch,
        features: nextFeatures,
    };
    window.dispatchEvent(new CustomEvent(DASHBOARD_CONFIG_UPDATED_EVENT, {
        detail: { patch, config: _runtimeConfig },
    }));
}

/**
 * Generic read of a boolean runtime feature flag by its RuntimeDashboardConfig.features name (e.g. 'browserControlEnabled').
 */
export function isFeatureEnabled(flag: string): boolean {
    return (getConfig() as unknown as Record<string, unknown>)[flag] === true;
}

/** Generic read of a non-boolean runtime feature value (e.g. 'defaultChatStyle'). */
export function getFeatureValue(flag: string): unknown {
    return (getConfig() as unknown as Record<string, unknown>)[flag];
}

/**
 * Fetch fresh feature flags (fetchRuntimeConfig) and merge them into the active config. Non-fatal: if the endpoint
 * fails, the SPA falls back to bootstrap config.
 */
export async function loadRuntimeConfig(): Promise<void> {
    if (_runtimeConfigPromise) return _runtimeConfigPromise;
    _runtimeConfigPromise = _doLoadRuntimeConfig();
    return _runtimeConfigPromise;
}

/** False when the first read of the runtime config failed (for example while the server restarted). */
export function runtimeConfigLoaded(): boolean {
    return _runtimeConfigLoaded;
}

/** Read the runtime config again after a failed first read, and tell the flag hooks when it lands. */
export async function retryRuntimeConfig(): Promise<void> {
    if (_runtimeConfigLoaded) return;
    await loadRuntimeConfig();
    if (_runtimeConfigLoaded) {
        window.dispatchEvent(new CustomEvent(DASHBOARD_CONFIG_UPDATED_EVENT, { detail: { patch: {}, config: _runtimeConfig } }));
    }
}

function isRuntimeConfig(data: unknown): data is RuntimeConfigAnswer {
    return !!data && typeof data === 'object' && !!(data as RuntimeConfigAnswer).features;
}

/**
 * The active config for a runtime config answer: bootstrap-only fields kept, and every flag in `features` spread flat
 * so it lands on the config without per-flag plumbing.
 */
function configOf(data: RuntimeConfigAnswer, features: Record<string, unknown>): DashboardConfig {
    const bootstrap = getBootstrapConfig();
    return {
        ...bootstrap,
        ...(features as Partial<DashboardConfig>),
        features,
        hostname: data.hostname ?? bootstrap.hostname,
        bindAddress: data.bindAddress ?? bootstrap.bindAddress,
    };
}

async function _doLoadRuntimeConfig(): Promise<void> {
    try {
        const data = await fetchRuntimeConfig({ apiBase: getBootstrapConfig().apiBasePath });
        if (!isRuntimeConfig(data)) { _runtimeConfigPromise = null; return; }
        _runtimeConfigLoaded = true;
        _serverStartedAt = data.startedAt;
        _runtimeConfig = configOf(data, { ...data.features });
    } catch {
        // Non-fatal — fall back to bootstrap config, and allow another try.
        _runtimeConfigPromise = null;
    }
}

function sameValues(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => key === 'features'
        ? sameValues((a.features ?? {}) as Record<string, unknown>, (b.features ?? {}) as Record<string, unknown>)
        : JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

/**
 * Read the runtime config again, after the page's own server signalled a settings change or its change stream
 * reconnected, and tell the flag hooks (DASHBOARD_CONFIG_UPDATED_EVENT) when a value changed.
 *
 * A failed read keeps the old values. A read that ends after a newer one, or after a save on this page
 * ({@link applyRuntimeConfigPatch}), is dropped; the save case reads once more, so the server's latest still lands.
 * Flags of settings that need a restart keep their values until the server restarted.
 */
export async function refreshRuntimeConfig(): Promise<void> {
    if (!_runtimeConfigLoaded) return retryRuntimeConfig();
    const read = ++_readsStarted;
    const patches = _patches;
    let data: RuntimeConfigAnswer;
    try {
        data = await fetchRuntimeConfig({ apiBase: getBootstrapConfig().apiBasePath });
    } catch {
        return;
    }
    if (!isRuntimeConfig(data) || read < _readApplied) return;
    if (patches !== _patches) return refreshRuntimeConfig();
    _readApplied = read;
    const current = getConfig();
    const features: Record<string, unknown> = { ...data.features };
    const restarted = !!data.startedAt && !!_serverStartedAt && data.startedAt !== _serverStartedAt;
    if (restarted) {
        _serverStartedAt = data.startedAt;
    } else {
        const active = current.features ?? {};
        for (const flag of RESTART_FLAGS) {
            if (flag in active) features[flag] = active[flag];
            else delete features[flag];
        }
    }
    const next = configOf(data, features);
    if (sameValues(current as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>)) return;
    _runtimeConfig = next;
    window.dispatchEvent(new CustomEvent(DASHBOARD_CONFIG_UPDATED_EVENT, { detail: { patch: {}, config: _runtimeConfig } }));
}

/**
 * Reset the runtime config cache.  Exposed for testing only.
 * @internal
 */
export function _resetRuntimeConfig(): void {
    _runtimeConfig = null;
    _runtimeConfigPromise = null;
    _runtimeConfigLoaded = false;
    _serverStartedAt = undefined;
    _patches = 0;
    _readsStarted = 0;
    _readApplied = 0;
}

export function getApiBase(): string {
    return getConfig().apiBasePath;
}

/** Same as {@link getApiBase}. */
export function getRawApiBase(): string {
    return getConfig().apiBasePath;
}

export function getWsPath(): string {
    return getConfig().wsPath;
}

export function getHostname(): string | undefined {
    return getConfig().hostname;
}

/** Reachable backend endpoints for the current origin. */
export interface BackendEndpointInfo {
    /** host:port the browser is connected to, e.g. "127.0.0.1:3000". */
    host: string;
    /** Full REST API base URL, e.g. "http://127.0.0.1:3000/api". */
    apiUrl: string;
    /** Full WebSocket URL, e.g. "ws://127.0.0.1:3000/ws". */
    wsUrl: string;
}

/** Pure composer for {@link BackendEndpointInfo}. Kept DOM-free so it can be unit tested without a browser. */
export function composeBackendEndpointInfo(
    origin: string,
    host: string,
    protocol: string,
    apiBasePath: string,
    wsPath: string,
): BackendEndpointInfo {
    const wsScheme = protocol === 'https:' ? 'wss:' : 'ws:';
    return {
        host,
        apiUrl: `${origin}${apiBasePath}`,
        wsUrl: `${wsScheme}//${host}${wsPath}`,
    };
}

/**
 * Resolve the backend endpoints the SPA is actually connected to. Returns undefined outside a browser (e.g. SSR/test
 * contexts without a location).
 */
export function getBackendEndpointInfo(): BackendEndpointInfo | undefined {
    const loc = (globalThis as typeof globalThis & { window?: Window }).window?.location;
    if (!loc || !loc.host) return undefined;
    return composeBackendEndpointInfo(loc.origin, loc.host, loc.protocol, getRawApiBase(), getWsPath());
}

export function isTerminalEnabled(): boolean {
    return getConfig().terminalEnabled !== false;
}

/** Whether a chat's agent can be opened in its own terminal beside the chat. */
export function isChatAgentTerminalEnabled(): boolean {
    return isTerminalEnabled() && getConfig().chatAgentTerminalEnabled === true;
}

export type BrowserSearchEngine = 'off' | 'google' | 'bing' | 'duckduckgo';

/** Engine for non-URL text typed in the browser address bar (`features.browserSearchEngine`); off unless the server names one. */
export function getBrowserSearchEngine(): BrowserSearchEngine {
    const engine = getConfig().browserSearchEngine;
    return engine === 'google' || engine === 'bing' || engine === 'duckduckgo' ? engine : 'off';
}

/** Projects shell, the new look (`features.projectsShell`); the server decides, on by default. */
export function isProjectsShellEnabled(): boolean {
    return getConfig().projectsShellEnabled === true;
}

export function isMyWorkEnabled(): boolean {
    return getConfig().myWorkEnabled === true;
}

export function isRalphEnabled(): boolean {
    return getConfig().ralphEnabled === true;
}

export function isVimNavigationEnabled(): boolean {
    return getConfig().vimNavigationEnabled === true;
}

export function isCronEnabled(): boolean {
    return getConfig().cronEnabled === true;
}

export function isDreamsEnabled(): boolean {
    return getConfig().dreamsEnabled === true;
}

/** Returns true when the Kusto query canvas is enabled. */
export function isKustoEnabled(): boolean {
    return getConfig().kustoEnabled === true;
}

export function isBrowserControlEnabled(): boolean {
    return isFeatureEnabled('browserControlEnabled');
}

/** Returns true when chats on this page's server use that server's own browser. */
export function isServerBrowserEnabled(): boolean {
    return isBrowserControlEnabled() && getConfig().serverBrowserEnabled === true;
}

/** Returns true when this page's server accepts sign-ins shared from the desktop app's browser. */
export function isBrowserShareSignInEnabled(): boolean {
    return getConfig().browserShareSignInEnabled === true;
}

/** Returns true when chats on this page's server can run the app they change. */
export function isBrowserAppPreviewEnabled(): boolean {
    return getConfig().browserAppPreviewEnabled === true;
}

/** Whether this server's own browser opens outside websites. */
export function isBrowserOutsideSitesEnabled(): boolean {
    return getConfig().browserOutsideSitesEnabled === true;
}

/** Returns true when the default-off desktop browser demo recorder is enabled. */
export function isBrowserDemoRecordingEnabled(): boolean {
    return getConfig().browserDemoRecordingEnabled === true;
}

/** Returns true when Auto provider routing is enabled. */
export function isAutoAgentProviderRoutingEnabled(): boolean {
    return getConfig().autoAgentProviderRoutingEnabled === true;
}

/** The Chat Pad card is opt-in (`features.chatPad`). */
export function isChatPadEnabled(): boolean {
    return getConfig().chatPadEnabled === true;
}

/** Big tasks as linked pull requests are opt-in (`features.linkedPullRequests`). */
export function isLinkedPullRequestsEnabled(): boolean {
    return getConfig().linkedPullRequestsEnabled === true;
}

/** Moving threads to another computer is opt-in (`features.moveThreads`). */
export function isMoveThreadsEnabled(): boolean {
    return getConfig().moveThreadsEnabled === true;
}

/** AI reviews on pull requests are opt-in (`features.reviewTesting`). */
export function isReviewTestingEnabled(): boolean {
    return getConfig().reviewTestingEnabled === true;
}

/** Returns true when opt-in Git worktree execution is enabled on the active server. */
export function isGitWorktreeExecutionEnabled(): boolean {
    return getConfig().gitWorktreeExecutionEnabled === true;
}

/**
 * Returns true when a repo group's Workspace chat list aggregates group-owned
 * and member chats (`features.repoGroupAggregatedChats`). Gates UI only — the
 * read-only project chat feed (ChatService.ListChats) ships regardless.
 */
export function isRepoGroupAggregatedChatsEnabled(): boolean {
    return getConfig().repoGroupAggregatedChatsEnabled === true;
}

/** Returns true when chat composers show the voice dictation mic button (`voice.enabled`, default off). */
export function isVoiceDictationEnabled(): boolean {
    return getConfig().voiceDictationEnabled === true;
}

/** Returns true when dictation plays its start/stop/error tones (`voice.sounds`, default on). */
export function isVoiceSoundsEnabled(): boolean {
    return getConfig().voiceSoundsEnabled !== false;
}

/**
 * The style new conversations start on for the active server (`features.defaultChatStyle`). `'default'` means "add no
 * style instruction", and is also what an older server that omits the flag reads as.
 *
 * Used to seed a composer, never to override a pick the user already made.
 */
export function getDefaultChatStyle(): ChatStyle {
    const configured = getConfig().defaultChatStyle;
    return isChatStyle(configured) ? configured : DEFAULT_CHAT_STYLE;
}

/** Returns true when the Effort Tiers selector is enabled (replaces model picker + effort pill). */
export function isEffortLevelsEnabled(): boolean {
    return getConfig().effortLevelsEnabled === true;
}

/** Returns the configured concrete default AI provider. */
export function getConfiguredDefaultProvider(): 'copilot' | 'codex' | 'claude' | 'freehand' {
    return getConfig().defaultProvider ?? 'copilot';
}

/** Returns the concrete default AI provider for UI surfaces that require an SDK provider. */
export function getDefaultProvider(): 'copilot' | 'codex' | 'claude' | 'freehand' {
    return getConfiguredDefaultProvider();
}

/** Returns the currently active provider (alias for getDefaultProvider). */
export function getActiveProvider(): 'copilot' | 'codex' | 'claude' | 'freehand' {
    return getDefaultProvider();
}

/**
 * Build id of the dashboard code this page loaded (`buildId` in the embedded bootstrap config). Read from the
 * bootstrap config only: runtime config reloads describe the server, not the code running in this tab.
 */
export function getPageBuildId(): string | undefined {
    const buildId = getBootstrapConfig().buildId;
    return typeof buildId === 'string' && buildId ? buildId : undefined;
}

/** Returns the raw bind address the server is listening on (e.g., '0.0.0.0'), if known. */
export function getBindAddress(): string | undefined {
    return getConfig().bindAddress;
}

/** Returns true when the server is bound to an address that exposes it on all network interfaces. */
export function isExposedBinding(): boolean {
    const addr = getConfig().bindAddress;
    if (!addr) return false;
    return addr === '0.0.0.0' || addr === '::' || addr === '[::]';
}
