import { readFileSync } from "node:fs";
import path from "node:path";
import parser from "@typescript-eslint/parser";
import { ESLint, type Linter } from "eslint";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import type { Program } from "typescript";
import type { ScanConfig } from "../../config.ts";
import { activeLintRules, patternRules } from "../patterns.ts";
import { complexity, type Finding, sourceLines } from "./findings.ts";
import { arrayCallbackArity } from "./rules/array-callback-arity.ts";
import { nosonar, nosonarRule } from "./rules/nosonar.ts";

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

/** The rules under the `nuot/` prefix. */
export const nuot: ESLint.Plugin = {
    rules: { ...patternRules, "array-callback-arity": arrayCallbackArity, nosonar },
};

/**
 * `profile` holds the blocks of a Sonar profile. With one, the typed canary runs
 * only where the profile has that rule: check it on a linter without the blocks.
 */
export function createLinter(
    root: string,
    config: ScanConfig,
    plugins: Record<string, ESLint.Plugin> = {},
    profile?: Linter.Config[],
    programs?: Program[],
) {
    const typed = config.typed;
    // `complexityLimit` sets this one.
    const { [complexity]: _, ...rules } = config.rules;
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
                    nuot,
                },
                linterOptions: {
                    reportUnusedDisableDirectives: "off",
                    reportUnusedInlineConfigs: "off",
                },
                rules: { [complexity]: ["error", config.complexityLimit] },
            },
            // Before every setting of the config file, so each of those wins.
            ...(profile ?? []),
            { files: [extensions], rules: { ...rules, [nosonarRule]: "error" } },
            ...(typed
                ? [
                      {
                          files: [typedExtensions],
                          languageOptions: {
                              parserOptions: {
                                  ...(programs ? { programs } : { project: typed.project }),
                                  tsconfigRootDir: root,
                                  disallowAutomaticSingleRunInference: true,
                              },
                          },
                          rules: profile
                              ? { ...typed.rules }
                              : { ...typed.rules, [canary]: "error" as const },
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

// Some rules expand the template before ESLint sees it, leaving no messageId.
const lineReferences = new Set(
    Object.entries(sonarjs.rules ?? {})
        .filter(([, rule]) =>
            Object.values(rule.meta?.messages ?? {}).some((text) => text.includes("line {{line}}")),
        )
        .map(([name]) => `sonarjs/${name}`),
);

function referenceOffset({ ruleId, message }: Linter.LintMessage) {
    if (!lineReferences.has(ruleId as string)) return;
    const start = message.lastIndexOf("line ") + 5;
    if (start >= 5 && /^\d+/.test(message.slice(start))) return start;
}

export async function lint(linter: ESLint, file: string, source: string): Promise<Finding[]> {
    const enabled = await enabledRules(linter, file);
    const [result] = await activeLintRules.run(enabled, () =>
        linter.lintText(source, { filePath: file }),
    );
    const invalid = result?.messages.find((message) => message.fatal || message.ruleId === null);
    if (!result || invalid) {
        throw new Error(`Cannot lint ${file}: ${invalid?.message ?? "no result"}`);
    }
    const suppressed = new Set(
        result.messages.filter((message) => message.ruleId === nosonarRule).map((m) => m.line),
    );
    const lines = sourceLines(source);
    return result.messages
        .filter((message) => enabled.has(message.ruleId as string) && !suppressed.has(message.line))
        .map((message) => ({
            ...message,
            text: lines[message.line - 1]?.trim() ?? "",
            reference: referenceOffset(message),
        }));
}

export async function verifyTyped(
    linter: ESLint,
    root: string,
    { canaryFile: file, project }: NonNullable<ScanConfig["typed"]>,
) {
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
    // The parser caches the probe in its watch program. Restore the real
    // exports before another file can import them.
    const filePath = path.resolve(root, file);
    parser.parseForESLint(readFileSync(filePath, "utf8"), {
        filePath,
        project,
        tsconfigRootDir: root,
        disallowAutomaticSingleRunInference: true,
    });
}
