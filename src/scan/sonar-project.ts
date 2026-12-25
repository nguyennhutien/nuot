import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** A rule key pattern and the glob of the files SonarQube ignores it on. */
export interface IgnoredIssue {
    key: string;
    files: string;
}

/** Java properties: `#` and `!` comments, `=` or `:`, and `\` at a line end to go on. */
function parseProperties(text: string) {
    const properties = new Map<string, string>();
    let pending = "";
    for (const line of text.split(/\r?\n/)) {
        const part = line.trim();
        if (pending === "" && /^[#!]/.test(part)) continue;
        if (part.endsWith("\\")) {
            pending += part.slice(0, -1);
            continue;
        }
        const entry = pending + part;
        pending = "";
        const separator = entry.search(/[=:]/);
        if (separator < 0) continue;
        properties.set(entry.slice(0, separator).trim(), entry.slice(separator + 1).trim());
    }
    return properties;
}

/** The test globs and ignored issues in `sonar-project.properties`, when there is one. */
export function readSonarProject(root: string) {
    const file = path.join(root, "sonar-project.properties");
    const properties = parseProperties(existsSync(file) ? readFileSync(file, "utf8") : "");
    const list = (key: string) =>
        (properties.get(key) ?? "")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
    const criteria = "sonar.issue.ignore.multicriteria";
    const ignored = list(criteria).map((id): IgnoredIssue => {
        const key = properties.get(`${criteria}.${id}.ruleKey`);
        const files = properties.get(`${criteria}.${id}.resourceKey`);
        if (!key || !files) {
            throw new Error(`${file}: multicriteria "${id}" needs a ruleKey and a resourceKey`);
        }
        return { key, files };
    });
    return { tests: list("sonar.test.inclusions"), ignored };
}
