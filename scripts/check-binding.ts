import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { type Analyze, hostKey } from "../src/scan/native.ts";
import { patternCases } from "./pattern-cases.ts";

const require = createRequire(import.meta.url);
const dir = path.resolve(process.argv[2]);
const pkg = require(path.join(dir, "package.json"));
assert.equal(pkg.name, `@nuot/binding-${hostKey()}`);
assert.equal(pkg.version, require("../package.json").version);
const { analyze }: { analyze: Analyze } = require(dir);
for (const { file, source, expected } of patternCases) {
    const result: { Ok: { rule: string }[] } = JSON.parse(analyze(file, source));
    assert.deepEqual(
        result.Ok.map((finding) => finding.rule),
        expected,
        source,
    );
}
console.log(`${pkg.name}: ${patternCases.length} cases passed`);
