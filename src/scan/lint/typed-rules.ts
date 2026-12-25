import { type ESLint, Linter } from "eslint";
import sonarjs from "eslint-plugin-sonarjs";

/** A test file, since some rules read the framework it imports before they start. */
const probe = 'import { it } from "vitest";\nit("runs", () => {});\n';

let silent: Set<string> | undefined;

/**
 * The SonarJS rules that report nothing without type information. The plugin
 * marks more rules as typed than need it, and one that does need it gives no
 * error: it returns no listeners. So start each marked rule once and look.
 */
function silentWithoutTypes() {
    const found = new Set<string>();
    const rules = Object.fromEntries(
        Object.entries((sonarjs as ESLint.Plugin).rules ?? {})
            .filter(([, rule]) => isMarkedTyped(rule))
            .map(([name, rule]) => [
                name,
                {
                    ...rule,
                    create(context: Parameters<typeof rule.create>[0]) {
                        if (Object.keys(rule.create(context)).length === 0) found.add(name);
                        return {};
                    },
                },
            ]),
    );
    new Linter().verify(
        probe,
        {
            plugins: { probe: { rules } },
            rules: Object.fromEntries(Object.keys(rules).map((name) => [`probe/${name}`, "error"])),
        },
        { filename: "probe.test.js" },
    );
    return found;
}

function isMarkedTyped(rule: NonNullable<ESLint.Plugin["rules"]>[string]) {
    const docs = rule.meta?.docs as { requiresTypeChecking?: boolean } | undefined;
    return docs?.requiresTypeChecking === true;
}

/** Whether a rule cannot report without types. Those of other plugins throw instead. */
export function needsTypes(
    prefix: string,
    name: string,
    rule: NonNullable<ESLint.Plugin["rules"]>[string],
) {
    if (!isMarkedTyped(rule)) return false;
    if (prefix !== "sonarjs") return true;
    silent ??= silentWithoutTypes();
    return silent.has(name);
}
