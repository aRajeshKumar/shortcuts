import { describe, expect, it } from 'vitest';
import { plainChatFailure, SANDBOX_CLOSED_MESSAGE } from '../../src/coc/sandbox-closed';

describe('plainChatFailure', () => {
    it.each([
        'Error: Copilot SDK error: Working directory /Users/me/.coc/sandboxes/sb2e6889b7f881 does not exist or is not a directory.',
        'Copilot SDK error: Working directory /Users/me/.coc/sandboxes/sb2e6889b7f881/app does not exist or is not a directory.',
        'Error: Working directory C:\\Users\\me\\.coc\\sandboxes\\sb2e6889b7f881\\app does not exist or is not a directory',
    ])('words an old missing sandbox folder failure plainly: %s', text => {
        expect(plainChatFailure(text)).toBe(SANDBOX_CLOSED_MESSAGE);
    });

    it('removes repeated provider and execution wrappers', () => {
        expect(plainChatFailure('Copilot SDK error: Copilot session error: Execution failed: Request timed out'))
            .toBe('Request timed out');
        expect(plainChatFailure('Error: Copilot SDK error: Copilot session error: You have exceeded your monthly quota'))
            .toBe('You have exceeded your monthly quota');
        expect(plainChatFailure('Execution failed: Copilot session error: Permission denied'))
            .toBe('Permission denied');
    });

    it('leaves other text alone, including wrapper words that do not start the failure', () => {
        const other = 'Error: Copilot SDK error: Working directory /work/app does not exist or is not a directory.';
        expect(plainChatFailure(other))
            .toBe('Working directory /work/app does not exist or is not a directory.');
        expect(plainChatFailure('Error: rate limited')).toBe('Error: rate limited');
        expect(plainChatFailure('The reply mentioned Copilot SDK error: but did not fail.'))
            .toBe('The reply mentioned Copilot SDK error: but did not fail.');
        expect(plainChatFailure(undefined)).toBeUndefined();
        expect(plainChatFailure('')).toBe('');
    });
});
