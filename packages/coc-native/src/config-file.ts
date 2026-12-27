/**
 * The config file's rules, natively (`rust/core/src/config_file`): checking a
 * config, and where each setting comes from.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import type { CLIConfig } from './shared-config';

/** The slice of the addon this capability needs. */
export interface NativeConfigFileAddon {
    configFileRun: typeof Bindings.configFileRun;
}

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeConfigFile(): NativeConfigFileAddon {
    const addon = loadNativeAddon() as unknown as NativeConfigFileAddon | null;
    if (typeof addon?.configFileRun === 'function') return addon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the config file capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

function run<T>(op: { op: string } & Record<string, unknown>): T {
    return JSON.parse(loadNativeConfigFile().configFileRun(JSON.stringify(op))) as T;
}

/** The config with its known keys first; throws an error that lists every problem. */
export function validateConfigFile(config: unknown): CLIConfig {
    return run({ op: 'validate', config });
}

/** Where each of those comes from, given the file's config. */
export function configSources(config: CLIConfig | undefined): Record<string, 'default' | 'file'> {
    return run({ op: 'sources', config });
}
