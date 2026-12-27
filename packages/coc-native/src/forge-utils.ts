import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = [
    'forgeCompareVersions', 'forgeMessagePreview', 'forgeReplyPreview', 'forgeFinalReplyText',
    'forgeLatestNoteText',
] as const;

export type NativeForgeUtilsAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function isForgeUtilsAddon(addon: unknown): addon is NativeForgeUtilsAddon {
    const candidate = addon as NativeForgeUtilsAddon | null;
    return !!candidate && FUNCTIONS.every(name => typeof candidate[name] === 'function');
}

export function loadNativeForgeUtils(): NativeForgeUtilsAddon {
    const addon = loadNativeAddon();
    if (isForgeUtilsAddon(addon)) return addon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the forge utils capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** -1, 0 or 1; undefined when either side is not a `major[.minor[.patch]]` version. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
    if (typeof a !== 'string' || typeof b !== 'string') return undefined;
    return (loadNativeForgeUtils().forgeCompareVersions(a, b) ?? undefined) as -1 | 0 | 1 | undefined;
}

/** A one-line, markdown-stripped preview, or undefined when nothing visible is left. */
export function computeMessagePreview(content: string | undefined | null, maxLength: number = 120): string | undefined {
    return loadNativeForgeUtils().forgeMessagePreview(content, maxLength) ?? undefined;
}

export function computeReplyPreview(content: string | undefined | null): string | undefined {
    return loadNativeForgeUtils().forgeReplyPreview(content) ?? undefined;
}

type TurnRecord = Record<string, unknown>;

/**
 * The final answer of a chat's latest run: the text after its last real tool
 * call, or its successful task_complete summary; '' when its last response has
 * none (still streaming, interrupted, or it ended on a tool). Undefined when
 * `turns` holds no response to the latest request. A message steered into a
 * running response does not start a new request.
 */
export function finalReplyText(turns: readonly object[]): string | undefined {
    return loadNativeForgeUtils().forgeFinalReplyText(turns as TurnRecord[]) ?? undefined;
}

/**
 * What a running chat last said: the newest finished note of its latest
 * response, else the previous request's final answer (or newest note); ''
 * when there is none.
 */
export function latestNoteText(turns: readonly object[]): string {
    return loadNativeForgeUtils().forgeLatestNoteText(turns as TurnRecord[]);
}
