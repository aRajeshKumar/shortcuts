import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { generateIcons } from './generate-icons.mjs';

test('generateIcons writes the supported SVG and PNG assets', async (t) => {
    const outDir = mkdtempSync(join(tmpdir(), 'coc-icons-'));
    t.after(() => rmSync(outDir, { recursive: true, force: true }));

    await generateIcons(outDir);

    assert.deepEqual(readdirSync(outDir).sort(), [
        'coc-icon-256x256.png',
        'coc-icon-512x512.png',
        'coc-icon.svg',
    ]);
    assert.match(readFileSync(join(outDir, 'coc-icon.svg'), 'utf8'), /^<svg /);

    for (const size of [256, 512]) {
        const metadata = await sharp(join(outDir, `coc-icon-${size}x${size}.png`)).metadata();
        assert.equal(metadata.format, 'png');
        assert.equal(metadata.width, size);
        assert.equal(metadata.height, size);
    }
});
