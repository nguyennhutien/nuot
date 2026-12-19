import { readFileSync } from "node:fs";

const groups: Record<string, [string, number][]> = JSON.parse(
    readFileSync(new URL("../test/patterns.json", import.meta.url), "utf8"),
);

export const patternIds = Object.keys(groups);
export const patternCases = Object.entries(groups).flatMap(([id, rows]) =>
    rows.map(([source, count], index) => ({
        file: `${id}/case${index}.tsx`,
        source,
        expected: Array<string>(count).fill(id),
    })),
);
