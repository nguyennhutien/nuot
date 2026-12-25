import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** A rule key pattern and the glob of the files SonarQube ignores it on. */
export interface IgnoredIssue {
    key: string;
    files: string;
}

function endsInOpenBackslash(line: string) {
    let start = line.length;
    while (line[start - 1] === "\\") start--;
    return (line.length - start) % 2 === 1;
}

/** Joins lines that go on after a `\`, and drops blank lines and `#` and `!` comments. */
function logicalLines(text: string) {
    const lines: string[] = [];
    let pending: string | null = null;
    for (const line of text.split(/\r\n|[\r\n]/)) {
        const part = line.trimStart();
        if (pending === null && (part === "" || /^[#!]/.test(part))) continue;
        const whole: string = (pending ?? "") + part;
        const open = endsInOpenBackslash(part);
        pending = open ? whole.slice(0, -1) : null;
        if (!open) lines.push(whole);
    }
    if (pending) lines.push(pending);
    return lines;
}

const unescaped = (text: string) => text.replace(/\\(.)/g, "$1").trim();

/** The Java properties format, except for `\uXXXX` and control characters such as `\t`. */
function parseProperties(text: string) {
    const properties = new Map<string, string>();
    for (const line of logicalLines(text)) {
        const [key] = /^(?:\\.|[^\\=:\s])*/.exec(line) ?? [""];
        const rest = line.slice(key.length).trimStart();
        properties.set(unescaped(key), unescaped(/^[=:]/.test(rest) ? rest.slice(1) : rest));
    }
    return properties;
}

/**
 * A SonarQube path pattern as a glob. Only `*`, `**` and `?` are special there, a
 * leading slash means nothing, `\` is a slash too, and `**` crosses folders next to
 * other text as well.
 */
function globOf(pattern: string) {
    return pattern
        .replace(/[\\[\]{}()!+@]/g, (char) => (char === "\\" ? "/" : `\\${char}`))
        .replace(/^\//, "")
        .replace(/\*\*(?=[^/*])/g, "**/*");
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
        return { key, files: globOf(files) };
    });
    return { tests: list("sonar.test.inclusions").map(globOf), ignored };
}
