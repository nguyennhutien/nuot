import assert from "node:assert/strict";
import { patterns } from "../dist/scan/patterns.js";

// Node 22 needs the process clock. Only this probe runs in the child.
const cpu = process.threadCpuUsage ?? process.cpuUsage;

function cost(scan) {
    const start = cpu();
    let calls = 0;
    let elapsed;
    // A single scan can take less than one tick of the CPU clock.
    do {
        scan();
        calls++;
        const { user, system } = cpu(start);
        elapsed = user + system;
    } while (elapsed < 30_000 && calls < 10_000);
    assert.ok(elapsed > 0, "CPU clock did not advance");
    return elapsed / calls;
}

function checkGrowth(file, depth, makeScan) {
    const shallow = makeScan(depth);
    const deep = makeScan(depth * 2);
    shallow();
    const baseline = cost(shallow);
    const ratio = cost(deep) / baseline;
    // Retrying the rest of the input at every '<' costs hundreds of times more.
    const result = `${file} took ${ratio.toFixed(2)}x the CPU at twice the depth`;
    assert.ok(ratio < 8, result);
    console.log(result);
}

for (const file of ["nested.ts", "nested.tsx"]) {
    checkGrowth(file, 9, (depth) => {
        const prefix = `const x = ${"[a<(b = ".repeat(depth)}`;
        const source = `function send() {}\n${prefix}send()${")]".repeat(depth)};`;
        return () => {
            // A skipped subtree would be fast too. Require the innermost finding.
            const hits = patterns(file, source);
            assert.equal(hits.length, 1);
            assert.equal(hits[0].ruleId, "nuot/no-void-result");
            assert.equal(hits[0].line, 2);
            assert.equal(hits[0].column, prefix.length + 1);
        };
    });
}

// Failed type argument guesses can also nest without an arrow parameter.
checkGrowth("nested.mts", 6, (depth) => {
    const source = "t<({[".repeat(depth);
    return () => assert.throws(() => patterns("nested.mts", source), /Unexpected token/);
});
