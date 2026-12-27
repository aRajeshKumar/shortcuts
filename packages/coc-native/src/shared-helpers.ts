import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import type {
    BrowserCommand, BrowserAnnotationComment, AutoProviderResolutionResult, ResolveAutoProviderOptions, CiFixCheck,
    CiFixOtherChecks,
} from './generated-helper-types';
import type { ResolvedCLIConfig } from './generated-config-types';

export type {
    BrowserCommand, BrowserControlElement, BrowserControlFrame, BrowserControlTab, BrowserCommandResult,
    BrowserCommandRequest, BrowserNavigationPrompt, BrowserTakeoverState, BrowserAnnotationPayloadSelection,
    BrowserAnnotationComment, AutoProviderAvailability, AutoProviderAvailabilityMap, AutoProviderQuotaCheck,
    AutoProviderRuleDecision, AutoProviderFallbackDecision, AutoProviderResolutionResult, ResolveAutoProviderOptions,
    ProviderQuotaType, ProviderQuotaResult, AgentProvidersQuotaResponse, UsageLimitRetryState,
    RepoEvent, RepoEventTrigger, RepoEventFilter,
    CiFixCheck, CiFixOtherChecks,
} from './generated-helper-types';
export {
    BROWSER_ACTIONS, BROWSER_TOOL_DESCRIPTION, BROWSER_SCHEMA_CHAR_BUDGET, BROWSER_TOOL_PARAMETERS,
    USAGE_LIMIT_RETRY_WAKEUP_PREFIX, USAGE_LIMIT_RETRY_METADATA_KEY,
    SCRUB_MIN_INTERVAL_MS, SCRUB_DEFAULT_CRON, SCRUB_CRON_PRESETS,
    REPO_EVENT_ACTIONS, REPO_EVENT_FILTER_FIELDS, REPO_EVENT_FILTER_OPS, MAX_REPO_EVENT_TRIGGERS, MAX_REPO_EVENT_FILTERS,
} from './generated-helper-types';

type HelperAddon = Pick<typeof Bindings, 'sharedHelper' | 'sharedHelperData'>;
function isHelperAddon(addon: unknown): addon is HelperAddon {
    const value = addon as Partial<HelperAddon> | null;
    return !!value && typeof value.sharedHelper === 'function' && typeof value.sharedHelperData === 'function';
}
export function loadNativeSharedHelpers(): HelperAddon {
    const addon = loadNativeAddon();
    if (isHelperAddon(addon)) return addon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export shared config/browser/provider helpers.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}
function encode(value: unknown, marker: string): unknown {
    const tag = (kind: string, value: unknown) => ({ [marker]: { kind, value } });
    if (value === undefined) return tag('undefined', null);
    if (typeof value === 'number' && !Number.isFinite(value)) return tag('number', String(value));
    if (typeof value === 'function' || typeof value === 'symbol') return tag('unsupported', typeof value);
    if (typeof value === 'string' && /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) {
        return tag('utf16', Array.from({ length: value.length }, (_, index) => value.charCodeAt(index)));
    }
    if (Array.isArray(value)) return value.map(value => encode(value, marker));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key,value]) => [key,encode(value,marker)]));
    return value;
}
function decode(value: unknown, marker: string): unknown {
    if (!value || typeof value !== 'object') return value;
    const tag = (value as Record<string, { kind: string; value: unknown }>)[marker];
    if (tag?.kind === 'undefined') return undefined;
    if (tag?.kind === 'number') return Number(tag.value);
    if (tag?.kind === 'utf16') return fromUnits(tag.value as number[]);
    if (Array.isArray(value)) return value.map(value => decode(value,marker));
    return Object.fromEntries(Object.entries(value).map(([key,value]) => [key,decode(value,marker)]));
}
export function sharedHelperCall<T>(operation: string, args: readonly unknown[]): T {
    const keys = new Set<string>();
    const ancestors = new Set<object>();
    const collect = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON');
        ancestors.add(value);
        for (const [key,child] of Object.entries(value)) { keys.add(key); collect(child); }
        ancestors.delete(value);
    };
    collect(args);
    let marker = '\0coc-wire';
    while (keys.has(marker)) marker += '_';
    return decode(JSON.parse(loadNativeSharedHelpers().sharedHelper(operation, JSON.stringify({ marker, args: encode(args,marker) }))),marker) as T;
}
function fromUnits(units: readonly number[]): string {
    let result = '';
    for (let index = 0; index < units.length; index += 8192) result += String.fromCharCode(...units.slice(index, index+8192));
    return result;
}
export function assertBrowserCommand(raw: unknown): asserts raw is BrowserCommand {
    const keys = raw && typeof raw === 'object' ? Object.keys(raw) : [];
    const error = sharedHelperCall<string | null>('browserValidate', [raw, keys]);
    if (error) throw new TypeError(error);
}
export function parseBrowserCommand(raw: unknown): BrowserCommand { assertBrowserCommand(raw); return raw; }
export function browserApprovalSite(url: string): string | null { return sharedHelperCall('browserApprovalSite', [url]); }
export function serializeBrowserAnnotations(comments: readonly BrowserAnnotationComment[]): string {
    return fromUnits(sharedHelperCall<number[]>('serializeBrowserAnnotations', [comments]));
}
export function resolveAutoAgentProvider(routing: ResolvedCLIConfig['agentProviderRouting']['auto'], options: ResolveAutoProviderOptions): AutoProviderResolutionResult {
    return sharedHelperCall('resolveAutoAgentProvider', [routing, options]);
}
export function buildCiFixPrompt(prNumber: string | number, checks: readonly CiFixCheck[], branch?: string, logExcerpt?: string, others: CiFixOtherChecks = {}): string {
    return fromUnits(sharedHelperCall<number[]>('buildCiFixPrompt', [String(prNumber), checks, branch, logExcerpt, others]));
}
export function buildConflictRepairPrompt(args: { prNumber: string | number; prKey: string; headRef: string; headSha: string; baseRef?: string; baseSha: string }): string {
    return fromUnits(sharedHelperCall<number[]>('buildConflictRepairPrompt', [{ ...args, prNumber: String(args.prNumber) }]));
}
