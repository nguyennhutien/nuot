import assert from "node:assert/strict";
import { execFileSync, type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { patternCases, patternIds } from "../scripts/pattern-cases.ts";
import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };
import ambiguousTsx from "./ambiguous-tsx.json" with { type: "json" };
import ambiguousTypeScript from "./ambiguous-typescript.json" with { type: "json" };
import { cli, expect, fixture } from "./fixture.ts";

function expectCleanPatterns(result: SpawnSyncReturns<string>, files: number) {
    assert.equal(result.status, 0, result.stderr || String(result.signal));
    assert.equal(result.stdout, `nuot all --patterns: ${files} files linted, 0 findings.\n`);
    assert.equal(result.stderr, "");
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

test("changed checks settings and the base before skipping an empty scan", (t) => {
    const scope = { exclude: ["web/generated/**"], duplicationMode: "touched" };
    const { write, commit, run } = fixture(t, {
        ...scope,
        plugins: { demo: "eslint-plugin-not-installed" },
    });
    write("web/main.ts", complex(2));
    commit("nuot.json", "web/main.ts");
    write("web/generated/output.ts", complex(20));
    const args = ["changed", "--base", "HEAD"];
    const empty = run(args, "web");
    expect(empty, 0, /0 files linted, 0 findings, 0 clones/);
    assert.match(empty.stdout, /Skipped ESLint setup and typed checks/);
    const patterns = run([...args, "--patterns", "--review"]);
    expect(patterns, 0, /0 files linted, 0 findings, 0 for review/);
    assert.doesNotMatch(patterns.stdout, /ESLint/);
    expect(run(["changed", "--base", "missing"]), 2, /Cannot find a merge base/);
    expect(run(["all"]), 2, /Cannot load plugin "demo"/);
    write("nuot.json", JSON.stringify({ ...scope, profile: "missing.json" }));
    expect(run(args), 2, /missing\.json/);
    write("nuot.json", JSON.stringify({ ...scope, complexityLimit: 0 }));
    expect(run(args), 2, /complexityLimit must be a positive integer/);
    write("nuot.json", JSON.stringify({ ...scope, complexityLimit: 1 }));
    write("web/new.ts", complex(3));
    expect(run(args), 1, /web\/new\.ts:1:.*Cognitive Complexity from 3/);
});

test("only touched duplication skips its scratch directory for an empty change", (t) => {
    const { root, write, commit } = fixture(t);
    commit("nuot.json");
    const missing = `${root}/missing`;
    const scan = () =>
        spawnSync(process.execPath, [cli, "changed", "--base", "HEAD"], {
            cwd: root,
            env: { ...process.env, TMPDIR: missing, TMP: missing, TEMP: missing },
            encoding: "utf8",
        });
    expect(scan(), 2, /mkdtemp/);
    write("nuot.json", JSON.stringify({ duplicationMode: "touched" }));
    expect(scan(), 0, /0 files linted, 0 findings, 0 clones/);
});

test("an empty change ignores clones already in the default duplication baseline", (t) => {
    const { write, commit, run } = fixture(t, { minLines: 6, minTokens: 30 });
    const block = complex(10);
    write("src/a.ts", block);
    write("src/b.ts", block);
    commit("nuot.json", "src/a.ts", "src/b.ts");

    expect(run(["all"]), 1, /2 files linted, 0 findings, 1 clones/);
    expect(run(["changed", "--base", "HEAD"]), 0, /0 files linted, 0 findings, 0 clones/);
});

test("changed defers the typed canary only while no files match", (t) => {
    const { write, commit, run } = fixture(t, {
        typed: { project: ["./missing.json"], canaryFile: "src/main.ts" },
    });
    write("src/main.ts", complex(2));
    commit("nuot.json", "src/main.ts");
    const args = ["changed", "--base", "HEAD"];
    expect(run(args), 0, /Skipped ESLint setup and typed checks/);
    expect(run(["all"]), 2, /Cannot lint src\/main\.ts/);
    write("src/new.ts", complex(3));
    expect(run(args), 2, /Cannot lint src\/main\.ts/);
});

test("changed ratchets complexity across a committed rename from a nested workspace", (t) => {
    const { git, write, commit, run } = fixture(t, { complexityLimit: 2 });
    write("web/old name.ts", complex(4));
    commit("web/old name.ts");
    git("mv", "web/old name.ts", "web/new name.ts");
    commit("web/new name.ts");
    const args = ["changed", "--base", "HEAD~1"];
    expect(run(args, "web"), 0, /1 files linted, 0 findings/);
    write("web/new name.ts", complex(5));
    expect(run(args, "web"), 1, /web\/new name.ts:1:.*Cognitive Complexity from 5/);
});

test("changed reports a new clone across source roots and ignores it once in the base", (t) => {
    const { root, write, commit, run } = fixture(t, { minLines: 6, minTokens: 30 });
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
    write("web/unrelated.ts", "export const value = 1;\n");
    const trace = path.join(root, ".git", "events.json");
    const touched = spawnSync(process.execPath, [cli, "changed", "--base", "HEAD"], {
        cwd: path.join(root, "web"),
        env: { ...process.env, GIT_TRACE2_EVENT: trace },
        encoding: "utf8",
    });
    expect(touched, 1, /duplicates /);
    const paths = readFileSync(trace, "utf8")
        .trim()
        .split("\n")
        .flatMap((line) => {
            const event: { event: string; argv?: string[] } = JSON.parse(line);
            return event.event === "start" && event.argv?.includes("diff")
                ? event.argv.filter((arg) => arg.startsWith(":(literal)"))
                : [];
        });
    assert.deepEqual(paths, [":(literal)packages/example.ts"]);

    write("packages/example.ts", block);
    write("web/example.ts", block.replace("  return input;", "  return input + 1;"));
    expect(run(["changed", "--base", "HEAD"]), 1, /duplicates /);
    write("web/example.ts", block);
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings, 0 clones/);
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

test("a key nuot does not know in the config stops the scan", (t) => {
    const { write, run } = fixture(t, { prest: "sonar-way" });
    write("src/a.ts", "export const a = 1;\n");
    expect(run(["all"]), 2, /nuot\.json: unknown key "prest"/);
    write("nuot.json", JSON.stringify({ constructor: 1 }));
    expect(run(["all", "--patterns"]), 2, /nuot\.json: unknown key "constructor"/);
    write("nuot.json", JSON.stringify({ $schema: "https://example.com/nuot.json" }));
    expect(run(["all"]), 0, /1 files linted, 0 findings/);
});

test("a finding names its Sonar key for the language of the file", (t) => {
    const { write, run } = fixture(t, {
        rules: { "sonarjs/no-identical-expressions": "error", "nuot/no-void-result": "error" },
    });
    const source =
        "function log() {}\nexport const same = (a) => a - a;\nexport const b = log();\n";
    write("src/a.ts", source);
    write("src/b.js", source);
    const { stdout } = run(["all"]);
    assert.match(
        stdout,
        /^src\/a\.ts:2:\d+ typescript:S1764 \(sonarjs\/no-identical-expressions\) /m,
    );
    assert.match(
        stdout,
        /^src\/b\.js:2:\d+ javascript:S1764 \(sonarjs\/no-identical-expressions\) /m,
    );
    assert.match(stdout, /^src\/a\.ts:3:\d+ nuot\/no-void-result /m);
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
    assert.match(
        result.stdout,
        /^src\/a\.ts:1:\d+ typescript:S3776 \(sonarjs\/cognitive-complexity\)/m,
    );
    assert.match(
        result.stdout,
        /^src\/a\.ts:\d+:\d+ typescript:S1125 \(sonarjs\/no-redundant-boolean\)/m,
    );
    assert.match(
        result.stdout,
        /^tests\/a\.ts:\d+:\d+ typescript:S1764 \(sonarjs\/no-identical-expressions\)/m,
    );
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
    assert.match(
        result.stdout,
        /src\/a\.ts:1:\d+ typescript:S3776 \(sonarjs\/cognitive-complexity\)/,
    );
    assert.match(
        result.stdout,
        /src\/a\.ts:16:\d+ typescript:S3776 \(sonarjs\/cognitive-complexity\)/,
    );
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
        /tests\/added\.test\.ts:0:\d+ typescript:S2187 \(sonarjs\/no-empty-test-file\)/,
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
        assert.equal(result.stderr, "");
        if (Object.hasOwn(targets, hostKey())) {
            const native = run(["all", ...flags], undefined, "native");
            expect(native, 1, /files linted/);
            assert.equal(native.stderr, "");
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

const engines = Object.hasOwn(targets, hostKey()) ? ["native", "wasm"] : ["wasm"];

// The parser can exhaust memory before a timeout. Limit the data segment,
// leaving Node's virtual address space for Wasm and respecting lower limits.
function parserLimits() {
    const tool = "/usr/bin/prlimit";
    if (process.platform !== "linux" || !existsSync(tool)) return [];
    const inherited = Number(
        execFileSync(tool, ["--data", "--noheadings", "--raw", "--output", "SOFT"]),
    );
    const cap = 1024 ** 3;
    // The soft limit is always at most the hard limit. "unlimited" parses as NaN.
    const data = Number.isFinite(inherited) ? Math.min(inherited, cap) : cap;
    return [tool, `--data=${data}`, "--core=0", "--"];
}

function runParserCli(root: string, engine: string) {
    const [command, ...args] = [...parserLimits(), process.execPath, cli, "all", "--patterns"];
    const result = spawnSync(command, args, {
        cwd: root,
        env: { ...process.env, NUOT_ENGINE: engine },
        encoding: "utf8",
        timeout: 2000,
    });
    assert.ifError(result.error);
    return result;
}

for (const engine of engines) {
    test(`the ${engine} engine bounds the cost of nested TypeScript expressions`, () => {
        // Each process loads one backend and measures scans after startup.
        const probe = fileURLToPath(new URL("./parser-cost.mjs", import.meta.url));
        const [command, ...args] = [...parserLimits(), process.execPath, probe];
        const result = spawnSync(command, args, {
            env: { ...process.env, NUOT_ENGINE: engine },
            encoding: "utf8",
            timeout: 10_000,
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr || String(result.signal));
    });

    test(`the ${engine} engine stops on ambiguous TypeScript syntax`, (t) => {
        const invalidEscape = "Invalid Unicode escape sequence";
        for (const [file, source, diagnostic] of [
            ["bad.mts", ambiguousTypeScript, invalidEscape],
            // The fuzz target consumes the first byte to select the .mts extension.
            ["bad.mts", ambiguousTypeScript.slice(1), invalidEscape],
            ["bad.mts", "[a<(b = ".repeat(24), "Unexpected token"],
            ["bad.tsx", ambiguousTsx, invalidEscape],
            ["async.ts", `x = ${"async (() => (await = ".repeat(18)}1;`, "Unclosed parenthesis"],
            [
                "async.js",
                `x = ${"async /**/ (() => (await = /* )) */ ".repeat(14)}1;`,
                "Unclosed parenthesis",
            ],
            [
                "other.ts",
                'const = ; foo( "async (" /* async ( */ // async ('.padEnd(80),
                "Unexpected token",
            ],
            ["other.ts", "const = ; notasync(πasync(".padEnd(80), "Unexpected token"],
        ]) {
            const { root, write } = fixture(t);
            write(file, source);
            const result = runParserCli(root, engine);
            assert.equal(result.status, 2, result.stderr || String(result.signal));
            assert.equal(result.stdout, "");
            assert.equal(result.stderr, `nuot: Cannot lint ${file}: ${diagnostic}\n`);
        }
    });

    test(`the ${engine} engine checks the innermost call in balanced async expressions`, (t) => {
        const { root, write } = fixture(t);
        const prefix = `x = ${"async (() => (await = ".repeat(18)}`;
        write("nested.ts", `function send() {}\n${prefix}send()${"))".repeat(18)};`);
        const result = runParserCli(root, engine);
        expect(result, 1, /1 files linted, 1 findings/);
        assert.ok(result.stdout.includes(`nested.ts:2:${prefix.length + 1} nuot/no-void-result`));
        assert.equal(result.stderr, "");
    });

    test(`the ${engine} engine rejects early syntax errors in head and base`, (t) => {
        const { write, run, commit } = fixture(t);
        for (const source of ["break;", "const x = 1; const x = 2;"]) {
            write("bad.js", source);
            const result = run(["all", "--patterns"], undefined, engine);
            assert.equal(result.status, 2, result.stdout);
            assert.match(result.stderr, /Cannot lint bad\.js/);
        }
        commit("bad.js");
        write("bad.js", "function send() {} const x = send();");
        const result = run(["changed", "--base", "HEAD", "--patterns"], undefined, engine);
        assert.equal(result.status, 2);
        assert.match(result.stdout, /nuot\/no-void-result/);
        assert.match(result.stderr, /Incomplete scan[\s\S]*Cannot lint bad\.js/);
    });

    test(`the ${engine} engine accepts JSX in JavaScript files`, (t) => {
        const { write, run } = fixture(t, { rules: { "nuot/no-void-result": "error" } });
        const extensions = ["js", "mjs", "cjs", "jsx", "tsx"];
        for (const extension of extensions) {
            write(
                `view.${extension}`,
                "const view = <main />; function send() {} const x = send();",
            );
        }
        for (const args of [["all", "--patterns"], ["all"]]) {
            const result = run(args, undefined, engine);
            expect(result, 1, /5 files linted, 5 findings/);
            assert.equal(result.stderr, "");
            for (const extension of extensions) {
                assert.ok(result.stdout.includes(`view.${extension}:1:53 nuot/no-void-result`));
            }
        }
    });

    test(`the ${engine} engine aligns BOM columns and hashbangs with ESLint`, (t) => {
        const { write, run } = fixture(t, { rules: { "nuot/no-void-result": "error" } });
        const source = "function send() {} const x = send();";
        write("bom.ts", `\uFEFF${source}`);
        write("hashbang.ts", `\uFEFF#!/usr/bin/env node\n${source}`);
        for (const args of [["all", "--patterns"], ["all"]]) {
            const result = run(args, undefined, engine);
            expect(result, 1, /2 findings/);
            assert.match(result.stdout, /bom\.ts:1:30 nuot\/no-void-result/);
            assert.match(result.stdout, /hashbang\.ts:2:30 nuot\/no-void-result/);
        }
    });

    test(`inline rules respect the resolved Nuot settings on ${engine}`, (t) => {
        const rule = "nuot/no-void-result";
        const { write, run } = fixture(t, {
            overrides: [
                { files: ["lib/**"], rules: { [rule]: "error" } },
                { files: ["lib/skip.ts"], rules: { [rule]: "off" } },
            ],
        });
        const inline = `/* eslint ${rule}: error */\n`;
        const deep = `const x = ${"(".repeat(65)}a${")".repeat(65)};`;
        write("other.ts", inline + deep);
        write("lib/skip.ts", inline + deep);
        const active = "function send() {} const value = send();";
        write("lib/report.ts", active);
        write("lib/quiet.ts", active + " // NOSONAR");
        const result = run(["all"], undefined, engine);
        expect(result, 1, /4 files linted, 1 findings/);
        assert.match(result.stdout, /lib\/report\.ts:1:\d+ nuot\/no-void-result/);
        assert.equal(result.stderr, "");
        write("nuot.json", JSON.stringify({ include: "lib/{report,quiet}.ts" }));
        const direct = run(["all", "--patterns"], undefined, engine);
        expect(direct, 1, /2 files linted, 1 findings/);
        assert.equal(direct.stderr, "");
        assert.equal(result.stdout.split("\n")[0], direct.stdout.split("\n")[0]);
    });

    test(`the ${engine} engine limits parenthesis nesting before parsing`, (t) => {
        const { write, run } = fixture(t);
        const group = (depth: number) => `${"(".repeat(depth)}1${")".repeat(depth)}`;
        const scan = (source: string) => {
            write("deep.ts", source);
            return run(["all", "--patterns"], undefined, engine);
        };
        const accept = (source: string) => expectCleanPatterns(scan(source), 1);
        accept(`const x = ${group(64)};`);
        accept(`// ${group(50000)}\n/* ${group(50000)} */ const x = '${group(50000)}';`);
        accept("print(/[(]/);\n".repeat(100));
        accept("async(/[(]/);\n".repeat(10));
        accept("async(\n  /[(]/\n);\n".repeat(10));
        accept("async('(', /* ( */ 1);\n".repeat(10));
        const text = "(".repeat(65);
        accept(`const rx = /[${text}]/;`);
        accept(`const text = \`\${\`${text}\`}\`;`);
        accept(`const ratio = 1 / 2; const text = \`\n${text}\n\`;`);
        accept(`let n = 0; const above = n-->\`\n${text}\n\`.length;`);
        write("view.tsx", `const view = async(<pre>${text}</pre>);`);
        expectCleanPatterns(run(["all", "--patterns"], undefined, engine), 2);
        for (const source of [
            `const x = ${group(50000)};`,
            `const x = ${group(65)};`,
            `// comment\u2028const x = ${"( /* gap */ ".repeat(65)}1${")".repeat(65)};`,
            `const rx = /[${text}]/;\nconst x = ${group(65)};`,
        ]) {
            const result = scan(source);
            assert.equal(
                result.status,
                2,
                result.stderr || result.error?.message || String(result.signal),
            );
            assert.equal(result.stdout, "");
            assert.equal(
                result.stderr,
                "nuot: Cannot lint deep.ts: Source parenthesis nesting exceeds the limit\n",
            );
        }
    });
}

for (const engine of engines) {
    test(`the ${engine} engine counts object methods like function expressions`, (t) => {
        const { write, run } = fixture(t);
        const scan = (source: string) => {
            write("deep.ts", source);
            return run(["all", "--patterns"], undefined, engine);
        };
        const chain = (n: number) => `root${".v".repeat(n)}`;
        const method = (head: string, n: number) =>
            `const obj = { ${head} { return ${chain(n)} } };`;
        const returns = (n: number) => `const obj = { m(): string${"[]".repeat(n)} { throw 0 } };`;
        const accept = (source: string) => expectCleanPatterns(scan(source), 1);
        const reject = (source: string, kind = "Expression") => {
            const result = scan(source);
            assert.equal(result.status, 2, result.stderr || String(result.signal));
            assert.equal(result.stdout, "");
            assert.equal(
                result.stderr,
                `nuot: Cannot lint deep.ts: ${kind} nesting exceeds the limit\n`,
            );
        };
        for (const head of ["m()", "get m()", "set m(x)", "m: function()"]) {
            accept(method(head, 4992));
            reject(method(head, 4993));
        }
        accept(returns(1248));
        reject(returns(1249), "TypeScript type");
        // The key belongs to the object, outside the method's function.
        accept(method(`[${chain(4996)}]()`, 0));
        reject(method(`[${chain(4997)}]()`, 0));
        reject(`const obj = { m() {} }${".v".repeat(4997)};`);
    });

    test(`the ${engine} engine limits expression depth before binding`, (t) => {
        const { write, run } = fixture(t);
        const chain = (length: number) => `export const leaf = root${".next".repeat(length)};`;
        const scan = (source: string) => {
            write("deep.mjs", source);
            return run(["all", "--patterns"], undefined, engine);
        };
        expect(scan(chain(5000)), 0, /0 findings/);
        expect(scan(`/* ${chain(50000)} */ const text = '${chain(50000)}';`), 0, /0 findings/);
        for (const source of [
            chain(5001),
            chain(50000),
            chain(200000),
            `root${"[0]".repeat(5000)};`,
            `root${"[0]().x".repeat(20000)};`,
        ]) {
            const result = scan(source);
            assert.equal(result.status, 2, result.stderr);
            assert.equal(result.stdout, "");
            assert.equal(
                result.stderr,
                "nuot: Cannot lint deep.mjs: Expression nesting exceeds the limit\n",
            );
        }
    });
}

for (const engine of engines) {
    test(`the ${engine} engine limits array type depth before binding`, (t) => {
        const { write, run } = fixture(t);
        const scan = (depth: number) => {
            write("deep.ts", `type T = string${"[]".repeat(depth)};`);
            return run(["all", "--patterns"], undefined, engine);
        };
        expect(scan(3), 0, /0 findings/);
        expect(scan(1250), 0, /0 findings/);
        for (const depth of [200000, 50000, 1251]) {
            const result = scan(depth);
            assert.equal(
                result.status,
                2,
                result.stderr || result.error?.message || String(result.signal),
            );
            assert.equal(result.stdout, "");
            assert.equal(
                result.stderr,
                "nuot: Cannot lint deep.ts: TypeScript type nesting exceeds the limit\n",
            );
        }
    });
}

for (const engine of engines) {
    test(`changed compares a renamed file with its original on ${engine}`, (t) => {
        const { git, write, commit, run } = fixture(t);
        const scan = () => run(["changed", "--patterns", "--base", "HEAD"], undefined, engine);
        const original = "emit('<script>' + JSON.stringify(originalData));\n";
        write("before.ts", original);
        commit("before.ts");
        git("config", "diff.renames", "false");
        git("mv", "before.ts", "after.ts");
        expect(scan(), 0, /1 files linted, 0 findings/);
        write("after.ts", `${original}emit('<script>' + JSON.stringify(more));\n`);
        const result = scan();
        expect(result, 1, /after\.ts:2:\d+ nuot\/no-unsafe-code-interpolation /);
        assert.match(result.stdout, /1 files linted, 1 findings/);

        write("before.ts", original);
        const recreated = scan();
        expect(recreated, 1, /before\.ts:1:\d+ nuot\/no-unsafe-code-interpolation /);
        assert.match(recreated.stdout, /2 files linted, 2 findings/);
    });

    test(`changed keeps ${engine} head findings when the base cannot be parsed`, (t) => {
        const { write, commit, run } = fixture(t);
        const args = ["changed", "--patterns", "--base", "HEAD"];
        write("web/fix.mjs", "export const broken = (;");
        commit("web/fix.mjs");
        write("web/fix.mjs", "export const ok = true;");
        expect(run(args, "web", engine), 0, /0 findings/);

        write("web/fix.mjs", "emit('<script>' + JSON.stringify(data));");
        const result = run(args, "web", engine);
        assert.equal(result.status, 2);
        assert.match(result.stdout, /^web\/fix.mjs:1:\d+ nuot\/no-unsafe-code-interpolation /);
        assert.doesNotMatch(result.stdout, /files linted/);
        assert.match(result.stderr, /Incomplete scan.*base/);
        assert.match(result.stderr, /Cannot lint web\/fix.mjs: Unexpected token/);
    });
}

test("changed reports findings on a rename into the scan scope", (t) => {
    const { git, write, commit, run } = fixture(t, { exclude: ["ignored.ts"] });
    write("ignored.ts", "emit('<script>' + JSON.stringify(data));");
    commit("ignored.ts");
    git("mv", "ignored.ts", "visible.ts");
    expect(run(["changed", "--patterns", "--base", "HEAD"]), 1, /visible\.ts:1:.*nuot\//);
});

test("changed keeps ESLint findings when the base cannot be parsed", (t) => {
    const { write, commit, run } = fixture(t, { complexityLimit: 2 });
    write("fix.ts", "const broken = (;");
    commit("fix.ts");
    write("fix.ts", complex(3));
    const result = run(["changed", "--base", "HEAD"]);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /Cognitive Complexity from 3/);
    assert.match(result.stderr, /Incomplete scan.*base/);
    assert.match(result.stderr, /Cannot lint fix.ts/);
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

test("changed compares the source line after each JavaScript line ending", (t) => {
    const rule = "nuot/no-incomplete-html-tag-filter";
    const { write, commit, run } = fixture(t, { rules: { [rule]: "error" } });
    const source = (name: string) =>
        ["\r", "\u2028", "\u2029"]
            .map((end, i) => `${end}const ${name}${i} = /<script>/;`)
            .join("");
    write("page.ts", source("old"));
    commit("page.ts");
    write("page.ts", source("new"));
    for (const extra of [["--patterns"], []]) {
        const result = run(["changed", "--base", "HEAD", ...extra]);
        expect(result, 1, /3 findings/);
        for (const line of [2, 3, 4]) assert.ok(result.stdout.includes(`page.ts:${line}:`));
    }
});

test("changed follows SonarJS line references across insertions and deletions", (t) => {
    const { write, commit, run } = fixture(t, {
        rules: {
            "sonarjs/no-identical-functions": "error",
            "sonarjs/no-duplicated-branches": "error",
            "sonarjs/no-identical-conditions": "error",
            "sonarjs/no-element-overwrite": "error",
            "sonarjs/call-argument-line": "error",
        },
    });
    const body = `(n) {
    const x = Math.abs(n);
    const y = Math.round(x);
    const z = Math.sqrt(y);
    return z + 1;
}`;
    const source = `function first${body}
function second${body}
function branch(n) {
    if (n === 1) {
        report(n);
        return 1;
    } else if (n === 2) {
        report(n);
        return 1;
    } else if (n === 1) {
        return 2;
    }
    return 0;
}
items[0] = 1;
items[0] = 2;
report
(42);
`;
    const args = ["changed", "--base", "HEAD"];
    write("a.js", source);
    commit("a.js");
    expect(run(["all"]), 1, /5 findings/);
    write("a.js", `// heading\n${source}`);
    expect(run(args), 0, /0 findings/);
    commit("a.js");
    write("a.js", source);
    expect(run(args), 0, /0 findings/);
    write("a.js", `${source}function third${body}`);
    const extra = run(args);
    expect(extra, 1, /S4144 .*line 1\./);
    assert.match(extra.stdout, /1 findings/);
    write("a.js", source.replace("first", "replacement"));
    expect(run(args), 1, /S4144 .*line 1\./);
});

const typedSettings = {
    typed: { project: ["./tsconfig.json"], canaryFile: "src/index.ts" },
    duplicationMode: "touched",
};

test("changed compares importers with the types at each revision", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    const importer = `import type { Flags } from "./api";
export function pick(a: string, upper: Flags["upper"]) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
export function old(n: number, sign: boolean) {
    return sign ? Math.abs(n) : Math.floor(n);
}
`;
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/types.ts", "export interface Flags { upper: string }");
    write("src/api.ts", 'export type { Flags } from "./types";');
    write("src/index.ts", importer);
    write("src/other.ts", "export const unrelated = 1;");
    commit("tsconfig.json", "src/types.ts", "src/api.ts", "src/index.ts", "src/other.ts");
    expect(run(["all"]), 1, /1 findings/);
    write("src/types.ts", "export interface Flags { upper: boolean }");
    expect(run(["all"]), 1, /2 findings/);
    const args = ["changed", "--base", "HEAD"];
    for (const suffix of ["", "// edited\n"]) {
        write("src/index.ts", importer + suffix);
        const result = run(args, "src");
        expect(result, 1, /src\/index.ts:3:.*S2301/);
        assert.match(result.stdout, /3 files linted, 1 findings/);
    }
    expect(run([...args, "--patterns"]), 0, /2 files linted/);
});

const selector = `export function pick(text: string, upper: typeof flag): string {
    return upper ? text.toUpperCase() : text.toLowerCase();
}
`;

test("changed follows a type through a JavaScript re-export", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/types.ts", 'export const flag: string = "x";');
    write("src/bridge.js", 'export { flag } from "./types";');
    write("src/index.ts", `import { flag } from "./bridge.js";\n${selector}`);
    commit("tsconfig.json", "src/types.ts", "src/bridge.js", "src/index.ts");
    expect(run(["all"]), 0, /0 findings/);
    write("src/types.ts", "export const flag: boolean = true;");
    const all = run(["all"]);
    expect(all, 1, /src\/index.ts:3:12 .*S2301/);
    const changed = run(["changed", "--base", "HEAD"], "src");
    expect(changed, 1, /2 files linted, 1 findings/);
    assert.equal(changed.stdout.split("\n")[0], all.stdout.split("\n")[0]);
});

test("changed excludes existing findings when JavaScript supplies a type", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    const source = `import { flag } from "./flag.js";\n${selector}export const marker = 1;`;
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/flag.js", "export let flag = false;");
    write("src/index.ts", source);
    commit("tsconfig.json", "src/flag.js", "src/index.ts");
    const before = run(["all"]);
    expect(before, 1, /S2301/);
    write("src/index.ts", source.replace("marker = 1", "marker = 2"));
    assert.equal(run(["all"]).stdout, before.stdout);
    expect(run(["changed", "--base", "HEAD"]), 0, /0 findings/);
});

test("changed compares JavaScript exports at each revision even with a TypeScript edit", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    const source = `import { flag } from "./flag.js";\n${selector}export const marker = 1;`;
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/flag.js", 'export let flag = "x";');
    write("src/index.ts", source);
    commit("tsconfig.json", "src/flag.js", "src/index.ts");
    expect(run(["all"]), 0, /0 findings/);
    write("src/flag.js", "export let flag = false;");
    const all = run(["all"]);
    expect(all, 1, /src\/index.ts:3:12 .*S2301/);
    for (const text of [source.replace("marker = 1", "marker = 2"), source]) {
        write("src/index.ts", text);
        const changed = run(["changed", "--base", "HEAD"]);
        expect(changed, 1, /2 files linted, 1 findings/);
        assert.equal(changed.stdout.split("\n")[0], all.stdout.split("\n")[0]);
    }
});

test("a typed rename still resolves the original import after its directory disappears", (t) => {
    const { root, git, write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/old/flags.ts", "export const flag: boolean = true;");
    const source = `import { flag } from "./old/flags";\n${selector}`;
    write("src/index.ts", source);
    commit("tsconfig.json", "src/old/flags.ts", "src/index.ts");
    const before = run(["all"]);
    expect(before, 1, /S2301/);
    git("mv", "src/old/flags.ts", "src/flags.ts");
    write("src/index.ts", source.replace("./old/flags", "./flags"));
    const args = ["changed", "--base", "HEAD"];
    expect(run(args), 0, /2 files linted, 0 findings/);
    rmdirSync(path.join(root, "src/old"));
    assert.equal(run(["all"]).stdout, before.stdout);
    expect(run(args), 0, /2 files linted, 0 findings/);
});

test("a typed rename keeps its original diagnostics and checks new imports", (t) => {
    const { git, write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/index.ts", "export const n = 1;");
    const code = `export function pick(a: string, upper: boolean) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`;
    write("src/old.ts", code);
    commit("tsconfig.json", "src/index.ts", "src/old.ts");
    git("mv", "src/old.ts", "src/new.ts");
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings/);
});

test("an importer reads the current exports of the typed canary file", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/index.ts", "export type Flag = string;");
    write(
        "src/a.ts",
        `import type { Flag } from "./index";
export function pick(a: string, upper: Flag) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`,
    );
    commit("tsconfig.json", "src/index.ts", "src/a.ts");
    write("src/index.ts", "export type Flag = boolean;");
    expect(run(["changed", "--base", "HEAD"]), 1, /src\/a.ts:3:.*S2301/);
});

test("a new module can resolve an existing import without changing the importer", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write(
        "src/index.ts",
        `import type { Flag } from "./flags";
export function pick(a: string, upper: Flag) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`,
    );
    commit("tsconfig.json", "src/index.ts");
    write("src/flags.ts", "export type Flag = boolean;");
    expect(run(["changed", "--base", "HEAD"]), 1, /2 files linted, 1 findings/);
});

test("changed follows indexed access to a private field whose type disappears from declarations", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/bridge.ts", "export class Bridge { private value!: string; }");
    write(
        "src/index.ts",
        `import type { Bridge } from "./bridge";
export function pick(text: string, upper: Bridge["value"]) {
    return upper ? text.toUpperCase() : text.toLowerCase();
}
`,
    );
    commit("tsconfig.json", "src/bridge.ts", "src/index.ts");
    expect(run(["all"]), 0, /0 findings/);
    write("src/bridge.ts", "export class Bridge { private value!: boolean; }");
    const all = run(["all"]);
    expect(all, 1, /src\/index.ts:3:12 .*S2301/);
    const changed = run(["changed", "--base", "HEAD"]);
    expect(changed, 1, /2 files linted, 1 findings/);
    assert.equal(changed.stdout.split("\n")[0], all.stdout.split("\n")[0]);
});

test("a typed implementation change with identical declarations skips importers", (t) => {
    const { write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/index.ts", 'export { n } from "./values";');
    write("src/values.ts", "export const n: number = 1;");
    commit("tsconfig.json", "src/index.ts", "src/values.ts");
    write("src/values.ts", "// private implementation detail\nexport const n: number = 2;");
    expect(run(["changed", "--base", "HEAD"]), 0, /1 files linted, 0 findings/);
});

test("an import that first resolves after a rename can introduce a typed finding", (t) => {
    const { git, write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write(
        "src/index.ts",
        `import type { Flag } from "./flags";
export function pick(a: string, upper: Flag) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`,
    );
    write("src/old.ts", "export type Flag = boolean;");
    commit("tsconfig.json", "src/index.ts", "src/old.ts");
    git("mv", "src/old.ts", "src/flags.ts");
    expect(run(["changed", "--base", "HEAD"]), 1, /2 files linted, 1 findings/);
});

test("typed comparison gives explicit projects precedence over matching globs", (t) => {
    const { write, commit, run } = fixture(t, {
        ...typedSettings,
        typed: { ...typedSettings.typed, project: ["tsconfig.*.json", "tsconfig.json"] },
    });
    for (const [file, name] of [
        ["tsconfig.json", "flags"],
        ["tsconfig.build.json", "other"],
    ]) {
        write(
            file,
            JSON.stringify({
                include: ["src"],
                compilerOptions: { paths: { flags: [`./src/${name}.ts`] } },
            }),
        );
    }
    write(
        "src/index.ts",
        `import type { Flag } from "flags";
export function pick(a: string, upper: Flag) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`,
    );
    write("src/flags.ts", "export type Flag = string;");
    write("src/other.ts", "export type Flag = boolean;");
    commit(".");
    expect(run(["all"]), 0, /0 findings/);
    write("src/flags.ts", "export type Flag = boolean;");
    expect(run(["changed", "--base", "HEAD"]), 1, /src\/index.ts:3:.*S2301/);
});

test("typed comparison keeps head findings when a base blob is unavailable", (t) => {
    const { root, git, write, commit, run } = fixture(t, typedSettings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("src/index.ts", "export const value = 0;");
    commit(".");
    write(
        "src/index.ts",
        `export function pick(a: string, upper: boolean) {
    return upper ? a.toUpperCase() : a.toLowerCase();
}
`,
    );
    git("add", "src/index.ts");
    const oid = git("rev-parse", "HEAD:src/index.ts").toString().trim();
    const blob = path.join(root, ".git", "objects", oid.slice(0, 2), oid.slice(2));
    renameSync(blob, `${blob}.missing`);
    const result = run(["changed", "--base", "HEAD"]);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /src\/index.ts:2:.*S2301/);
    assert.match(result.stderr, /Incomplete scan.*base/);
    assert.doesNotMatch(result.stdout, /files linted/);
});

test("adding a final LF preserves a reference on the last line", (t) => {
    const { write, commit, run } = fixture(t, {
        rules: { "sonarjs/no-element-overwrite": "error" },
        duplicationMode: "touched",
    });
    const writes = "items[0] = 1; items[0] = 2;";
    write("a.js", writes);
    commit("a.js");
    write("a.js", `${writes}\n`);
    expect(run(["all"]), 1, /S4143 .*line 1\./);
    expect(run(["changed", "--base", "HEAD"]), 0, /0 findings/);
});

for (const mode of ["binary", "color"]) {
    test(`changed follows references when Git displays a ${mode} diff`, (t) => {
        const { git, write, commit, run } = fixture(t, {
            rules: { "sonarjs/no-element-overwrite": "error" },
            duplicationMode: "touched",
        });
        if (mode === "binary") write(".gitattributes", "*.js -diff\n");
        else git("config", "color.diff", "always");
        const writes = "items[0] = 1;\nitems[0] = 2;\n";
        write("a.js", writes);
        commit("a.js");
        const args = ["changed", "--base", "HEAD"];
        write("a.js", `// heading\n${writes}`);
        expect(run(args), 0, /0 findings/);
        write("a.js", writes.replace("= 1;", "= 3;"));
        expect(run(args), 1, /S4143 .*line 1\./);
    });
}

test("changed follows line references across JavaScript line endings", (t) => {
    const { write, commit, run } = fixture(t, {
        rules: { "sonarjs/no-element-overwrite": "error" },
        duplicationMode: "touched",
    });
    const endings = { cr: "\r", ls: "\u2028", ps: "\u2029", crlf: "\r\n", lf: "\n" };
    const writes = (end: string) => `items[0] = 1;${end}items[0] = 2;${end}`;
    for (const [name, end] of Object.entries(endings)) write(`${name}.js`, writes(end));
    commit(".");
    const args = ["changed", "--base", "HEAD"];
    for (const [name, end] of Object.entries(endings)) {
        write(`${name}.js`, `${writes(end)}// note${end}`);
    }
    expect(run(args), 0, /5 files linted, 0 findings/);
    write("cr.js", `// heading\n${writes("\n")}`);
    write("lf.js", `// heading\u2028${writes("\u2028")}`);
    write("ls.js", writes("\n"));
    expect(run(args), 0, /0 findings/);
    write("cr.js", writes("\r").replace("= 1", "= 3"));
    write("ps.js", `${writes("\u2029")}items[0] = 3;\u2029`);
    const result = run(args);
    expect(result, 1, /2 findings/);
    assert.match(result.stdout, /cr.js:2:.*S4143/);
    assert.match(result.stdout, /ps.js:3:.*S4143/);
});
