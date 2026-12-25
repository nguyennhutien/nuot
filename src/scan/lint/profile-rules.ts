import type { Linter } from "eslint";
import type { ProfileRule } from "../profile.ts";
import { complexity } from "./findings.ts";
import type { Language } from "./sonar-keys.ts";

const languageGlobs: Record<Language, string> = {
    typescript: "**/*.{ts,cts,mts,tsx}",
    javascript: "**/*.{js,cjs,mjs,jsx}",
};
const languages = Object.keys(languageGlobs) as Language[];

/** A profile entry with the ESLint rule that reports it. */
export type ActiveRule = ProfileRule & { rule: string };

/**
 * The profile as ESLint config blocks: MAIN rules on main files, TEST rules on
 * test files, each for its own language. They go before the settings in
 * `nuot.json`, so those win. SonarQube measures no complexity on test files.
 */
export function profileBlocks(rules: ActiveRule[], tests: string[]): Linter.Config[] {
    const select = (language: Language, scope: "MAIN" | "TEST") =>
        Object.fromEntries(
            rules
                .filter((entry) => entry.key.startsWith(`${language}:`))
                .filter((entry) => entry.scope === scope || entry.scope === "ALL")
                .map((entry) => [entry.rule, "error" as const]),
        );
    const main = languages.map((language) => ({
        files: [languageGlobs[language]],
        ignores: tests,
        rules: select(language, "MAIN"),
    }));
    if (tests.length === 0) return main;
    return [
        ...main,
        { files: tests, rules: { [complexity]: "off" } },
        ...languages.map((language) => ({
            // Both globs of a pair have to match.
            files: tests.map((glob) => [glob, languageGlobs[language]]),
            rules: select(language, "TEST"),
        })),
    ];
}
