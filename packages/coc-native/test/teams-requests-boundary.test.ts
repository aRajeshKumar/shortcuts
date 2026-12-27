/**
 * N-API boundary tests for requests made in Teams chats.
 *
 * `rust/core/tests/teams_requests.rs` pins the Rust to the TypeScript it
 * replaced; this checks what the wrapper adds: untyped events, missing
 * values, pages with a cursor, and errors by type.
 */

import { describe, expect, it, vi } from 'vitest';
import {
    createTeamsReactionAdmission, isTeamsCommandChat, isTeamsSourceMessageId, normalizeTeamsRobotReaction,
    teamsOwnCommandPrompt, teamsOwnCommandRefusal, teamsOwnCommandReplyParts,
} from '../src/teams-requests';
import type { TeamsIc3Message } from '../src/sdks';

const account = { tenantId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
const chatId = '48:notes';
const now = Date.parse('2026-10-06T12:00:00Z');
const message = (messageId: string, patch: Partial<TeamsIc3Message> = {}): TeamsIc3Message => ({
    chatId, messageId, createdAt: '2026-10-06T12:00:00.000Z', modifiedAt: '2026-10-06T12:00:00.000Z',
    authorKind: 'user', authorId: account.userId, text: '@coc hi', deleted: false,
    textTruncated: false, htmlTruncated: false, attachments: [], ...patch,
});

describe('Teams requests boundary', () => {
    it('checks ids of any type', () => {
        expect([chatId, 48, undefined].map(isTeamsCommandChat)).toEqual([true, false, false]);
        expect(['1', '', null].map(isTeamsSourceMessageId)).toEqual([true, false, false]);
    });

    it('reads a reaction event and admits it once', () => {
        const mri = `8:orgid:${account.userId}`;
        const emotions = [{ key: 'smilerobot', users: [{ mri, time: now }] }];
        const result = normalizeTeamsRobotReaction({ conversationId: chatId, messageId: '1', eventTime: now, emotions });
        expect(result).toEqual({
            kind: 'evidence', evidence: { conversationId: chatId, messageId: '1', eventAt: now, robotUsers: [{ mri, addedAt: now }] },
        });
        if (result.kind !== 'evidence') return;
        const admit = createTeamsReactionAdmission(account, now - 1);
        expect(admit(result.evidence, now)).toEqual({
            admitted: true, requestId: expect.stringMatching(/^teams-reaction-[0-9a-f]{64}$/), conversationId: chatId, messageId: '1',
        });
        expect(admit(result.evidence, now)).toEqual({ admitted: false, reason: 'duplicate' });
    });

    it('takes the current time by default', () => {
        vi.useFakeTimers({ now });
        try {
            const admit = createTeamsReactionAdmission(account, now - 1);
            expect(admit({ conversationId: chatId, messageId: '1', eventAt: now, robotUsers: [] }))
                .toEqual({ admitted: false, reason: 'absent' });
        } finally { vi.useRealTimers(); }
    });

    it('ignores an event without its time, reactions or ids', () => {
        const event = { conversationId: chatId, messageId: '1', eventTime: now, emotions: undefined };
        expect(normalizeTeamsRobotReaction(event)).toEqual({ kind: 'ignored', reason: 'invalid-emotions' });
        expect(normalizeTeamsRobotReaction({ ...event, eventTime: undefined }))
            .toEqual({ kind: 'ignored', reason: 'invalid-event-time' });
        expect(normalizeTeamsRobotReaction({ ...event, messageId: 1 as unknown as string }))
            .toEqual({ kind: 'ignored', reason: 'unsupported-source' });
        expect(() => createTeamsReactionAdmission({ ...account, userId: 'x' }, now))
            .toThrow('Invalid Teams reaction admission session.');
    });

    it('recognizes a command and lays out its reply', () => {
        const chat = { chatId, kind: 'self' };
        expect(teamsOwnCommandRefusal(account, chat, message('1'))).toBeUndefined();
        expect(teamsOwnCommandRefusal(account, chat, message('1', { deleted: true }))).toBe('edited-or-deleted');
        expect([teamsOwnCommandPrompt('@coc hi '), teamsOwnCommandPrompt('hi')]).toEqual(['hi', undefined]);
        const replyTo = { kind: 'quote', messageId: '1', text: '@coc hi' } as const;
        expect(teamsOwnCommandReplyParts(replyTo, 'request-1', 'Hello')).toEqual([
            expect.stringMatching(/^<blockquote [^>]*itemid="1"><p>@coc hi<\/p><\/blockquote>.*Hello/s),
        ]);
        for (const target of [undefined, { ...replyTo, kind: 'other' }, { ...replyTo, messageId: 'x' }]) {
            expect(() => teamsOwnCommandReplyParts(target as never, 'r', 'x')).toThrow(TypeError);
        }
    });
});
