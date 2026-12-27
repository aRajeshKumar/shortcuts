/**
 * The remote CoC servers this machine knows, natively
 * (`rust/core/src/remote_servers`): this server's identity, the repos and
 * chats they list, their sandbox capacity, and the actions agents run on them.
 *
 * The caller passes what a remote answered and applies the result.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export interface NativeRemoteServersAddon {
    remoteServersRun: typeof Bindings.remoteServersRun;
    serverIdentity: typeof Bindings.serverIdentity;
    shortHostName: typeof Bindings.shortHostName;
}

const ADDON_EXPORTS: readonly (keyof NativeRemoteServersAddon)[] = [
    'remoteServersRun',
    'serverIdentity',
    'shortHostName',
];

let cached: NativeRemoteServersAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeRemoteServers(): NativeRemoteServersAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_EXPORTS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeRemoteServersAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the remote servers capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** This installation's identity, made the first time: shared by all workspaces, whatever the transport. */
export function getOrCreateServerIdentity(dataDir: string): string {
    return loadNativeRemoteServers().serverIdentity(dataDir);
}
