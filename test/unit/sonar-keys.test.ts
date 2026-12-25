import assert from "node:assert/strict";
import { test } from "node:test";
import { sonarKeys } from "../../src/scan/lint/sonar-keys.ts";
import rules from "../sonar-rules.json" with { type: "json" };

// `sonar-rules.json` holds the rules of the "Sonar way comprehensive" profiles for
// TypeScript and JavaScript that ESLint can run, as SonarQube Cloud listed them for
// https://github.com/nguyennhutien/csszyx at cb8b69a5.
test("every rule of a SonarQube Cloud profile maps to its ESLint rule and back", () => {
    const keys = sonarKeys();
    for (const [id, rule] of Object.entries(rules)) {
        assert.equal(keys.rule(`typescript:${id}`), rule, id);
        assert.equal(keys.rule(`javascript:${id}`), rule, id);
        assert.equal(keys.key("src/a.mts", rule), `typescript:${id}`);
        assert.equal(keys.key("src/a.jsx", rule), `javascript:${id}`);
    }
});

test("a pair from the caller replaces a shipped pair for its language only", () => {
    const keys = sonarKeys([{ key: "typescript:S7755", rule: "demo/at" }]);
    assert.equal(keys.rule("typescript:S7755"), "demo/at");
    assert.equal(keys.key("a.ts", "demo/at"), "typescript:S7755");
    assert.equal(keys.key("a.ts", "unicorn/prefer-at"), undefined);
    assert.equal(keys.key("a.js", "unicorn/prefer-at"), "javascript:S7755");
    assert.equal(keys.rule("typescript:S0"), undefined);
    const shared = sonarKeys([{ key: "javascript:S1764", rule: "eqeqeq" }]);
    assert.equal(shared.key("a.js", "eqeqeq"), "javascript:S1764");
    assert.equal(shared.key("a.ts", "eqeqeq"), "typescript:S1440");
});

test("rules of plugins Nuot does not ship keep the prefix those plugins document", () => {
    const keys = sonarKeys();
    assert.equal(keys.key("a.tsx", "@stylistic/max-len"), "typescript:S103");
    assert.equal(keys.key("a.ts", "nuot/no-void-result"), undefined);
});
