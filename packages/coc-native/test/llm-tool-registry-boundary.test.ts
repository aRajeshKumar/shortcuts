/**
 * N-API boundary tests for the LLM tool registry.
 *
 * `rust/core/tests/llm_tool_registry.rs` pins the Rust core against the
 * TypeScript it replaced. This replays the same golden through the wrapper,
 * so tables, settings lists and summaries are compared as `JSON.stringify`
 * text (key order included) the way callers and the settings page see them.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    filterApprovalRequiredLlmToolNames, filterRemovedLlmToolNames, isLlmToolApprovalGateable, isRemovedLlmToolName,
    isScriptableLlmTool,
} from '../src/llm-tool-registry';

/* eslint-disable @typescript-eslint/no-explicit-any */
const golden: any = JSON.parse(
    readFileSync(join(__dirname, '../rust/core/tests/fixtures/llm_tool_registry/golden.json'), 'utf8'),
);

describe('LLM tool registry across the native boundary', () => {
    it('answers the name rules', () => {
        for (const c of golden.names) {
            expect(isScriptableLlmTool(c.name), c.name).toBe(c.scriptable);
            expect(isRemovedLlmToolName(c.name), c.name).toBe(c.removed);
            expect(isLlmToolApprovalGateable(c.name), c.name).toBe(c.gateable);
        }
        for (const c of golden.nameLists) {
            expect(filterRemovedLlmToolNames(c.names)).toEqual(c.withoutRemoved);
            expect(filterApprovalRequiredLlmToolNames(c.names)).toEqual(c.approvalRequired);
        }
    });
});
