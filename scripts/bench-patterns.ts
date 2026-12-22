// Measure the time a local user waits for a fresh CLI process. Generate the
// working tree outside the timed section and check every reported file and id.
// Force each backend so a missing addon cannot time Wasm twice.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { clearGitHookEnvironment } from "./git-fixtures.ts";
import { patternCases } from "./pattern-cases.ts";

clearGitHookEnvironment();

const root = mkdtempSync(path.join(tmpdir(), "nuot-bench-"));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const wasm = readFileSync(new URL("../dist/scan/patterns.wasm", import.meta.url));
console.log(`Wasm: ${wasm.length} bytes, ${gzipSync(wasm, { level: 9 }).length} gzip`);
const expected: string[] = [];

function measure(engine: string) {
    const start = performance.now();
    const result = spawnSync(process.execPath, [cli, "all", "--patterns", "--review"], {
        cwd: root,
        env: { ...process.env, NUOT_ENGINE: engine },
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
    });
    const elapsed = performance.now() - start;
    assert.equal(result.status, 1, result.stderr);
    const actual = Array.from(
        result.stdout.matchAll(/^(.+):\d+:\d+ (nuot\/\S+)/gm),
        ([, file, rule]) => `${file} ${rule}`,
    );
    assert.deepEqual(actual.sort(), expected);
    return elapsed;
}

try {
    execFileSync("git", ["init", "-q", root]);
    let written = 0;
    let seed = 71;
    for (const size of [100, 1000, 10000]) {
        while (written < size) {
            seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
            const { source, expected: ids } = patternCases[seed % patternCases.length];
            const file = `example-${written++}.tsx`;
            writeFileSync(path.join(root, file), `// sample ${seed}\n${source}\n`);
            for (const id of ids) expected.push(`${file} nuot/${id}`);
        }
        expected.sort();
        const native = measure("native");
        const fallback = measure("wasm");
        console.log(
            `${size} files, ${expected.length} results, native ${native.toFixed()} ms, Wasm ${fallback.toFixed()} ms, ${(fallback / native).toFixed(2)}x`,
        );
    }
} finally {
    rmSync(root, { recursive: true, force: true });
}
