import parser from "@typescript-eslint/parser";
import { ESLint, type Linter } from "eslint";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import type { ScanConfig } from "../../config.ts";
import { arrayCallbackArity } from "./rules/array-callback-arity.ts";
import { nosonar, nosonarRule } from "./rules/nosonar.ts";

type Finding = Linter.LintMessage & { text: string };

const complexity = "sonarjs/cognitive-complexity";
const canary = "sonarjs/no-selector-parameter";
const extensions = "**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}";
const typedExtensions = "**/*.{ts,cts,mts,tsx}";

/**
 * Rules about the file as a whole that SonarQube runs only on a file whose name
 * declares test cases. Since `eslint-plugin-sonarjs` 4.2.3 the rule no longer
 * checks the name itself: the layer that runs it does (its `requiredTestCaseFile`
 * metadata), and for these files that layer is nuot.
 */
export const testCaseRules = ["sonarjs/no-empty-test-file"];
/** `.test`, `.spec` or `.cy` before the suffix, as SonarJS `isTestCaseFile` reads a name. */
const testCaseFiles = "**/*.{test,spec,cy}.{js,cjs,mjs,jsx,ts,cts,mts,tsx}";

export function createLinter(
    root: string,
    config: ScanConfig,
    plugins: Record<string, ESLint.Plugin> = {},
) {
    const typed = config.typed;
    return new ESLint({
        cwd: root,
        overrideConfigFile: true,
        ignore: false,
        overrideConfig: [
            {
                files: [extensions],
                languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
                plugins: {
                    ...plugins,
                    sonarjs,
                    unicorn,
                    nuot: { rules: { "array-callback-arity": arrayCallbackArity, nosonar } },
                },
                linterOptions: {
                    reportUnusedDisableDirectives: "off",
                    reportUnusedInlineConfigs: "off",
                },
                rules: {
                    ...config.rules,
                    [complexity]: ["error", config.complexityLimit],
                    [nosonarRule]: "error",
                },
            },
            ...(typed
                ? [
                      {
                          files: [typedExtensions],
                          languageOptions: {
                              parserOptions: {
                                  project: typed.project,
                                  tsconfigRootDir: root,
                                  disallowAutomaticSingleRunInference: true,
                              },
                          },
                          rules: { ...typed.rules, [canary]: "error" as const },
                      },
                  ]
                : []),
            // After the base and typed blocks, so a matching override wins.
            ...config.overrides
                .filter((override) => override.rules)
                .map((override) => ({ files: override.files, rules: override.rules })),
            // Last, so no setting above switches these on for a helper or a fixture.
            {
                files: [extensions],
                ignores: [testCaseFiles],
                rules: Object.fromEntries(testCaseRules.map((rule) => [rule, "off" as const])),
            },
        ],
    });
}

/** Severity as ESLint accepts it: a level, or a level with options. */
function isOn(setting: Linter.RuleEntry | undefined) {
    const level = Array.isArray(setting) ? setting[0] : setting;
    return level !== undefined && level !== "off" && level !== 0;
}

/**
 * The rules nuot switched on for this path, asked of ESLint so the typed block
 * and any later per-glob setting count without a second copy of the config.
 * A message from any other rule is ESLint answering a comment about a rule it
 * has no definition of (`eslint-disable-next-line security/…`), not a finding.
 */
async function enabledRules(linter: ESLint, file: string) {
    const config = (await linter.calculateConfigForFile(file)) as Linter.Config | undefined;
    return new Set(
        Object.entries(config?.rules ?? {})
            .filter(([rule, setting]) => rule !== nosonarRule && isOn(setting))
            .map(([rule]) => rule),
    );
}

export async function lint(linter: ESLint, file: string, source: string): Promise<Finding[]> {
    const [result] = await linter.lintText(source, { filePath: file });
    const invalid = result?.messages.find((message) => message.fatal || message.ruleId === null);
    if (!result || invalid) {
        throw new Error(`Cannot lint ${file}: ${invalid?.message ?? "no result"}`);
    }
    const enabled = await enabledRules(linter, file);
    const suppressed = new Set(
        result.messages.filter((message) => message.ruleId === nosonarRule).map((m) => m.line),
    );
    const lines = source.split("\n");
    return result.messages
        .filter((message) => enabled.has(message.ruleId as string) && !suppressed.has(message.line))
        .map((message) => ({ ...message, text: lines[message.line - 1]?.trim() ?? "" }));
}

export async function verifyTyped(linter: ESLint, file: string) {
    const findings = await lint(
        linter,
        file,
        "export function pick(a: string, upper: boolean): string {\n" +
            "    return upper ? a.toUpperCase() : a.toLowerCase();\n" +
            "}\n",
    );
    if (!findings.some((finding) => finding.ruleId === canary)) {
        throw new Error(
            `Typed rule canary did not report on ${file}. Check the TSConfig and TypeScript versions.`,
        );
    }
}

function score(finding: Finding) {
    const value = /Cognitive Complexity from (\d+) to the \d+/.exec(finding.message)?.[1];
    if (value === undefined) throw new Error("Unexpected cognitive-complexity diagnostic format");
    return Number(value);
}

export function newFindings(
    head: Finding[],
    base: Finding[],
    mode: ScanConfig["complexityMode"] = "ratchet",
) {
    const ratchets = (finding: Finding) => mode === "ratchet" && finding.ruleId === complexity;
    const key = (finding: Finding) =>
        JSON.stringify([finding.ruleId, finding.text, ratchets(finding) ? "" : finding.message]);
    const groups = new Map<string, number[]>();
    for (const finding of base) {
        const id = key(finding);
        const value = ratchets(finding) ? score(finding) : 0;
        const scores = groups.get(id);
        if (scores) scores.push(value);
        else groups.set(id, [value]);
    }
    for (const values of groups.values()) values.sort((a, b) => a - b);

    return head.filter((finding) => {
        const values = groups.get(key(finding));
        const minimum = ratchets(finding) ? score(finding) : 0;
        const index = values?.findIndex((value) => value >= minimum) ?? -1;
        if (!values || index < 0) return true;
        values.splice(index, 1);
        return false;
    });
}
