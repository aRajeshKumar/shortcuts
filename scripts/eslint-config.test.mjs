import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { ESLint } from "eslint";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("TypeScript sources are linted by the flat config", async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    const [result] = await eslint.lintText("if (1 == 1) console.log('x');\n", {
        filePath: join(repoRoot, "packages/coc-core/src/__eslint-probe.ts"),
    });
    const ruleIds = result.messages.map((message) => message.ruleId);
    assert.ok(ruleIds.includes("eqeqeq"), `eqeqeq did not fire: ${ruleIds.join(", ")}`);
    assert.ok(ruleIds.includes("curly"), `curly did not fire: ${ruleIds.join(", ")}`);
});
