/** Tests for what the `coc` script says to the user. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { printError, printInfo } from '../src/logger';

describe('what the coc script says', () => {
    let stderr: ReturnType<typeof vi.spyOn>;

    beforeEach(() => { stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true); });
    afterEach(() => { stderr.mockRestore(); });

    it.each([['an error', printError], ['a note', printInfo]])('writes %s to stderr', (_, print) => {
        print('something');
        expect(stderr).toHaveBeenCalledTimes(1);
        expect(stderr.mock.calls[0][0]).toMatch(/something\n$/);
    });
});
