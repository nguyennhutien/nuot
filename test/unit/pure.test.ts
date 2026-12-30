import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { Linter } from "eslint";
import { clearGitHookEnvironment } from "../../scripts/git-fixtures.ts";
import { addedLines, measuredFile, patchCoverage, readLcov } from "../../scripts/patch-coverage.ts";
import { newFindings, referenceLines } from "../../src/scan/lint/findings.ts";
import { testCaseRules } from "../../src/scan/lint/linter.ts";
import { arrayCallbackArityFrom } from "../../src/scan/lint/rules/array-callback-arity.ts";
import { typedChanges } from "../../src/scan/lint/typed-changes.ts";
import { changedRanges, filesAtHead } from "../../src/scan/repository.ts";

clearGitHookEnvironment();

type Finding = Parameters<typeof newFindings>[0][number];

const finding = (ruleId: string, text: string, message: string) =>
    ({ ruleId, text, message, line: 1, column: 1, severity: 2 }) as Finding;
const complexity = (score: number, text = "export function calc(x: number) {") =>
    finding(
        "sonarjs/cognitive-complexity",
        text,
        `Refactor this function to reduce its Cognitive Complexity from ${score} to the 2 allowed.`,
    );

test("ratchet mode keeps a complexity finding only when the score rises", () => {
    const base = [complexity(5)];
    assert.deepEqual(newFindings([complexity(5)], base), []);
    assert.deepEqual(newFindings([complexity(4)], base), []);
    assert.equal(newFindings([complexity(6)], base).length, 1);
    assert.equal(newFindings([complexity(3, "function other() {")], base).length, 1);
});

test("diagnostic mode matches a complexity finding by its message", () => {
    const base = [complexity(5)];
    assert.deepEqual(newFindings([complexity(5)], base, "diagnostic"), []);
    assert.equal(newFindings([complexity(4)], base, "diagnostic").length, 1);
});

test("each base finding absorbs one identical head finding", () => {
    const same = () => finding("sonarjs/no-identical-expressions", "a - a;", "Same operands.");
    assert.equal(newFindings([same(), same()], [same()]).length, 1);
    assert.equal(newFindings([same()], [same(), same()]).length, 0);
    // Two functions start on the same text. A head score matches the lowest base
    // score at or above it, so a pair is reported only when no pairing keeps
    // both at or below their base.
    const scores = [complexity(4), complexity(7)];
    assert.equal(newFindings([complexity(7), complexity(3)], scores).length, 0);
    assert.equal(newFindings([complexity(5), complexity(4)], scores).length, 0);
    assert.equal(newFindings([complexity(6), complexity(7)], scores).length, 1);
    assert.equal(newFindings([complexity(8), complexity(8)], scores).length, 2);
});

function gitFixture(t: TestContext) {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-unit-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    git("init", "-b", "main");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", devNull);
    git(
        "-c",
        "user.name=Nuot Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "base",
    );
    return { root, git };
}

test("filesAtHead matches each rename once alongside other changes", (t) => {
    const { root, git } = gitFixture(t);
    writeFileSync(path.join(root, "old name.ts"), "original");
    writeFileSync(path.join(root, "edit.ts"), "before");
    git("add", "old name.ts", "edit.ts");
    git(
        "-c",
        "user.name=Nuot Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "files",
    );
    git("mv", "old name.ts", "new name.ts");
    writeFileSync(path.join(root, "old name.ts"), "recreated");
    writeFileSync(path.join(root, "edit.ts"), "after");
    writeFileSync(path.join(root, "z.ts"), "added");
    git("add", "z.ts");
    const { files, basePath } = filesAtHead(root, "HEAD");
    assert.deepEqual(files, ["edit.ts", "new name.ts", "old name.ts", "z.ts"]);
    assert.equal(basePath("edit.ts"), "edit.ts");
    assert.equal(basePath("new name.ts"), "old name.ts");
    assert.equal(basePath("old name.ts"), null);
    assert.deepEqual(filesAtHead(root, null).files, files);
});

test("changedRanges reads added lines and treats an untracked file as new", (t) => {
    const { root, git } = gitFixture(t);
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);
    writeFileSync(path.join(root, "a.ts"), `${lines(6).join("\n")}\n`);
    git("add", "a.ts");
    git("-c", "user.name=Nuot Test", "-c", "user.email=test@example.invalid", "commit", "-m", "a");

    const edited = lines(6);
    edited[1] = "changed 2";
    edited.splice(4, 1);
    edited.push("added 7", "added 8");
    writeFileSync(path.join(root, "a.ts"), `${edited.join("\n")}\n`);
    // Line 2 is edited, old line 5 is only deleted, two lines are appended.
    assert.deepEqual(changedRanges(root, "HEAD", "a.ts", edited.length), [
        [2, 2],
        [6, 7],
    ]);

    writeFileSync(path.join(root, "new.ts"), "one\ntwo\n");
    assert.deepEqual(changedRanges(root, "HEAD", "new.ts", 3), [[1, 3]]);
});

test("patch coverage counts changed lines a test ran and skips lines with no code", () => {
    const hits = readLcov(
        [
            "SF:src/a.ts",
            "DA:1,0",
            "DA:2,3",
            "DA:3,0",
            "DA:5,1",
            "end_of_record",
            "SF:src/a.ts",
            "DA:3,2",
        ].join("\n"),
        "/repo",
    );
    assert.deepEqual(
        [...(hits.get("src/a.ts") ?? [])],
        [
            [1, 0],
            [2, 3],
            [3, 2],
            [5, 1],
        ],
    );
    assert.deepEqual(
        addedLines("@@ -1 +1 @@\n-a\n+b\n@@ -4,0 +5,2 @@\n+c\n+d\n@@ -9 +10,0 @@\n"),
        [1, 5, 6],
    );

    const source = [
        "import type { A } from './a.ts';",
        "run();",
        "other();",
        "",
        "done();",
        "late();",
    ];
    hits.get("src/a.ts")?.set(6, 0);
    const changed = new Map([
        ["src/a.ts", [1, 2, 4, 5, 6]],
        ["src/never-loaded.ts", [1, 2]],
    ]);
    assert.deepEqual(
        patchCoverage(changed, hits, (file) => (file === "src/a.ts" ? source : ["x", "y"])),
        [
            { file: "src/a.ts", measured: 3, missed: [6] },
            { file: "src/never-loaded.ts", measured: 2, missed: [1, 2] },
        ],
    );
});

test("patch coverage measures TypeScript sources and the engine's Rust sources", () => {
    for (const file of [
        "src/cli.ts",
        "src/scan/lint/linter.ts",
        "engine/src/lib.rs",
        "engine/src/native.rs",
    ]) {
        assert.equal(measuredFile(file), true, file);
    }
    // wasm.rs compiles only for wasm32, where llvm-cov has no profiler runtime.
    for (const file of [
        "engine/src/wasm.rs",
        "engine/tests/regression.rs",
        "engine/build.rs",
        "scripts/build-engine.ts",
        "src/scan/targets.json",
    ]) {
        assert.equal(measuredFile(file), false, file);
    }
});

test("testCaseRules lists every SonarJS rule that needs a test-case file", () => {
    // The plugin ships each rule's Sonar metadata beside it; `requiredTestCaseFile`
    // is what the Sonar linter filters on. A plugin release that adds the flag to
    // another rule fails here, before that rule is printed on every helper.
    const require = createRequire(import.meta.url);
    const cjs = path.dirname(require.resolve("eslint-plugin-sonarjs"));
    const flagged = readdirSync(cjs)
        .filter((entry) => /^S\d+$/.test(entry))
        .map(
            (entry) =>
                require(path.join(cjs, entry, "meta.js")) as {
                    eslintId: string;
                    requiredTestCaseFile?: boolean;
                },
        )
        .filter((meta) => meta.requiredTestCaseFile === true)
        .map((meta) => `sonarjs/${meta.eslintId}`);
    assert.deepEqual(flagged.sort(), [...testCaseRules].sort());
});

test("nuot/array-callback-arity names the Unicorn rule it needs when the plugin has none", () => {
    const plugin = { rules: { "array-callback-arity": arrayCallbackArityFrom(undefined) } };
    assert.throws(
        () =>
            new Linter().verify("[1].map(String);", {
                plugins: { nuot: plugin },
                rules: { "nuot/array-callback-arity": "error" },
            }),
        /needs `unicorn\/no-array-callback-reference`/,
    );
});

test("line references follow preserved targets across insertions and deletions", () => {
    const translate = referenceLines("a\nb\nc\nd\ne\nf\ng\nh\ni", "a\nb\nx\ny\nc\nz\nf\ng\ni");
    assert.equal(referenceLines("same", "same")(1), 1);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(translate), [
        1,
        2,
        5,
        null,
        null,
        7,
        8,
        null,
        9,
    ]);
    const old = finding("sonarjs/no-element-overwrite", "set();", "Index 3 set on line 3.");
    const moved = { ...old, message: "Index 3 set on line 5." };
    const changed = { ...old, message: "Index 5 set on line 5." };
    const base = [{ ...old, reference: old.message.lastIndexOf("3") }];
    assert.deepEqual(newFindings([changed, moved, moved], base, "ratchet", translate), [
        changed,
        moved,
    ]);
});

test("an unreadable project cannot silently skip typed comparison", (t) => {
    const { root } = gitFixture(t);
    mkdirSync(path.join(root, "tsconfig.json"));
    assert.throws(
        () =>
            typedChanges(
                root,
                ["tsconfig.json"],
                ["a.ts"],
                (file) => file,
                () => null,
            ),
        /Cannot read file/,
    );
});

test("a reference follows preserved lines through mixed JavaScript separators", () => {
    const translate = referenceLines("a\rb\u2028c\u2029d\r\ne", "a\nc\r\nnew\rmore\nd\ne");
    assert.deepEqual([1, 2, 3, 4, 5].map(translate), [1, null, 2, 5, 6]);
});
