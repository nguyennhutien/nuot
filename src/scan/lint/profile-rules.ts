import path from "node:path";
import type { ESLint, Linter } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import type { ScanConfig } from "../../config.ts";
import type { ProfileRule } from "../profile.ts";
import type { IgnoredIssue } from "../sonar-project.ts";
import { complexity } from "./findings.ts";
import { nuot } from "./linter.ts";
import type { Language, SonarKeys } from "./sonar-keys.ts";

const languageGlobs: Record<Language, string> = {
    typescript: "**/*.{ts,cts,mts,tsx}",
    javascript: "**/*.{js,cjs,mjs,jsx}",
};
const languages = Object.keys(languageGlobs) as Language[];

/** A profile entry with the ESLint rule that reports it. */
export type ActiveRule = ProfileRule & { rule: string };

/** Splits a rule as ESLint does: a scoped plugin name keeps every slash but the last. */
function splitRule(rule: string) {
    const slash = rule.startsWith("@") ? rule.lastIndexOf("/") : rule.indexOf("/");
    return { prefix: rule.slice(0, Math.max(slash, 0)), name: rule.slice(slash + 1) };
}

/** Why a rule cannot run here, or null when it can. ESLint would stop the scan on each. */
function obstacle(
    { key, rule }: ActiveRule,
    plugins: Record<string, ESLint.Plugin>,
    typed: ScanConfig["typed"],
) {
    const { prefix, name } = splitRule(rule);
    const plugin = { ...plugins, sonarjs, unicorn, nuot }[prefix] as ESLint.Plugin | undefined;
    if (prefix && !plugin) return `"${prefix}" is not in "plugins"`;
    const definition = prefix ? plugin?.rules?.[name] : builtinRules.get(name);
    if (!definition) {
        return `no such rule in the installed ${prefix ? `"${prefix}" plugin` : "ESLint"}`;
    }
    // A SonarJS rule without types stays silent; those of other plugins throw.
    const docs = definition.meta?.docs as { requiresTypeChecking?: boolean } | undefined;
    if (prefix === "sonarjs" || !docs?.requiresTypeChecking) return null;
    if (key.startsWith("javascript:")) {
        return "needs type information and Nuot has none for JavaScript";
    }
    return typed ? null : 'needs type information and "typed" is not set';
}

/** Sort profile entries into the rules to run and, by reason, the ones that cannot. */
export function resolveProfile(
    entries: ProfileRule[],
    keys: SonarKeys,
    plugins: Record<string, ESLint.Plugin>,
    typed: ScanConfig["typed"],
) {
    const active: ActiveRule[] = [];
    const notRun = new Map<string, string[]>();
    for (const entry of entries) {
        const rule = keys.rule(entry.key);
        const reason = rule ? obstacle({ ...entry, rule }, plugins, typed) : "no known ESLint rule";
        if (reason) {
            const label = rule ? `${entry.key} (${rule})` : entry.key;
            notRun.set(reason, [...(notRun.get(reason) ?? []), label]);
        } else if (rule) active.push({ ...entry, rule });
    }
    return { active, notRun };
}

/** Blocks that switch off each rule SonarQube ignores, for its files and language. */
function ignoredBlocks(rules: ActiveRule[], ignored: IgnoredIssue[]): Linter.Config[] {
    return ignored.flatMap(({ key, files }) =>
        languages.map((language) => {
            // Nuot measures complexity whether or not the profile lists it.
            const known = [...rules, { key: `${language}:S3776`, rule: complexity }];
            const matched = known.filter(
                (entry) => entry.key.startsWith(`${language}:`) && path.matchesGlob(entry.key, key),
            );
            return {
                files: [[files, languageGlobs[language]]],
                rules: Object.fromEntries(matched.map(({ rule }) => [rule, "off" as const])),
            };
        }),
    );
}

/**
 * The profile as ESLint config blocks: MAIN rules on main files, TEST rules on
 * test files, each for its own language. They go before the settings in
 * `nuot.json`, so those win. SonarQube measures no complexity on test files.
 */
export function profileBlocks(
    rules: ActiveRule[],
    tests: string[],
    ignored: IgnoredIssue[],
): Linter.Config[] {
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
    const off = ignoredBlocks(rules, ignored);
    if (tests.length === 0) return [...main, ...off];
    return [
        ...main,
        { files: tests, rules: { [complexity]: "off" } },
        ...languages.map((language) => ({
            // Both globs of a pair have to match.
            files: tests.map((glob) => [glob, languageGlobs[language]]),
            rules: select(language, "TEST"),
        })),
        ...off,
    ];
}
