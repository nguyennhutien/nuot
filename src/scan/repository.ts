import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";

function git(cwd: string, args: string[]) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
    });
}

export function repositoryRoot(cwd: string) {
    return git(cwd, ["rev-parse", "--show-toplevel"]).trimEnd();
}

export function mergeBase(root: string, ref: string) {
    try {
        const commit = git(root, [
            "rev-parse",
            "--verify",
            "--end-of-options",
            `${ref}^{commit}`,
        ]).trim();
        return git(root, ["merge-base", commit, "HEAD"]).trim();
    } catch (error) {
        throw new Error(
            `Cannot find a merge base for "${ref}". Fetch or specify the target branch.`,
            { cause: error },
        );
    }
}

export function filesAtHead(root: string, base: string | null) {
    const args = base
        ? ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=ACMT", base, "--"]
        : ["ls-files", "-z", "--cached"];
    const changed = git(root, args).split("\0");
    const untracked = git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0");
    return [...new Set([...changed, ...untracked])]
        .filter(
            (file) => file && lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile(),
        )
        .sort();
}

export function baselineReader(root: string, base: string) {
    const entries = new Set(
        git(root, ["ls-tree", "-r", "-z", base])
            .split("\0")
            .filter((entry) => /^100[67]\d{2} blob /.test(entry))
            .map((entry) => entry.slice(entry.indexOf("\t") + 1)),
    );
    return (file: string) => (entries.has(file) ? git(root, ["show", `${base}:${file}`]) : null);
}

export type LineRange = readonly [start: number, end: number];

export function changedRanges(
    root: string,
    base: string,
    file: string,
    lineCount: number,
): LineRange[] {
    const diff = git(root, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "-U0",
        base,
        "--",
        `:(literal)${file}`,
    ]);
    // Untracked files have no diff against the base and are wholly new.
    if (diff === "") return [[1, lineCount]];
    return [...diff.matchAll(/^@@ .*? \+(\d+)(?:,(\d+))? @@/gm)]
        .map<LineRange>(([, start, length = "1"]) => [
            Number(start),
            Number(start) + Number(length) - 1,
        ])
        .filter(([start, end]) => end >= start);
}
