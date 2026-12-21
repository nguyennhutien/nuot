// Lines under src/ and engine/src/ that differ from the merge base and that no
// test ran.
//
//   node scripts/patch-coverage.ts [--base=<ref>] [--report=<lcov>]...
//
// `pnpm run coverage` writes the reports and then runs this. Node writes two:
// the tests that spawn the built CLI, mapped back to src/ through source maps,
// and the tests that import src/ directly. In one run Node merged the two views
// of the same file badly, and lines the CLI ran read as unrun. llvm-cov writes
// the engine's (scripts/coverage-engine.sh). The default base is origin/main.
// Exits 0 when every changed line a test could reach ran, 1 when some did not,
// 2 when an input is missing.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Lines that compile to no JavaScript: a type-only import and a shebang. Node's
 * report gives them zero hits when they are the first line of a file, because
 * no source-map segment points at them.
 */
const NOT_EMITTED = /^\s*(?:import type |#!)/;

/**
 * Whether the gate measures a file. `wasm.rs` compiles only for wasm32, where
 * llvm-cov has no profiler runtime; the CLI tests run it through the Wasm engine.
 */
export function measuredFile(file: string) {
    return (
        /^src\/.*\.ts$/.test(file) ||
        (/^engine\/src\/.*\.rs$/.test(file) && file !== "engine/src/wasm.rs")
    );
}

/** Hit counts per file and line from an lcov report, paths relative to `root`. */
export function readLcov(text: string, root: string) {
    const hits = new Map<string, Map<number, number>>();
    let lines = new Map<number, number>();
    for (const line of text.split("\n")) {
        if (line.startsWith("SF:")) {
            const file = path
                .relative(root, path.resolve(root, line.slice(3)))
                .split(path.sep)
                .join("/");
            lines = hits.get(file) ?? new Map();
            hits.set(file, lines);
        } else if (line.startsWith("DA:")) {
            const [number = 0, count = 0] = line.slice(3).split(",").map(Number);
            lines.set(number, Math.max(count, lines.get(number) ?? 0));
        }
    }
    return hits;
}

/** Added and edited line numbers in a `git diff -U0` of one file. */
export function addedLines(diff: string) {
    const lines: number[] = [];
    for (const [, start, length = "1"] of diff.matchAll(/^@@ .*? \+(\d+)(?:,(\d+))? @@/gm)) {
        for (let offset = 0; offset < Number(length); offset++) lines.push(Number(start) + offset);
    }
    return lines;
}

/**
 * For each changed file, how many changed lines the report counts and which of
 * those have no hits. A file absent from the report never loaded, so every
 * changed line in it is missed.
 */
export function patchCoverage(
    changed: Map<string, number[]>,
    hits: Map<string, Map<number, number>>,
    sourceOf: (file: string) => string[],
) {
    return [...changed].map(([file, lines]) => {
        const source = sourceOf(file);
        const emitted = lines.filter((n) => !NOT_EMITTED.test(source[n - 1] ?? ""));
        const counts = hits.get(file);
        const measured = counts ? emitted.filter((n) => counts.has(n)) : emitted;
        const missed = measured.filter((n) => !counts?.get(n));
        return { file, measured: measured.length, missed };
    });
}

function main(argv: string[]) {
    const option = (name: string, fallback: string) =>
        argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
    const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
    const named = argv.filter((arg) => arg.startsWith("--report=")).map((arg) => arg.slice(9));
    const reports = named.length > 0 ? named : ["coverage/lcov.info"];
    const missing = reports.find((report) => !existsSync(report));
    if (missing) {
        console.error(`No coverage report at ${missing}. Run pnpm run coverage first.`);
        return 2;
    }
    let base: string;
    try {
        base = git("merge-base", option("base", "origin/main"), "HEAD").trim();
    } catch {
        console.error("Cannot find a merge base. Fetch the base or pass --base=<ref>.");
        return 2;
    }
    const changed = new Map<string, number[]>();
    for (const file of git("diff", "--name-only", "--diff-filter=AM", base, "--").split("\n")) {
        if (measuredFile(file)) changed.set(file, addedLines(git("diff", "-U0", base, "--", file)));
    }
    for (const file of git("ls-files", "--others", "--exclude-standard").split("\n")) {
        if (!measuredFile(file)) continue;
        const count = readFileSync(file, "utf8").split("\n").length;
        changed.set(
            file,
            Array.from({ length: count }, (_, index) => index + 1),
        );
    }
    // A line counts as run when any report saw it run.
    const lcov = reports.map((report) => readFileSync(report, "utf8")).join("\n");
    const hits = readLcov(lcov, process.cwd());
    const results = patchCoverage(changed, hits, (file) => readFileSync(file, "utf8").split("\n"));
    let measured = 0;
    let missed = 0;
    for (const result of results) {
        measured += result.measured;
        missed += result.missed.length;
        if (result.missed.length > 0) console.log(`${result.file}: ${result.missed.join(",")}`);
    }
    console.log(`Changed lines run by a test: ${measured - missed} of ${measured}.`);
    return missed > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = main(process.argv.slice(2));
}
