import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNativeAddon, NativeAddonLoadError } from '../src/loader';
import * as native from '../src/forge-utils';

vi.mock('../src/loader', async importOriginal => {
    const original = await importOriginal<typeof import('../src/loader')>();
    return { ...original, loadNativeAddon: vi.fn() };
});

beforeEach(() => {
    vi.mocked(loadNativeAddon).mockReturnValue({});
});

describe('forge utils capability loading', () => {
    it('rejects an old addon with no TypeScript fallback', () => {
        expect(() => native.compareVersions('1', '2')).toThrow(/forge utils capability/);
        expect(() => native.computeMessagePreview('x')).toThrow(/forge utils capability/);
    });

    it('preserves missing binary errors', () => {
        vi.mocked(loadNativeAddon).mockImplementation(() => {
            throw new NativeAddonLoadError('missing fixture binary');
        });
        expect(() => native.computeReplyPreview('x')).toThrow(/missing fixture binary/);
    });
});
