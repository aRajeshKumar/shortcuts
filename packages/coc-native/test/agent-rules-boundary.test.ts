import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
    findClaudeCatalogModel, getCopilotContextTierForModel, loadNativeAgentRules, resolveModelForProvider,
} from '../src/agent-rules';

interface GoldenCase { op: string; args: unknown; answer?: unknown; error?: string }
const fixture = (name: string) => JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'rust', 'core', 'tests', 'fixtures', name, 'golden.json'), 'utf8'),
);
const golden: GoldenCase[] = [...fixture('agent_rules'), ...fixture('agent_tools'), ...fixture('agent_wsl'), ...fixture('agent_sessions'), ...fixture('claude_query').rules, ...fixture('codex_service').rules];

describe('agent rules through the addon', () => {
    it('answers every recorded case as the TypeScript did', () => {
        const { agentRule } = loadNativeAgentRules();
        for (const { op, args, answer, error } of golden) {
            if (error !== undefined) {
                expect(() => agentRule(op, JSON.stringify(args)), `${op} ${JSON.stringify(args)}`).toThrow(error);
                continue;
            }
            expect(agentRule(op, JSON.stringify(args)) ?? undefined, `${op} ${JSON.stringify(args)}`).toBe(JSON.stringify(answer));
        }
    });

    it('returns the caller\'s own catalog entry', () => {
        const catalog = [{ id: 'default', description: 'Sonnet 4.6' }, { id: 'opus' }];
        expect(findClaudeCatalogModel(catalog, 'claude-opus-4-7')).toBe(catalog[1]);
        expect(findClaudeCatalogModel(catalog, 'gpt-5.5')).toBeUndefined();
    });

    it('handles absent models', () => {
        expect(resolveModelForProvider('claude', undefined)).toEqual({ coerced: false });
        expect(getCopilotContextTierForModel(undefined)).toBeUndefined();
    });
});
