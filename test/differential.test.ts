// nuot against the tools it wraps, on generated source. ESLint with SonarJS and
// jscpd run directly on the same files are the oracle, computed in the test, so
// there is no stored answer to go stale. This checks nuot's own layer (config,
// file scope, filtering, output); it cannot see SonarJS drifting from Sonar.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import sonarjs from "eslint-plugin-sonarjs";
import { clearGitHookEnvironment } from "../scripts/git-fixtures.ts";

clearGitHookEnvironment();

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const require = createRequire(import.meta.url);
const jscpdManifest = require.resolve("jscpd/package.json");
const jscpd = path.resolve(
    path.dirname(jscpdManifest),
    (require(jscpdManifest) as { bin: { jscpd: string } }).bin.jscpd,
);

const settings = {
    complexityLimit: 4,
    minLines: 6,
    minTokens: 40,
    rules: {
        "sonarjs/no-identical-expressions": "error",
        "sonarjs/no-redundant-boolean": "error",
        "sonarjs/no-empty-test-file": "error",
    } as const,
};
/** The same rules as a Sonar profile, which has to report the same findings. */
const profile = {
    format: 1,
    name: "Differential",
    generated: "2026-12-25",
    plugins: { "eslint-plugin-sonarjs": "4.2.3" },
    rules: ["S1764", "S1125", "S2187"].flatMap((id) =>
        ["typescript", "javascript"].map((language) => ({
            key: `${language}:${id}`,
            scope: "ALL",
        })),
    ),
};
/** Where the SonarJS README says to switch `no-empty-test-file` on; nuot does it by itself. */
const testCaseFiles = "**/*.{test,spec,cy}.{js,ts}";

/** A finding as nuot names it, with the Sonar key read from the plugin's own link. */
function label(file: string, ruleId: string) {
    const { rules } = sonarjs as ESLint.Plugin;
    const url = rules?.[ruleId.replace("sonarjs/", "")]?.meta?.docs?.url;
    const language = file.endsWith(".ts") ? "typescript" : "javascript";
    return `${language}:${/S\d+/.exec(url ?? "")?.[0]} (${ruleId})`;
}

/** A small seeded generator, so a failure names the seed that reproduces it. */
function random(seed: number) {
    let state = seed >>> 0;
    return (below: number) => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return (((t ^ (t >>> 14)) >>> 0) % below) as number;
    };
}

function statement(pick: (below: number) => number, depth: number, pad: string): string {
    const inner = () => statement(pick, depth + 1, `${pad}  `);
    switch (depth > 3 ? pick(3) : pick(7)) {
        case 0:
            return `${pad}x += ${pick(9)};\n`;
        case 1:
            return `${pad}x += x - x;\n`;
        case 2:
            return `${pad}if (y == true) x++;\n`;
        case 3:
            return `${pad}if (x > ${pick(9)} && y) {\n${inner()}${inner()}${pad}}\n`;
        case 4:
            return `${pad}for (let i = 0; i < ${pick(9)}; i++) {\n${inner()}${pad}}\n`;
        case 5:
            return `${pad}while (x < ${pick(50)} || !y) {\n${inner()}${pad}  x++;\n${pad}}\n`;
        default:
            return `${pad}if (y) {\n${inner()}${pad}} else {\n${inner()}${pad}}\n`;
    }
}

function corpus(seed: number) {
    const pick = random(seed);
    const files: Record<string, string> = {};
    const shared =
        "export function copied(input: number) {\n" +
        Array.from({ length: 10 }, (_, i) => `  input += Math.max(input, ${i * seed});\n`).join(
            "",
        ) +
        "  return input;\n}\n";
    for (let file = 0; file < 6; file++) {
        let source = "";
        for (let fn = 0; fn < 1 + pick(4); fn++) {
            source += `export function f${fn}(x: number, y: boolean) {\n`;
            for (let s = 0; s < 1 + pick(4); s++) source += statement(pick, 1, "  ");
            source += "  return x;\n}\n";
        }
        if (pick(3) === 0) source += shared;
        // Files 4 and 5 are named as test-case files; one of the two declares a test.
        const marker = [".test", ".spec"][file - 4] ?? "";
        if (marker && (file + seed) % 2 === 0) source += 'it("runs", () => {});\n';
        files[`${pick(2) ? "src" : "lib"}/m${file}${marker}.${pick(2) ? "ts" : "js"}`] = source;
    }
    return files;
}

async function oracleFindings(root: string) {
    const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: [
            {
                files: ["**/*.{js,ts}"],
                languageOptions: { parser },
                plugins: { sonarjs },
                rules: {
                    ...settings.rules,
                    "sonarjs/no-empty-test-file": "off",
                    "sonarjs/cognitive-complexity": ["error", settings.complexityLimit],
                },
            },
            { files: [testCaseFiles], rules: { "sonarjs/no-empty-test-file": "error" } },
        ],
    });
    const lines: string[] = [];
    for (const result of await eslint.lintFiles(["."])) {
        const file = path.relative(root, result.filePath).split(path.sep).join("/");
        for (const m of result.messages) {
            // Only the first line of the marker fixture uses ECMAScript whitespace.
            if (file === "src/markers.ts" && m.line === 1) continue;
            lines.push(`${file}:${m.line}:${m.column} ${label(file, m.ruleId ?? "")} ${m.message}`);
        }
    }
    return lines.sort();
}

function oracleClones(root: string) {
    const out = mkdtempSync(path.join(tmpdir(), "nuot-oracle-"));
    try {
        execFileSync(
            process.execPath,
            [
                jscpd,
                "--silent",
                "--reporters",
                "json",
                "--output",
                out,
                "--min-lines",
                String(settings.minLines),
                "--min-tokens",
                String(settings.minTokens),
                "--pattern",
                "**/*.{js,ts}",
                "--ignore",
                "**/node_modules/**",
                ".",
            ],
            { cwd: root, stdio: "pipe" },
        );
        const report = JSON.parse(readFileSync(path.join(out, "jscpd-report.json"), "utf8")) as {
            duplicates: {
                firstFile: { name: string; start: number };
                secondFile: { name: string; start: number };
            }[];
        };
        return report.duplicates
            .map(
                (c) =>
                    `${c.firstFile.name}:${c.firstFile.start} duplicates ${c.secondFile.name}:${c.secondFile.start}`,
            )
            .sort();
    } finally {
        rmSync(out, { recursive: true, force: true });
    }
}

for (const seed of [1, 2, 3, 4, 5]) {
    test(`nuot all reports what ESLint and jscpd report, seed ${seed}`, async (t) => {
        const root = mkdtempSync(path.join(tmpdir(), "nuot-diff-"));
        t.after(() => rmSync(root, { recursive: true, force: true }));
        execFileSync("git", ["-C", root, "init", "-b", "main"], { stdio: "pipe" });
        writeFileSync(path.join(root, "nuot.json"), JSON.stringify(settings));
        const files = corpus(seed);
        if (seed === 1) {
            files["src/markers.ts"] = [
                "export const hidden = x - x; //\uFEFFNOSONAR",
                "export const visible = y - y; //\u0085NOSONAR",
            ].join("\n");
        }
        for (const [file, source] of Object.entries(files)) {
            mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
            writeFileSync(path.join(root, file), source);
        }
        const run = spawnSync(process.execPath, [cli, "all"], { cwd: root, encoding: "utf8" });
        const lines = run.stdout.trim().split("\n");
        const summary = lines.pop() ?? "";
        const findings = await oracleFindings(root);
        const clones = oracleClones(root);
        assert.deepEqual(
            lines.filter((l) => !l.includes(" duplicates ")).sort(),
            findings,
            run.stderr,
        );
        assert.deepEqual(lines.filter((l) => l.includes(" duplicates ")).sort(), clones);
        assert.match(
            summary,
            new RegExp(` ${findings.length} findings, ${clones.length} clones\\.$`),
        );
        assert.equal(run.status, findings.length + clones.length > 0 ? 1 : 0);

        writeFileSync(path.join(root, "profile.json"), JSON.stringify(profile));
        const { rules: _, ...rest } = settings;
        writeFileSync(
            path.join(root, "nuot.json"),
            JSON.stringify({ ...rest, profile: "profile.json" }),
        );
        const second = spawnSync(process.execPath, [cli, "all"], { cwd: root, encoding: "utf8" });
        const reported = second.stdout.split("\n").filter((line) => /^\S+:\d+:\d+ /.test(line));
        assert.deepEqual(reported.sort(), findings, second.stderr);
    });
}
