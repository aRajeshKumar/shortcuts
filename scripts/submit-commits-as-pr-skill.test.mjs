import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import yaml from "js-yaml";

test("submit-commits-as-pr has valid discovery metadata and a bounded body", () => {
    const file = new URL("../.github/skills/submit-commits-as-pr/SKILL.md", import.meta.url);
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
    assert.ok(match);
    const { name, description } = yaml.load(match[1]);
    assert.equal(name, "submit-commits-as-pr");
    assert.ok(description.length > 0 && description.length <= 1024);
    assert.ok(match[2].split("\n").length < 500);
});
