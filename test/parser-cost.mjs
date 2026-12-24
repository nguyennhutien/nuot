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
    deep();
    // The process clock can include CPU from other Node threads. Take the
    // median of paired samples and reverse the order in the middle pair.
    const firstBaseline = cost(shallow);
    const first = cost(deep) / firstBaseline;
    const second = cost(deep) / cost(shallow);
    const thirdBaseline = cost(shallow);
    const third = cost(deep) / thirdBaseline;
    const ratios = [first, second, third];
    const [, ratio] = [...ratios].sort((a, b) => a - b);
    // Retrying the rest of the input at every level can cost hundreds of times more.
    const samples = ratios.map((sample) => sample.toFixed(2)).join(", ");
    const result = `${file} took ${ratio.toFixed(2)}x the CPU at twice the depth (samples: ${samples})`;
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

// An unclosed async call can be retried as an arrow at every level.
checkGrowth("async.ts", 7, (depth) => {
    const source = `x = ${"async (() => (await = ".repeat(depth)}1;`;
    return () => assert.throws(() => patterns("async.ts", source), /Unclosed parenthesis/);
});
