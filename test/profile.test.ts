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
        [profile([], { rules: {} }), /profile\.json: rules must list at least one rule/],
        [profile([]), /profile\.json: rules must list at least one rule/],
        [profile([], { generated: "2026-12-14T00:00:00Z" }), /profile\.json: generated must be/],
        [profile([], { generated: "2026-99-99" }), /profile\.json: generated must be/],
        [profile([], { plugins: undefined }), /profile\.json: plugins must/],
        [profile([], { plugin: {} }), /profile\.json: unknown field "plugin"/],
        [
            profile([{ key: "typescript:S1764", scope: "ALL", Rule: "eqeqeq" }]),
            /profile\.json: unknown field "rules\[0\]\.Rule"/,
        ],
        [profile([{ key: "css:S1", scope: "ALL" }]), /profile\.json: rules\[0\]\.key must/],
        [profile([{ key: "typescript:", scope: "ALL" }]), /profile\.json: rules\[0\]\.key must/],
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
    for (const value of [1, ""]) {
        write("nuot.json", JSON.stringify({ profile: value }));
        expect(run(["all"]), 2, /profile must be the path of a profile file/);
    }
    for (const tests of ["tests/**", [1]]) {
        write("nuot.json", JSON.stringify({ profile: "profile.json", tests }));
        expect(run(["all"]), 2, /tests must be an array of globs/);
    }
    for (const glob of ["", "!tests/helpers/**"]) {
        write("nuot.json", JSON.stringify({ profile: "profile.json", tests: [glob] }));
        expect(run(["all"]), 2, /tests cannot hold an empty glob or one that starts with "!"/);
    }
    write("nuot.json", "null");
    expect(run(["all"]), 2, /nuot\.json: must hold a JSON object/);
    write("nuot.json", JSON.stringify({ tests: ["tests/**"] }));
    expect(run(["all"]), 2, /tests has no effect without profile/);
});

test("an empty change keeps the profile label and omits unavailable rules", (t) => {
    const { write, commit, run } = fixture(t, { profile: "profile.json" });
    write(
        "profile.json",
        profile([{ key: "typescript:S99991", scope: "ALL", rule: "sonarjs/does-not-exist" }]),
    );
    write("src/a.ts", same);
    commit("nuot.json", "profile.json", "src/a.ts");

    const label = /Profile: Sonar way, 2026-12-14\.\n$/;
    const all = run(["all"]);
    expect(all, 0, label);
    assert.match(all.stdout, /^not run, .*typescript:S99991/m);

    const changed = run(["changed", "--base", "HEAD"]);
    expect(changed, 0, label);
    assert.doesNotMatch(changed.stdout, /not run/);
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

test("an issue Sonar ignores stays ignored in test files and without any test glob", (t) => {
    const { write, run } = fixture(t, { profile: "profile.json" });
    write("profile.json", profile([{ key: "javascript:S1764", scope: "ALL" }]));
    write("src/a.js", same);
    write("tests/a.js", same);
    const ignore = (files: string) =>
        [
            "sonar.issue.ignore.multicriteria=one",
            "sonar.issue.ignore.multicriteria.one.ruleKey=javascript\\:S1764",
            `sonar.issue.ignore.multicriteria.one.resourceKey=${files}`,
        ].join("\r");
    write("sonar-project.properties", ignore("/src/**"));
    expect(run(["all"]), 1, /^tests\/a\.js.*\nnuot all: 2 files linted, 1 findings/);
    write("sonar-project.properties", `sonar.test.inclusions=tests/**\r${ignore("/tests/**")}`);
    expect(run(["all"]), 1, /^src\/a\.js.*\nnuot all: 2 files linted, 1 findings/);
});

test("typed.rules win over a profile found from a subdirectory", (t) => {
    const settings = {
        profile: "profile.json",
        typed: { project: ["./tsconfig.json"], canaryFile: "src/a.ts" },
    };
    const { write, run } = fixture(t, settings);
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    write("profile.json", profile([{ key: "typescript:S1764", scope: "ALL" }]));
    write("src/a.ts", "export const same = (a: number) => a - a;\n");
    expect(run(["all"], "src"), 1, /1 files linted, 1 findings/);
    const rules = { "sonarjs/no-identical-expressions": "off" };
    write("nuot.json", JSON.stringify({ ...settings, typed: { ...settings.typed, rules } }));
    expect(run(["all"]), 0, /1 files linted, 0 findings/);
});

test("changed checks both sides of a rename with the profile rules of the new path", (t) => {
    const { git, write, commit, run } = fixture(t, {
        profile: "profile.json",
        tests: ["tests/**"],
    });
    write("profile.json", profile([{ key: "javascript:S1764", scope: "MAIN" }]));
    write("tests/a.js", same);
    commit("nuot.json", "profile.json", "tests/a.js");
    git("switch", "-c", "feature");
    write("src/new.js", same);
    git("mv", "tests/a.js", "src/a.js");
    commit("src/new.js");
    // The moved line was there before, so only the added file has a new finding.
    expect(
        run(["changed", "--base", "main"]),
        1,
        /^src\/new\.js.*\nnuot changed: 2 files linted, 1 findings/,
    );
    expect(run(["all"]), 1, /2 files linted, 2 findings/);
});

test("a SonarJS rule that needs types is listed where there are none", (t) => {
    const { write, run } = fixture(t, { profile: "profile.json" });
    write(
        "profile.json",
        profile(
            ["typescript", "javascript"].flatMap((language) =>
                // S2699 is marked as typed and works without types. S4043 does not.
                ["S4043", "S2699"].map((id) => ({ key: `${language}:${id}`, scope: "ALL" })),
            ),
        ),
    );
    write("tsconfig.json", JSON.stringify({ include: ["src"] }));
    const source = "const xs = [3, 1];\nexport const ys = xs.reverse();\n";
    write("src/a.ts", source);
    write("src/b.js", source);
    const js =
        "not run, needs type information and Nuot has none for JavaScript: javascript:S4043 (sonarjs/no-misleading-array-reverse)";
    const listed = (stdout: string) =>
        stdout.split("\n").filter((line) => line.startsWith("not run"));
    const untyped = run(["all"]);
    expect(untyped, 0, /0 findings/);
    assert.deepEqual(listed(untyped.stdout), [
        'not run, needs type information and "typed" is not set: typescript:S4043 (sonarjs/no-misleading-array-reverse)',
        js,
    ]);
    const typed = { project: ["./tsconfig.json"], canaryFile: "src/a.ts" };
    write("nuot.json", JSON.stringify({ profile: "profile.json", typed }));
    const result = run(["all"]);
    expect(result, 1, /^src\/a\.ts:2:\d+ typescript:S4043 /m);
    assert.deepEqual(listed(result.stdout), [js]);
});

test("test and excluded globs with braces also leave the duplication scan", (t) => {
    const settings = { profile: "profile.json", minLines: 5, minTokens: 20 };
    const { write, run } = fixture(t, settings);
    write("profile.json", profile([{ key: "javascript:S1764", scope: "MAIN" }]));
    write("src/a.test.js", nested);
    write("src/b.spec.js", nested);
    expect(run(["all"]), 1, /1 clones/);
    const tests = "**/*.{test,spec}.js";
    write("nuot.json", JSON.stringify({ ...settings, tests: [tests] }));
    expect(run(["all"]), 0, /2 files linted, 0 findings, 0 clones/);
    write("nuot.json", JSON.stringify({ ...settings, exclude: [tests] }));
    expect(run(["all"]), 0, /0 files linted, 0 findings, 0 clones/);
});

test("sonar-project.properties is read as Java and SonarQube read it", (t) => {
    const { write, run } = fixture(t, { profile: "profile.json" });
    write("profile.json", profile([{ key: "javascript:S1764", scope: "MAIN" }]));
    write("src/a.js", same);
    write("app/[id]/tests/deep/b.js", same);
    for (const text of [
        "sonar.test.inclusions **/tests/**",
        "folder=C:\\\\dir\\\\\nsonar.test.inclusions: **/tests/**",
        "sonar.test.inclusions=**/tests/**\\",
        "sonar.test.inclu\\\n  sions = **/tests/**",
        "sonar.test.inclusions=/app/**",
        "sonar.test.inclusions=app/[id]/**",
        "sonar.test.inclusions=app/**b.js",
        "sonar.test.inclusions=\\\\app\\\\[id]\\\\**",
    ]) {
        write("sonar-project.properties", text);
        expect(run(["all"]), 1, /^src\/a\.js.*\nnuot all: 2 files linted, 1 findings/);
    }
});
