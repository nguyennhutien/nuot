import { createRequire } from "node:module";
import type { Linter } from "eslint";
import type { ScanConfig } from "../../config.ts";

export type Finding = Linter.LintMessage & { text: string; reference?: number };
export const complexity = "sonarjs/cognitive-complexity";

export function sourceLines(source: string) {
    return source.split(/\r\n|[\r\n\u2028\u2029]/);
}

// Exclude lines with no possible match before comparing rewritten sections.
function candidates(lines: string[], other: string[]) {
    const possible = new Set(other);
    const indices: number[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (possible.has(lines[i])) indices.push(i);
    }
    return indices;
}

function matchingLines(before: string[], after: string[]) {
    const a = candidates(before, after);
    const b = candidates(after, before);
    // Lines start at one. Zero means that the target was removed or replaced.
    const kept = new Uint32Array(before.length + 1);
    const { default: diffSequences } = createRequire(import.meta.url)(
        "@jest/diff-sequences",
    ) as typeof import("@jest/diff-sequences");
    diffSequences(
        a.length,
        b.length,
        (i, j) => before[a[i]] === after[b[j]],
        (length, i, j) => {
            for (let n = 0; n < length; n++) kept[a[i + n] + 1] = b[j + n] + 1;
        },
    );
    return kept;
}

function lineLookup(before: string[], after: string[]) {
    let start = 0;
    let left = before.length;
    let right = after.length;
    while (start < left && before[start] === after[start]) start++;
    while (left > start && right > start && before[left - 1] === after[right - 1]) {
        left--;
        right--;
    }

    // References in the common prefix or suffix need no sequence comparison.
    let middle: Uint32Array | undefined;
    return (line: number) => {
        if (line <= start) return line;
        if (line > left) return line + right - left;
        middle ??= matchingLines(before.slice(start, left), after.slice(start, right));
        const target = middle[line - start];
        return target ? start + target : null;
    };
}

/** Compare the text ESLint saw, only when a message references another line. */
export function referenceLines(original: string, source: string) {
    if (original === source) return (line: number) => line;
    let lookup: ReturnType<typeof lineLookup> | undefined;
    return (line: number) => {
        lookup ??= lineLookup(sourceLines(original), sourceLines(source));
        return lookup(line);
    };
}

function score(finding: Finding) {
    const value = /Cognitive Complexity from (\d+) to the \d+/.exec(finding.message)?.[1];
    if (value === undefined) throw new Error("Unexpected cognitive-complexity diagnostic format");
    return Number(value);
}

function baseMessage({ message, reference }: Finding, translate?: (line: number) => number | null) {
    if (reference === undefined || !translate) return message;
    const line = Number.parseInt(message.slice(reference), 10);
    const mapped = translate(line);
    if (mapped === null) return null;
    return message.slice(0, reference) + mapped + message.slice(reference + String(line).length);
}

export function newFindings(
    head: Finding[],
    base: Finding[],
    mode: ScanConfig["complexityMode"] = "ratchet",
    translate?: (line: number) => number | null,
) {
    const ratchets = (finding: Finding) => mode === "ratchet" && finding.ruleId === complexity;
    const key = (finding: Finding, message = finding.message) =>
        JSON.stringify([finding.ruleId, finding.text, ratchets(finding) ? "" : message]);
    const groups = new Map<string, number[]>();
    for (const finding of base) {
        const message = baseMessage(finding, translate);
        if (message === null) continue;
        const id = key(finding, message);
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
