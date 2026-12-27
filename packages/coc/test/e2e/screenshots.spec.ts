/** The screenshot command (`npm run screenshots`) takes pictures of the running dashboard. */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { safeRmSync } from '../helpers/safe-rm';

test('takes a picture of each address and joins them', () => {
    test.setTimeout(120_000);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-e2e-screenshots-'));
    try {
        const run = spawnSync(process.execPath, [path.resolve(__dirname, '../../scripts/screenshots.mjs'), '--no-build', '--out', out, 'projects', 'repos/{project}'], { encoding: 'utf8' });
        expect(run.status, run.stderr).toBe(0);
        expect(run.stderr).not.toContain('Page error');
        const files = ['projects-desktop-light.png', 'repos-project-desktop-light.png', 'all.png'].map(name => path.join(out, name));
        expect(run.stdout.trim().split(/\r?\n/)).toEqual(files);
        for (const file of files) {expect(fs.statSync(file).size).toBeGreaterThan(10_000);}
    } finally {
        safeRmSync(out);
    }
});
