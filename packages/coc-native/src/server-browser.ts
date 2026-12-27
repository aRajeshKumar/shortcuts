/**
 * Finding the Chrome or Chromium the server's own browser starts
 * (`rust/core/src/server_browser`).
 */

import * as os from 'node:os';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export interface NativeServerBrowserAddon {
    serverBrowserRun: typeof Bindings.serverBrowserRun;
}

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeServerBrowser(): NativeServerBrowserAddon {
    const addon = loadNativeAddon() as unknown as NativeServerBrowserAddon | null;
    if (typeof addon?.serverBrowserRun === 'function') return addon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the server browser capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

function run<T>(op: { op: string } & Record<string, unknown>): T {
    return JSON.parse(loadNativeServerBrowser().serverBrowserRun(JSON.stringify(op))) as T;
}

/** The variables that say where a browser is. */
const BROWSER_VARIABLES = ['COC_BROWSER_PATH', 'PATH', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA', 'PLAYWRIGHT_BROWSERS_PATH'];

/** The Chrome or Chromium installed on this machine; throws a message saying how to get one. */
export function findChromium(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
    // Read by name, since Windows finds a variable in any case.
    return run({ op: 'findChromium', platform, env: Object.fromEntries(BROWSER_VARIABLES.map(name => [name, env[name]])), home });
}
