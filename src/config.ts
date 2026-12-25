import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Linter } from "eslint";

/** Settings for the files one set of globs matches; later entries win. */
export interface Override {
    files: string[];
    rules?: Linter.RulesRecord;
    /** `false` leaves the files out of the duplication scan; they are still linted. */
    duplication?: boolean;
}

export interface ScanConfig {
    base: string;
    include: string;
    exclude: string[];
    complexityLimit: number;
    complexityMode: "ratchet" | "diagnostic";
    duplicationMode: "new" | "touched";
    rules: Linter.RulesRecord;
    plugins: Record<string, string>;
    overrides: Override[];
    minLines: number;
    minTokens: number;
    typed?: {
        project: string[];
        canaryFile: string;
        rules?: Linter.RulesRecord;
    };
    /** Path from the Git root to a Sonar profile file. */
    profile?: string;
    /** Globs of the files the profile's TEST rules apply to. */
    tests?: string[];
}

/** Prefixes nuot registers itself; a config cannot replace them. */
const builtInPlugins = new Set(["sonarjs", "unicorn", "nuot"]);

/**
 * Keys with no default value; every other key a config can set is one of the defaults.
 * `$schema` is for editors, which check and complete the file with it.
 */
const optionalKeys = new Set(["typed", "profile", "tests", "$schema"]);

function checkProfile({ profile, tests }: ScanConfig) {
    if (profile !== undefined && (typeof profile !== "string" || profile === "")) {
        throw new Error("profile must be the path of a profile file");
    }
    if (tests === undefined) return;
    if (!Array.isArray(tests) || tests.some((glob) => typeof glob !== "string")) {
        throw new Error("tests must be an array of globs");
    }
    if (tests.some((glob) => glob === "" || glob.startsWith("!"))) {
        throw new Error('tests cannot hold an empty glob or one that starts with "!"');
    }
    if (!profile) throw new Error("tests has no effect without profile");
}

export function readConfig(root: string, configFile?: string): ScanConfig {
    const file = configFile ? path.resolve(configFile) : path.join(root, "nuot.json");
    const settings =
        configFile || existsSync(file)
            ? (JSON.parse(readFileSync(file, "utf8")) as Partial<ScanConfig>)
            : {};
    const defaults: ScanConfig = {
        base: "origin/main",
        include: "**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}",
        exclude: [],
        complexityLimit: 15,
        complexityMode: "ratchet",
        duplicationMode: "new",
        rules: {},
        plugins: {},
        overrides: [],
        minLines: 10,
        minTokens: 50,
    };
    if (typeof settings !== "object" || settings === null) {
        throw new Error(`${file}: must hold a JSON object`);
    }
    const unknown = Object.keys(settings).find(
        (key) => !Object.hasOwn(defaults, key) && !optionalKeys.has(key),
    );
    if (unknown !== undefined) throw new Error(`${file}: unknown key "${unknown}"`);
    const config: ScanConfig = { ...defaults, ...settings };
    for (const [key, modes] of [
        ["complexityMode", ["ratchet", "diagnostic"]],
        ["duplicationMode", ["new", "touched"]],
    ] as const) {
        if (!modes.some((mode) => mode === config[key]))
            throw new Error(`${key} must be one of ${modes.join(", ")}`);
    }
    for (const [prefix, name] of Object.entries(config.plugins)) {
        if (typeof name !== "string") throw new Error(`plugins: "${prefix}" must name a package`);
        if (builtInPlugins.has(prefix)) throw new Error(`plugins: "${prefix}" is built in`);
    }
    config.overrides.forEach((override, index) => {
        const { files, rules = {}, duplication = true } = override ?? {};
        if (
            !Array.isArray(files) ||
            files.length === 0 ||
            files.some((g) => typeof g !== "string")
        ) {
            throw new Error(`overrides[${index}].files must be a non-empty array of globs`);
        }
        if (typeof rules !== "object" || rules === null || Array.isArray(rules)) {
            throw new Error(`overrides[${index}].rules must be an object`);
        }
        if (typeof duplication !== "boolean") {
            throw new Error(`overrides[${index}].duplication must be true or false`);
        }
    });
    checkProfile(config);
    config.exclude = ["**/node_modules/**", "**/.git/**", "**/dist/**", ...config.exclude];
    for (const key of ["complexityLimit", "minLines", "minTokens"] as const) {
        if (!Number.isSafeInteger(config[key]) || config[key] < 1) {
            throw new Error(`${key} must be a positive integer`);
        }
    }
    return config;
}
