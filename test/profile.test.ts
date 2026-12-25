import assert from "node:assert/strict";
import { test } from "node:test";
import { expect, fixture } from "./fixture.ts";

const profile = (rules: object[], rest: object = {}) =>
    JSON.stringify({
        format: 1,
        name: "Sonar way",
        generated: "2026-12-14",
        plugins: { "eslint-plugin-sonarjs": "4.2.3" },
        rules,
        ...rest,
    });

const same = "export const same = (a) => a - a;\n";
const flag = "export const flag = (v) => v == true;\n";
const nested =
    "export function calc(x) {\n" +
    Array.from({ length: 4 }, (_, index) => `  if (x === ${index}) return ${index};\n`).join("") +
    "  return -1;\n}\n";

test("a profile switches its rules on by language and by main or test file", (t) => {
    const { write, run } = fixture(t, {
        profile: "sonar/profile.json",
        tests: ["tests/**"],
        complexityLimit: 2,
        minLines: 5,
        minTokens: 20,
    });
    write(
        "sonar/profile.json",
        profile([
            { key: "typescript:S1764", scope: "MAIN" },
            { key: "javascript:S1764", scope: "TEST" },
            { key: "typescript:S1125", scope: "ALL" },
        ]),
    );
    for (const file of ["src/a.ts", "src/b.js", "tests/a.ts", "tests/b.js"]) {
        write(file, same + flag + (file.endsWith("a.ts") ? nested : ""));
    }
    const result = run(["all"]);
    const found = result.stdout.split("\n").flatMap((line) => {
        const match = /^(\S+?):\d+:\d+ (\S+) /.exec(line);
        return match ? [`${match[1]} ${match[2]}`] : [];
    });
    assert.deepEqual(
        found.sort(),
        [
            "src/a.ts typescript:S1125",
            "src/a.ts typescript:S1764",
            "src/a.ts typescript:S3776",
            "tests/a.ts typescript:S1125",
            "tests/b.js javascript:S1764",
        ],
        result.stdout + result.stderr,
    );
    expect(result, 1, /5 findings, 0 clones\. Profile: Sonar way, 2026-12-14\.\n/);
});

test("nuot.json settings and a rule named in the profile win over what Nuot derives", (t) => {
    const settings = {
        profile: "profile.json",
        rules: { "sonarjs/no-redundant-boolean": "off" },
        overrides: [{ files: ["src/legacy/**"], rules: { eqeqeq: "off" } }],
    };
    const { write, run } = fixture(t, settings);
    write(
        "profile.json",
        profile([
            { key: "javascript:S1125", scope: "ALL" },
            { key: "javascript:S1764", scope: "ALL", rule: "eqeqeq" },
        ]),
    );
    write("src/a.js", same + flag);
    write("src/legacy/a.js", flag);
    const result = run(["all"]);
    expect(result, 1, /2 files linted, 1 findings/);
    assert.match(result.stdout, /^src\/a\.js:2:\d+ javascript:S1764 \(eqeqeq\) /m);
    expect(run(["all", "--patterns"]), 0, /2 files linted, 0 findings\.\n/);
});

test("typed mode with a profile reports the canary rule only where the profile has it", (t) => {
    const { write, run } = fixture(t, {
        profile: "profile.json",
        tests: ["tests/**"],
        typed: { project: ["./tsconfig.json"], canaryFile: "src/a.ts" },
    });
    write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }));
    write("profile.json", profile([{ key: "typescript:S2301", scope: "MAIN" }]));
    const source =
        "export function pick(a: string, upper: boolean): string {\n" +
        "  return upper ? a.toUpperCase() : a.toLowerCase();\n}\n";
    write("src/a.ts", source);
    write("tests/a.ts", source);
    const result = run(["all"]);
    expect(result, 1, /2 files linted, 1 findings/);
    assert.match(result.stdout, /^src\/a\.ts:2:\d+ typescript:S2301 /m);
});

test("a profile Nuot cannot read stops the scan and names the file", (t) => {
    const { write, run } = fixture(t, { profile: "profile.json" });
    write("src/a.ts", "export const a = 1;\n");
    expect(run(["all"]), 2, /Cannot read the profile .*profile\.json: ENOENT/);
    const rejected: [string, RegExp][] = [
        [profile([], { format: 2 }), /profile\.json: format 2 is not supported.*format 1/],
        [profile([], { name: "" }), /profile\.json: name must be/],
        [profile([], { generated: "today" }), /profile\.json: generated must be/],
        [profile([], { plugins: { a: 1 } }), /profile\.json: plugins must/],
        [profile([], { rules: {} }), /profile\.json: rules must be an array/],
        [profile([{ key: "css:S1", scope: "ALL" }]), /profile\.json: rules\[0\]\.key must/],
        [
            profile([{ key: "typescript:S1764", scope: "main" }]),
            /profile\.json: rules\[0\]\.scope must/,
        ],
        [
            profile([{ key: "typescript:S1764", scope: "ALL", rule: 1 }]),
            /profile\.json: rules\[0\]\.rule must/,
        ],
        ["{", /Cannot read the profile .*profile\.json: /],
        ["null", /profile\.json: format undefined is not supported/],
    ];
    for (const [text, message] of rejected) {
        write("profile.json", text);
        expect(run(["all"]), 2, message);
    }
    write("nuot.json", JSON.stringify({ profile: 1 }));
    expect(run(["all"]), 2, /profile must be the path of a profile file/);
    write("nuot.json", JSON.stringify({ profile: "profile.json", tests: "tests/**" }));
    expect(run(["all"]), 2, /tests must be an array of globs/);
    write("nuot.json", JSON.stringify({ tests: ["tests/**"] }));
    expect(run(["all"]), 2, /tests has no effect without profile/);
});

test("a profile rule that cannot run is listed with the reason and the scan goes on", (t) => {
    const demo = { rules: { typed: { meta: { docs: { requiresTypeChecking: true } } } } };
    const { write, run } = fixture(t, {
        profile: "profile.json",
        plugins: { "@demo/x": "eslint-plugin-demo" },
    });
    write(
        "node_modules/eslint-plugin-demo/package.json",
        JSON.stringify({ name: "eslint-plugin-demo", main: "index.js" }),
    );
    write(
        "node_modules/eslint-plugin-demo/index.js",
        `module.exports = ${JSON.stringify(demo)}; module.exports.rules.typed.create = () => { throw new Error("no types"); };\n`,
    );
    write(
        "profile.json",
        profile([
            { key: "typescript:S1764", scope: "ALL" },
            { key: "typescript:S99990", scope: "ALL" },
            { key: "javascript:S99990", scope: "ALL" },
            { key: "typescript:S99991", scope: "ALL", rule: "sonarjs/does-not-exist" },
            { key: "typescript:S99992", scope: "ALL", rule: "does-not-exist" },
            { key: "typescript:S2933", scope: "MAIN" },
            { key: "typescript:S99993", scope: "ALL", rule: "@demo/x/typed" },
            { key: "javascript:S99993", scope: "ALL", rule: "@demo/x/typed" },
            { key: "javascript:S99994", scope: "ALL", rule: "nuot/no-void-result" },
        ]),
    );
    write("src/a.ts", same);
    write("src/b.js", "function log() {}\nexport const b = log();\n");
    const result = run(["all"]);
    expect(result, 1, /2 files linted, 2 findings/);
    assert.match(result.stdout, /^src\/b\.js:2:\d+ javascript:S99994 \(nuot\/no-void-result\) /m);
    assert.deepEqual(
        result.stdout.split("\n").filter((line) => line.startsWith("not run")),
        [
            "not run, no known ESLint rule: typescript:S99990, javascript:S99990",
            'not run, no such rule in the installed "sonarjs" plugin: typescript:S99991 (sonarjs/does-not-exist)',
            "not run, no such rule in the installed ESLint: typescript:S99992 (does-not-exist)",
            'not run, "@typescript-eslint" is not in "plugins": typescript:S2933 (@typescript-eslint/prefer-readonly)',
            'not run, needs type information and "typed" is not set: typescript:S99993 (@demo/x/typed)',
            "not run, needs type information and Nuot has none for JavaScript: javascript:S99993 (@demo/x/typed)",
        ],
    );
    const settings = { rules: { "sonarjs/does-not-exist": "error" } };
    write("nuot.json", JSON.stringify(settings));
    expect(run(["all"]), 2, /Could not find "does-not-exist" in plugin "sonarjs"/);
});

test("sonar-project.properties names the test files and the issues Sonar ignores", (t) => {
    const settings = { profile: "profile.json", complexityLimit: 2 };
    const { write, run } = fixture(t, settings);
    write(
        "profile.json",
        profile([
            { key: "typescript:S1764", scope: "MAIN" },
            { key: "typescript:S1125", scope: "ALL" },
            { key: "javascript:S1125", scope: "ALL" },
        ]),
    );
    write(
        "sonar-project.properties",
        [
            "# sonar.test.inclusions=src/**",
            "! a comment that ends in a backslash does not go on \\",
            "sonar.test.inclusions = \\",
            "    **/tests/**,\\",
            "    **/*.test.ts",
            "sonar.issue.ignore.multicriteria=one, two",
            "sonar.issue.ignore.multicriteria.one.ruleKey=typescript:S1125",
            "sonar.issue.ignore.multicriteria.one.resourceKey=src/legacy/**",
            "sonar.issue.ignore.multicriteria.two.ruleKey:*:S3776",
            "sonar.issue.ignore.multicriteria.two.resourceKey:src/legacy/**",
        ].join("\r\n"),
    );
    for (const file of ["src/a.ts", "src/legacy/a.ts", "src/a.test.ts", "tests/a.ts"]) {
        write(file, same + flag + nested);
    }
    write("src/legacy/b.js", flag);
    const found = () =>
        run(["all"])
            .stdout.split("\n")
            .flatMap((line) => /^(\S+?):\d+:\d+ (\S+) /.exec(line)?.slice(1).join(" ") ?? [])
            .sort();
    const outsideLegacy = [
        "src/a.test.ts typescript:S1125",
        "src/a.ts typescript:S1125",
        "src/a.ts typescript:S1764",
        "src/a.ts typescript:S3776",
        "src/legacy/a.ts typescript:S1764",
        "src/legacy/b.js javascript:S1125",
        "tests/a.ts typescript:S1125",
    ];
    assert.deepEqual(found(), outsideLegacy);

    // `tests` and `rules` in nuot.json win.
    const rules = { "sonarjs/no-redundant-boolean": "error" };
    write("nuot.json", JSON.stringify({ ...settings, rules, tests: [] }));
    const all = found();
    assert.ok(all.includes("tests/a.ts typescript:S1764"), all.join("\n"));
    assert.ok(all.includes("src/legacy/a.ts typescript:S1125"), all.join("\n"));

    write(
        "sonar-project.properties",
        "sonar.issue.ignore.multicriteria=one\nsonar.issue.ignore.multicriteria.one.ruleKey=*\n",
    );
    expect(run(["all"]), 2, /multicriteria "one" needs a ruleKey and a resourceKey/);
    write("nuot.json", JSON.stringify({ complexityLimit: 20 }));
    expect(run(["all"]), 0, /0 findings/);
});
