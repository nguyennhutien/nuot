import type { Linter } from "eslint";
import type { ScanConfig } from "../../config.ts";

export type Finding = Linter.LintMessage & { text: string };
export const complexity = "sonarjs/cognitive-complexity";

function score(finding: Finding) {
    const value = /Cognitive Complexity from (\d+) to the \d+/.exec(finding.message)?.[1];
    if (value === undefined) throw new Error("Unexpected cognitive-complexity diagnostic format");
    return Number(value);
}

export function newFindings(
    head: Finding[],
    base: Finding[],
    mode: ScanConfig["complexityMode"] = "ratchet",
) {
    const ratchets = (finding: Finding) => mode === "ratchet" && finding.ruleId === complexity;
    const key = (finding: Finding) =>
        JSON.stringify([finding.ruleId, finding.text, ratchets(finding) ? "" : finding.message]);
    const groups = new Map<string, number[]>();
    for (const finding of base) {
        const id = key(finding);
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
