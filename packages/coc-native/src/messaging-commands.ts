/**
 * The identity a chat bridge saves on a conversation it controls, and finding
 * the workspace a chat command names. Answers are pinned by
 * `rust/core/tests/messaging_commands.rs`.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['findChatWorkspace', 'botController', 'validateBotControlClaim'] as const;

type NativeCommandsAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

let checked: unknown;

function native(): NativeCommandsAddon {
    const addon = loadNativeAddon() as unknown;
    if (addon !== checked) {
        const candidate = addon as NativeCommandsAddon | null;
        if (!candidate || !FUNCTIONS.every(name => typeof candidate[name] === 'function')) {
            throw new NativeAddonLoadError(
                `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the messaging command capability.\n` +
                    'The binary predates it — rebuild it with `npm run build:native -w packages/coc-native`.',
            );
        }
        checked = addon;
    }
    return addon as NativeCommandsAddon;
}

/** Stored and remote records can hold `null` for an unset field, which the addon rejects. */
const set = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

/** Resolves a workspace by 1-based list position, exact id, or case-insensitive name/id. */
export function findChatWorkspace<W extends { id: string; name?: string }>(
    workspaces: readonly W[], nameOrIndex: string,
): W | undefined {
    const index = native().findChatWorkspace(workspaces.map(({ id, name }) => ({ id, name: set(name) })), nameOrIndex);
    return typeof index === 'number' ? workspaces[index] : undefined;
}

/** A bridge's fixed identity in `metadata.botControl`. */
export interface BotController { source: 'teams' | 'whatsapp'; key: string; label: string }

export function botController(source: BotController['source']): BotController {
    return native().botController(source) as BotController;
}

/**
 * The controller saved control metadata names, or why it is invalid. A thread
 * URL still needs the owning workspace's authorization.
 */
export function readBotControlClaim(value: unknown): BotController | string {
    const claim = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
    const text = (key: string) => typeof claim[key] === 'string' ? claim[key] as string : undefined;
    return native().validateBotControlClaim({
        keys: Object.keys(claim), state: text('state'), source: text('source'),
        controllerKey: text('controllerKey'), controllerLabel: text('controllerLabel'),
        hasThreadUrl: claim.externalThreadUrl !== undefined, threadUrl: text('externalThreadUrl'),
    }) as BotController | string;
}
