import assert from "node:assert/strict";
import { execFileSync, type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath, URL } from "node:url";

import { patternCases, patternIds } from "../scripts/pattern-cases.ts";
import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function fixture(t: TestContext, settings: Record<string, unknown> = {}) {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    git("init", "-b", "main");
    git("config", "user.name", "Nuot Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", process.platform === "win32" ? "NUL" : "/dev/null");
    const write = (file: string, source: string) => {
        const destination = path.join(root, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, source);
    };
    write("nuot.json", JSON.stringify(settings));
    return {
        git,
        write,
        commit: (...files: string[]) => {
            git("add", "--", ...files);
            git("commit", "-m", "fixture");
        },
        run: (args: string[], cwd = root, engine = process.env.NUOT_ENGINE) =>
            spawnSync(process.execPath, [cli, ...args], {
                cwd: path.resolve(root, cwd),
                env: { ...process.env, NUOT_ENGINE: engine },
                maxBuffer: 4 * 1024 * 1024,
                encoding: "utf8",
            }),
    };
}

function expect(result: SpawnSyncReturns<string>, status: number, output: RegExp) {
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, output);
}

const complex = (count: number) =>
    "export function calc(x: number) {\n" +
    Array.from({ length: count }, (_, index) => `  if (x === ${index}) return ${index};\n`).join(
        "",
    ) +
    "  return -1;\n}\n";

test("all reports existing complexity and changed ratchets from the merge base", (t) => {
    const { git, write, commit, run } = fixture(t, { complexityLimit: 2 });
    write("web/widget.tsx", `// eslint-disable-next-line no-console\n${complex(4)}`);
    commit("web/widget.tsx");
    git("switch", "-c", "target");
    write("web/widget.tsx", complex(5));
    commit("web/widget.tsx");
    git("switch", "main");
    write("web/widget.tsx", complex(3));
    expect(run(["changed", "--base", "target"], "web"), 0, /1 files linted, 0 findings/);
    expect(run(["all"], "web"), 1, /Cognitive Complexity from 3/);
    write("web/widget.tsx", complex(5));
    expect(run(["changed", "--base", "target"], "web"), 1, /Cognitive Complexity from 5/);
    expect(run(["changed", "--base", "missing"], "web"), 2, /Cannot find a merge base/);
    write("nuot.json", JSON.stringify({ complexityLimit: 2, complexityMode: "diagnostic" }));
    write("web/widget.tsx", complex(3));
    expect(run(["changed", "--base", "target"], "web"), 1, /Cognitive Complexity from 3/);
});

test("changed reports a new clone across source roots and ignores it once in the base", (t) => {
    const { write, commit, run } = fixture(t, { minLines: 6, minTokens: 30 });
    const block =
        "export function duplicate(input: number) {\n" +
        Array.from({ length: 15 }, (_, index) => `  input += Math.max(input, ${index});\n`).join(
            "",
        ) +
        "  return input;\n}\n";
    write("web/example.ts", block);
    commit("web/example.ts");
    write("packages/example.ts", block);
    expect(run(["all"]), 1, /duplicates /);
    expect(run(["changed", "--base", "HEAD"]), 1, /duplicates /);
    commit("packages/example.ts");
    write("packages/example.ts", `\n${block}`);
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings, 0 clones/);
    write("nuot.json", JSON.stringify({ minLines: 6, minTokens: 30, duplicationMode: "touched" }));
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings, 0 clones/);
    write("packages/example.ts", block.replace("  return input;", "  return input + 1;"));
    expect(run(["changed", "--base", "HEAD"]), 1, /duplicates /);
});

test("the typed canary and the project lint both report through the same parser config", (t) => {
    const { write, run } = fixture(t, {
        typed: { project: ["./tsconfig.json"], canaryFile: "web/example.ts", rules: {} },
    });
    write(
        "tsconfig.json",
        JSON.stringify({ include: ["web/**/*.ts"], compilerOptions: { strict: true } }),
    );
    write(
        "web/example.ts",
        "export function pick(a: string, upper: boolean): string {\n" +
            "  return upper ? a.toUpperCase() : a.toLowerCase();\n}\n",
    );
    expect(run(["all"]), 1, /sonarjs\/no-selector-parameter/);
});

test("a directive for a rule nuot does not load is not a finding", (t) => {
    const { write, commit, run } = fixture(t);
    const source =
        "export function build(source: string) {\n" +
        "    // eslint-disable-next-line security/detect-non-literal-regexp -- escaped above\n" +
        "    return new RegExp(source);\n" +
        "}\n";
    write("src/a.ts", source);
    expect(run(["all"]), 0, /1 files linted, 0 findings/);
    commit("src/a.ts");
    write("src/a.ts", `${source}// eslint-disable-next-line react-hooks/exhaustive-deps\n`);
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings/);
    write("src/a.ts", "export const broken = (;\n");
    expect(run(["all"]), 2, /Cannot lint src\/a\.ts/);
});

test("rules of a plugin named in the config run, resolved from where nuot runs", (t) => {
    const { write, run } = fixture(t);
    write(
        "web/node_modules/eslint-plugin-demo/package.json",
        JSON.stringify({ name: "eslint-plugin-demo", main: "index.js" }),
    );
    write(
        "web/node_modules/eslint-plugin-demo/index.js",
        "module.exports = { rules: { 'no-foo': { meta: { schema: [] }, create(context) {\n" +
            "  return { Identifier(node) { if (node.name === 'foo') context.report({ node, message: 'No foo.' }); } };\n" +
            "} } } };\n",
    );
    write("web/src/a.ts", "export const foo = 1;\n");
    const settings = { plugins: { demo: "eslint-plugin-demo" }, rules: { "demo/no-foo": "error" } };
    write("nuot.json", JSON.stringify(settings));
    expect(run(["all"], "web"), 1, /web\/src\/a\.ts:1:\d+ demo\/no-foo No foo\./);
    expect(run(["all"]), 2, /Cannot load plugin "demo" from eslint-plugin-demo/);
    write("nuot.json", JSON.stringify({ plugins: { sonarjs: "eslint-plugin-demo" } }));
    expect(run(["all"], "web"), 2, /plugins: "sonarjs" is built in/);
});

test("overrides set rules and duplication for the files they match", (t) => {
    const block =
        "export function duplicate(input: number) {\n" +
        Array.from({ length: 15 }, (_, index) => `  input += Math.max(input, ${index});\n`).join(
            "",
        ) +
        "  return input;\n}\n";
    const { write, run } = fixture(t, {
        complexityLimit: 2,
        minLines: 6,
        minTokens: 30,
        rules: { "sonarjs/no-redundant-boolean": "error" },
        overrides: [
            {
                files: ["**/tests/**"],
                rules: {
                    "sonarjs/cognitive-complexity": "off",
                    "sonarjs/no-redundant-boolean": "off",
                    "sonarjs/no-identical-expressions": "error",
                },
                duplication: false,
            },
            { files: ["src/legacy/**"], rules: { "sonarjs/cognitive-complexity": ["error", 10] } },
        ],
    });
    const checks =
        "export const flag = (v: boolean) => v == true;\n" +
        "export const same = (a: number) => a - a;\n";
    write("src/a.ts", complex(4) + checks);
    write("src/legacy/a.ts", complex(4).replaceAll("x ===", "x >="));
    write("tests/a.ts", complex(4) + checks);
    write("src/copy.ts", block);
    write("tests/copy.ts", block);
    const result = run(["all"]);
    expect(result, 1, /3 findings, 0 clones/);
    assert.match(result.stdout, /^src\/a\.ts:1:\d+ sonarjs\/cognitive-complexity/m);
    assert.match(result.stdout, /^src\/a\.ts:\d+:\d+ sonarjs\/no-redundant-boolean/m);
    assert.match(result.stdout, /^tests\/a\.ts:\d+:\d+ sonarjs\/no-identical-expressions/m);
    write("nuot.json", JSON.stringify({ overrides: [{ files: "tests/**" }] }));
    expect(run(["all"]), 2, /overrides\[0\]\.files must be a non-empty array of globs/);
    write("nuot.json", JSON.stringify({ overrides: [{ files: ["a"], rules: [] }] }));
    expect(run(["all"]), 2, /overrides\[0\]\.rules must be an object/);
    write("nuot.json", JSON.stringify({ overrides: [{ files: ["a"], duplication: "no" }] }));
    expect(run(["all"]), 2, /overrides\[0\]\.duplication must be true or false/);
});

test("NOSONAR suppresses a finding from a comment only", (t) => {
    const { write, run } = fixture(t, { complexityLimit: 1 });
    const fn = (name: string, extra: string) =>
        `export function ${name}(x: number, label = "${extra}") {\n` +
        "    if (x === 1) return label;\n" +
        "    if (x === 2) return 'two';\n" +
        "    return '';\n}\n";
    write(
        "src/a.ts",
        fn("inString", "NOSONAR is a word in this string") +
            fn("plain", "plain").replace(") {\n", ") { // NOSONAR: kept on purpose\n") +
            fn("inBlock", "x").replace(") {\n", ") { /* NOSONAR */\n") +
            fn("mentioned", "x").replace(") {\n", ") { // see the NOSONAR note above\n"),
    );
    const result = run(["all"]);
    expect(result, 1, /2 findings/);
    assert.match(result.stdout, /src\/a\.ts:1:\d+ sonarjs\/cognitive-complexity/);
    assert.match(result.stdout, /src\/a\.ts:16:\d+ sonarjs\/cognitive-complexity/);
});

test("typed callback check reports arity hazards on arrays and skips safe callbacks", (t) => {
    const rules = { "nuot/array-callback-arity": "error" };
    const { write, commit, run } = fixture(t, { rules });
    write("tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
    const source = [
        "const values = ['1', '2'];",
        "const decode = (value: string) => Number(value);",
        "const tree = { find: (key: string, limit?: number) => key.length + (limit ?? 0) };",
        "declare const untyped: any;",
        "export const safe = values.map(decode);",
        "export const unsafe = values.map(parseInt);",
        "export const custom = tree.find(parseInt);",
        "export const unknown = untyped.map(parseInt);",
        "export const explicit = values.map(value => parseInt(value));",
    ].join("\n");
    write("src/example.ts", source);

    expect(run(["all"]), 0, /0 findings/);

    write(
        "nuot.json",
        JSON.stringify({
            rules,
            typed: { project: ["./tsconfig.json"], canaryFile: "src/example.ts" },
        }),
    );
    const result = run(["all"]);
    expect(result, 1, /src\/example\.ts:6:\d+ nuot\/array-callback-arity/);
    assert.match(result.stdout, /1 findings/);

    write(
        "src/example.ts",
        source.replace("unsafe = values.map(parseInt)", "unsafe = values.map(decode)"),
    );
    commit("src/example.ts");
    write("src/example.ts", source);
    const changed = run(["changed", "--base", "HEAD"]);
    expect(changed, 1, /src\/example\.ts:6:\d+ nuot\/array-callback-arity/);
    assert.match(changed.stdout, /1 findings/);
});

test("no-empty-test-file is reported only on files named as test-case files", (t) => {
    const rule = "sonarjs/no-empty-test-file";
    const on = { [rule]: "error" };
    const { write, commit, run } = fixture(t, { rules: on });
    const empty = "export const value = 1;\n";
    const quiet = [
        "tests/helpers/order.ts",
        "tests/__tests__/util.ts",
        "tests/flow.e2e.ts",
        "tests/api.mock.ts",
        "tests/types.test-d.ts",
        "tests/test.ts",
        "bench/core.bench.ts",
    ];
    const reported = ["tests/empty.test.ts", "tests/empty.spec.tsx", "tests/empty.cy.mjs"];
    for (const file of [...quiet, ...reported]) write(file, empty);
    write(
        "tests/full.test.ts",
        "declare const it: (name: string, run: () => void) => void;\nit('runs', () => {});\n",
    );
    // An inline config comment cannot switch the rule back on for a helper.
    write("tests/helpers/inline.ts", `/* eslint ${rule}: "error" */\n${empty}`);

    const lines = (output: string) =>
        output
            .split("\n")
            .filter((line) => line.includes(rule))
            .map((line) => line.split(":")[0])
            .sort((a, b) => (a < b ? -1 : 1));
    const expected = [...reported].sort((a, b) => (a < b ? -1 : 1));
    const check = (label: string) => {
        const result = run(["all"]);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.deepEqual(lines(result.stdout), expected, label);
    };
    check("top-level rules");

    // A later override that names the helpers does not widen the rule either.
    write(
        "nuot.json",
        JSON.stringify({ overrides: [{ files: ["tests/**", "bench/**"], rules: on }] }),
    );
    check("overrides");

    write(
        "tsconfig.json",
        JSON.stringify({ include: ["tests", "bench"], compilerOptions: { strict: true } }),
    );
    write(
        "nuot.json",
        JSON.stringify({
            typed: { project: ["./tsconfig.json"], canaryFile: "tests/full.test.ts", rules: on },
        }),
    );
    const typed = run(["all"]);
    assert.equal(typed.status, 1, typed.stdout + typed.stderr);
    assert.deepEqual(lines(typed.stdout), ["tests/empty.spec.tsx", "tests/empty.test.ts"], "typed");

    write("nuot.json", JSON.stringify({ rules: on }));
    commit(".");
    write("tests/helpers/added.ts", empty);
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings/);
    write("tests/added.test.ts", empty);
    expect(
        run(["changed", "--base", "HEAD"]),
        1,
        /tests\/added\.test\.ts:0:\d+ sonarjs\/no-empty-test-file/,
    );
});

test("Rust patterns run on a local checkout and compare with the Git base", (t) => {
    const rule = "nuot/no-incomplete-html-tag-filter";
    const { write, commit, run } = fixture(t, { rules: { [rule]: "error" } });
    const line = "print('🌳'); const filter = /<script>/;\r\n";
    write("src/page.ts", line);
    commit("src/page.ts");
    write("src/page.ts", `${line}const frame = /<iframe>/;\n`);
    for (const extra of [["--patterns"], []]) {
        const all = run(["all", ...extra]);
        expect(all, 1, /page.ts:1:29 nuot\/no-incomplete-html-tag-filter/);
        assert.match(all.stdout, /2 findings/);
        const changed = run(["changed", "--base", "HEAD", ...extra]);
        expect(changed, 1, /page.ts:2:15 nuot\/no-incomplete-html-tag-filter/);
        assert.match(changed.stdout, /1 findings/);
    }
    write("src/page.ts", "const frame = /<iframe>/i;\n");
    expect(run(["all", "--patterns"]), 0, /0 findings/);
    write("src/page.ts", "const =");
    expect(run(["all", "--patterns"]), 2, /page.ts/);
});

test("the native and Wasm engines agree with every regression case", (t) => {
    const { write, run } = fixture(t, {
        rules: Object.fromEntries(patternIds.map((id) => [`nuot/${id}`, "error"])),
    });
    const expected: string[] = [];
    for (const { file, source, expected: ids } of patternCases) {
        write(file, source);
        for (const id of ids) expected.push(`${file} nuot/${id}`);
    }
    for (const flags of [["--patterns", "--review"], []]) {
        const result = run(["all", ...flags], undefined, "wasm");
        expect(result, 1, /files linted/);
        if (Object.hasOwn(targets, hostKey())) {
            const native = run(["all", ...flags], undefined, "native");
            expect(native, 1, /files linted/);
            assert.equal(native.stdout, result.stdout);
        }
        const observed = Array.from(
            result.stdout.matchAll(/^(.+):\d+:\d+ (nuot\/\S+)/gm),
            ([, file, rule]) => `${file} ${rule}`,
        );
        assert.deepEqual(observed.sort(), expected.sort());
    }
});

test("patterns scale without loading configured plugins and honor file selection", (t) => {
    const { write, run } = fixture(t, {
        include: "lib/**/*.js",
        exclude: ["lib/skip.js"],
        plugins: { custom: "never-installed" },
    });
    write("lib/skip.js", "invalid [");
    write("app.js", "const =");
    write("lib/large.js", "print(/<script>/);\n".repeat(10000));
    const result = run(["all", "--patterns"]);
    expect(result, 1, /1 files linted, 10000 findings/);
    assert.match(result.stdout, /large.js:10000:7 /);
});

test("a parser stack limit identifies the file and stops the scan", (t) => {
    const { write, run } = fixture(t);
    write("deep.mjs", `export const leaf = root${".next".repeat(50000)};`);
    expect(run(["all", "--patterns"], undefined, "wasm"), 2, /Cannot lint deep.mjs/);
});

test("reviews are optional and do not fail the pattern scan", (t) => {
    const { write, commit, run } = fixture(t, {
        include: "{scripts,tests}/**/*.ts",
        exclude: ["tests/ignored.ts"],
    });
    const note = "emit('export default ' + JSON.stringify(data));";
    const check = "emit('<script>' + JSON.stringify(data));";
    write("tests/ignored.ts", check);
    write("src/ignored.ts", check);
    write("scripts/lib.ts", note);
    commit("scripts/lib.ts");
    write("tests/page.ts", note);
    expect(run(["all", "--patterns"]), 0, /2 files linted, 0 findings\./);
    expect(run(["all", "--patterns", "--review"]), 0, /2 files linted, 0 findings, 2 for review/);
    const changed = run(["changed", "--patterns", "--review", "--base", "HEAD"]);
    expect(changed, 0, /tests\/page.ts:1:\d+ nuot\/review-generated-json/);
    assert.match(changed.stdout, /0 findings, 1 for review/);
    write("scripts/lib.ts", check);
    const mixed = run(["all", "--patterns", "--review"]);
    expect(mixed, 1, /scripts\/lib.ts:1:\d+ nuot\/no-unsafe-code-interpolation/);
    assert.match(mixed.stdout, /1 findings, 1 for review/);
    expect(run(["all", "--review"]), 2, /--review requires --patterns/);
});
