/**
 * Changes to the settings files: `config.yaml` and the `preferences.json`
 * files. Anyone may read them directly: a write replaces a file atomically
 * and nothing is cached (`rust/core/src/settings_files.rs`).
 */

import * as fs from 'node:fs';

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

function loadSwap(): typeof Bindings.swapSettingsFile {
    const addon = loadNativeAddon() as { swapSettingsFile?: typeof Bindings.swapSettingsFile } | null;
    if (typeof addon?.swapSettingsFile === 'function') {return addon.swapSettingsFile;}
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export settings file writes.\n` +
        'Rebuild it with `npm run build:native:core -w packages/coc-native`.',
    );
}

/** How often a change is computed again when other writes keep getting in first. */
const MAX_ATTEMPTS = 20;

/**
 * Replace a settings file with what `change` makes of its text (`undefined`:
 * there is no file). The file is written only if it still holds that text;
 * else `change` runs again on the new one, so no change undoes another.
 */
export async function changeSettingsFile(filePath: string, change: (text: string | undefined) => string): Promise<void> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const expected = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : undefined;
        const content = change(expected);
        if (loadSwap()(filePath, expected, content)) {return;}
    }
    throw new Error(`${filePath} kept changing, so it was not saved`);
}
