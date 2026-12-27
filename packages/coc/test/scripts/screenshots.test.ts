import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chooseServer, pictureName, readOptions } from '../../scripts/screenshots.mjs';

describe('the screenshot command', () => {
    it('takes a desktop picture in light mode of each address unless told otherwise', () => {
        const options = readOptions(['#projects', 'repos/{project}']);
        expect(options.addresses).toEqual(['projects', 'repos/{project}']);
        expect(options.sizes).toEqual([{ name: 'desktop', width: 1280, height: 800 }]);
        expect(options.themes).toEqual(['light']);
        expect(options.build).toBe(true);
    });

    it('reads several sizes and themes', () => {
        const options = readOptions(['--size', 'phone,900x700', '--theme', 'light,dark', '--no-build', 'inbox']);
        expect(options.sizes.map(({ width, height }) => [width, height])).toEqual([[390, 844], [900, 700]]);
        expect(options.themes).toEqual(['light', 'dark']);
        expect(options.build).toBe(false);
    });

    it.each([
        [[], /Name an address/],
        [['--script', 'a.mjs', 'inbox'], /not both/],
        [['--size', 'watch', 'inbox'], /Unknown size "watch"/],
        [['--size', '0x5', 'inbox'], /Unknown size/],
        [['--theme', 'blue', 'inbox'], /Unknown theme "blue"/],
    ])('says what is wrong with %j', (args, message) => {
        expect(() => readOptions(args)).toThrow(message);
    });

    it('names a picture after its address', () => {
        expect(pictureName('repos/{project}/git')).toBe('repos-project-git');
        expect(pictureName('')).toBe('home');
    });
});

describe('the server for the screenshots', () => {
    let dir: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshots-test-')); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('is the named one, else the newest built here, else the one that runs the thread', () => {
        const [old, recent, missing] = ['old', 'recent', 'missing'].map(name => path.join(dir, name));
        fs.writeFileSync(old, '');
        fs.writeFileSync(recent, '');
        fs.utimesSync(old, 1, 1);
        const running = { COC_RUNNING_SERVER: '/running' };
        expect(chooseServer({ ...running, COC_SERVER_BIN: '/named' }, [old]).file).toBe('/named');
        expect(chooseServer(running, [old, recent, missing]).file).toBe(recent);
        expect(chooseServer(running, [missing]).file).toBe('/running');
        expect(() => chooseServer({}, [missing])).toThrow(/No coc-server to run/);
    });
});
