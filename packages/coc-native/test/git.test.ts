/**
 * Capability-layer tests: git is one capability of the addon, so it has to fail
 * on its own terms when the addon is missing *or* when a loaded binary predates
 * the capability — without the loader knowing it exists.
 *
 * Both are hard failures with no opt-out.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadNativeGit } from '../src/git';
import { NativeAddonLoadError, resetNativeAddonCache } from '../src/loader';

const ENV_KEYS = ['COC_NATIVE', 'COC_NATIVE_PATH'] as const;
let saved: Record<string, string | undefined>;
let dir: string;

beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
    for (const key of ENV_KEYS) delete process.env[key];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-native-git-capability-'));
    resetNativeAddonCache();
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
    resetNativeAddonCache();
});

/** Point the loader at a JavaScript stand-in for the addon. */
function useAddon(source: string): string {
    const file = path.join(dir, 'stub.js');
    fs.writeFileSync(file, source);
    process.env.COC_NATIVE_PATH = file;
    return file;
}

describe('when the capability is missing', () => {
    it('names the binary and the fix', () => {
        const file = useAddon('module.exports = { someOtherCapability: () => 1 };');
        let message = '';
        try {
            loadNativeGit();
        } catch (err) {
            message = (err as Error).message;
        }
        expect(message).toContain(file);
        expect(message).toContain('npm run build:native -w packages/coc-native');
        expect(message).not.toContain('COC_NATIVE=0');
    });
});

describe('when no binary loaded', () => {
    it('propagates the loader failure rather than degrading', () => {
        process.env.COC_NATIVE_PATH = path.join(dir, 'absent.node');
        expect(() => loadNativeGit()).toThrow(NativeAddonLoadError);
    });
});

it.each(['execGit', 'gitLogCommits', 'openGitPatchStore'])('rejects a binary missing %s', (name) => {
    const real = loadNativeGit();
    useAddon(`module.exports = { ${Object.keys(real).filter(key => key !== name).map(key => `${key}: () => 1`).join(', ')} };`);
    resetNativeAddonCache();
    expect(() => loadNativeGit()).toThrow('npm run build:native');
});
