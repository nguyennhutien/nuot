import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import sonarjs from "eslint-plugin-sonarjs";

export type Language = "typescript" | "javascript";

/** A Sonar key such as `typescript:S1764` and the ESLint rule that reports it. */
export interface KeyPair {
    key: string;
    rule: string;
}

/**
 * Rules SonarJS builds on another plugin's rule and leaves out of its own, so
 * neither its metadata nor its external table names a rule ESLint can run. The
 * pairs come from its README's list of the rules it builds on, so SonarQube can
 * report a little more or less than the ESLint rule.
 */
const relatedRules = {
    S2933: "@typescript-eslint/prefer-readonly",
    S6523: "no-unsafe-optional-chaining",
    S6551: "@typescript-eslint/no-base-to-string",
    S6557: "@typescript-eslint/prefer-string-starts-ends-with",
    S6582: "@typescript-eslint/prefer-optional-chain",
    S7503: "require-await",
    S7755: "unicorn/prefer-at",
    S7767: "unicorn/prefer-math-trunc",
    S7778: "unicorn/prefer-single-call",
    S7780: "unicorn/prefer-string-raw",
    S7785: "unicorn/prefer-top-level-await",
    S9383: "@typescript-eslint/no-floating-promises",
};

export function languageOf(file: string): Language {
    return /\.[cm]?tsx?$/.test(file) ? "typescript" : "javascript";
}

/** `typescript-eslint/x` and `eslint/x` in the README, as an ESLint config names them. */
function configName(rule: string) {
    return rule
        .replace(/^eslint\//, "")
        .replace(/^typescript-eslint\//, "@typescript-eslint/")
        .replace("/eslint-plugin/", "/");
}

/** The rules SonarJS runs unchanged from other plugins, which only its README lists. */
function externalRules() {
    const require = createRequire(import.meta.url);
    const directory = path.dirname(require.resolve("eslint-plugin-sonarjs/package.json"));
    const file = path.join(directory, "README.md");
    // Some installs strip Markdown files; those rules then have no known key.
    const readme = existsSync(file) ? readFileSync(file, "utf8") : "";
    const [, table = ""] = readme.split(/<!--- (?:start|end) external rules -->/);
    return table.split("\n").flatMap((row) => {
        const [, id = "", link = ""] = row.split("|").map((cell) => cell.trim());
        const rule = /^\[([^\]]+)\]/.exec(link)?.[1];
        return rule && /^S\d+$/.test(id) ? [[id, configName(rule)] as const] : [];
    });
}

function installedRules() {
    const own = Object.entries(sonarjs.rules ?? {}).flatMap(([name, rule]) => {
        const id = /\/(?:RSPEC-|S)(\d+)(?:\/|$)/.exec(rule.meta?.docs?.url ?? "")?.[1];
        return id ? [[`S${id}`, `sonarjs/${name}`] as const] : [];
    });
    return [...own, ...externalRules(), ...Object.entries(relatedRules)];
}

/** Look up rules by Sonar key and back. `pairs` win over what Nuot derives. */
export function sonarKeys(pairs: KeyPair[] = []) {
    const rules = new Map<string, string>();
    for (const [id, rule] of installedRules()) {
        rules.set(`typescript:${id}`, rule);
        rules.set(`javascript:${id}`, rule);
    }
    for (const { key, rule } of pairs) rules.set(key, rule);
    const keys = new Map<string, string>();
    // The pairs come last, so a rule with a derived key too prints the pair's.
    for (const [key, rule] of [...rules, ...pairs.map(({ key, rule }) => [key, rule])]) {
        keys.set(`${key.slice(0, key.indexOf(":"))} ${rule}`, key);
    }
    return {
        rule: (key: string) => rules.get(key),
        key: (file: string, rule: string) => keys.get(`${languageOf(file)} ${rule}`),
    };
}

export type SonarKeys = ReturnType<typeof sonarKeys>;
