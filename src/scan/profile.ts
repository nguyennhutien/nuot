import { readFileSync } from "node:fs";

/** The one file format this version reads. A change to the shape raises it. */
const supportedFormat = 1;

export interface ProfileRule {
    /** The key SonarQube prints, such as `typescript:S1764`. */
    key: string;
    /** Which files Sonar runs the rule on. */
    scope: "MAIN" | "TEST" | "ALL";
    /** The ESLint rule, for a key Nuot cannot match or matches to another rule. */
    rule?: string;
}

export interface Profile {
    name: string;
    /** The day the list was read from the server, as `YYYY-MM-DD`. */
    generated: string;
    /** The plugin versions the list was made with. */
    plugins: Record<string, string>;
    rules: ProfileRule[];
}

const isObject = (value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isDate = (value: unknown) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(value)) && !Number.isNaN(Date.parse(String(value)));
const isText = (value: unknown) => typeof value === "string" && value !== "";

function readJson(file: string) {
    try {
        return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null;
    } catch (cause) {
        throw new Error(`Cannot read the profile ${file}: ${(cause as Error).message}`, { cause });
    }
}

export function readProfile(file: string): Profile {
    const { format, name, generated, plugins, rules, ...others } = readJson(file) ?? {};
    const check = (valid: boolean, message: string) => {
        if (!valid) throw new Error(`${file}: ${message}`);
    };
    check(
        format === supportedFormat,
        `format ${JSON.stringify(format)} is not supported. This version of Nuot reads format ${supportedFormat}.`,
    );
    // An unknown field would be a setting without effect.
    const known = (fields: object, at = "") => {
        const [extra] = Object.keys(fields);
        check(extra === undefined, `unknown field "${at}${extra}"`);
    };
    known(others);
    check(isText(name), "name must be the name of the profile");
    check(isDate(generated), "generated must be a date, YYYY-MM-DD");
    check(
        isObject(plugins) && Object.values(plugins as object).every(isText),
        "plugins must map package names to versions",
    );
    check(Array.isArray(rules) && rules.length > 0, "rules must list at least one rule");
    (rules as (Partial<ProfileRule> | null)[]).forEach((entry, index) => {
        const { key, scope, rule, ...rest } = entry ?? {};
        const at = `rules[${index}]`;
        known(rest, `${at}.`);
        check(
            /^(?:typescript|javascript):\w+$/.test(String(key)),
            `${at}.key must be a typescript: or javascript: rule key`,
        );
        check(
            ["MAIN", "TEST", "ALL"].includes(String(scope)),
            `${at}.scope must be MAIN, TEST or ALL`,
        );
        check(rule === undefined || isText(rule), `${at}.rule must name an ESLint rule`);
    });
    return { name, generated, plugins, rules } as Profile;
}
