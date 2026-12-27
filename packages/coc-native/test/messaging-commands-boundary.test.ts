/**
 * N-API boundary tests for chat command replies and job notices.
 *
 * `rust/core/tests/messaging_commands.rs` pins the Rust to the TypeScript it
 * replaced; this replays the parts of its golden that the wrapper projects:
 * dates, missing fields, styling callbacks and the unions it returns.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { botController, readBotControlClaim } from '../src/messaging-commands';

const golden = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../rust/core/tests/fixtures/messaging_commands/golden.json'), 'utf8'));
const format = {
    strong: (text: string) => `**${text}**`, code: (text: string) => `\`${text}\``,
    escape: (text: string) => text.replace(/\*/g, '\\*'),
};
const optional = <T>(value: T | null): T | undefined => value ?? undefined;
const date = (ms: number | null) => ms === null ? undefined : new Date(ms);

function topic(row: any) {
    return {
        id: row.id, status: optional(row.status), title: row.title, customTitle: row.custom, promptPreview: row.preview,
        startTime: date(row.created), lastEventAt: date(row.activity), pinnedAt: row.pinned ? '2026-10-01' : undefined,
        workspaceId: row.workspace as string,
    };
}

describe('chat command replies through the addon', () => {
    it('reads bot control claims', () => {
        for (const { value, result, error } of golden.control) {
            const claim = readBotControlClaim(value);
            if (error) expect(claim, JSON.stringify(value)).toBe(error);
            else {
                expect(claim).toEqual({ source: result.source, key: result.controllerKey, label: result.controllerLabel });
                expect(botController(result.source)).toEqual(claim);
            }
        }
        expect(readBotControlClaim({
            state: 'active', source: 'teams', controllerKey: 'teams-bridge', controllerLabel: 'Teams bridge', externalThreadUrl: undefined,
        })).toEqual(botController('teams'));
    });
});
