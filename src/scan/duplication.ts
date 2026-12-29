import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ScanConfig } from "../config.ts";
import { changedRanges, type LineRange } from "./repository.ts";

const require = createRequire(import.meta.url);
const manifestPath = require.resolve("jscpd/package.json");
const { bin } = require(manifestPath) as { bin: { jscpd: string } };
const executable = path.resolve(path.dirname(manifestPath), bin.jscpd);

interface CloneBlock {
    name: string;
    start: number;
    end: number;
}

interface Clone {
    firstFile: CloneBlock;
    secondFile: CloneBlock;
    isNew?: boolean;
}

function blockPath(root: string, block: CloneBlock) {
    return path.relative(root, path.resolve(root, block.name)).split(path.sep).join("/");
}

function touchesChange(clone: Clone, ranges: Map<string, LineRange[]>, root: string) {
    return [clone.firstFile, clone.secondFile].some((block) => {
        const file = blockPath(root, block);
        return ranges.get(file)?.some(([start, end]) => start <= block.end && end >= block.start);
    });
}

export function duplication(
    root: string,
    config: ScanConfig,
    base: string | null,
    files: string[],
): Clone[] {
    const compare = base && config.duplicationMode === "new";
    const scratch = mkdtempSync(path.join(tmpdir(), "nuot-"));
    try {
        const settings = path.join(scratch, "config.json");
        // On the command line jscpd splits this list at commas, inside `{a,b}` too.
        const ignore = [
            ...config.exclude,
            ...config.overrides
                .filter((override) => override.duplication === false)
                .flatMap((override) => override.files),
        ];
        writeFileSync(settings, JSON.stringify({ ignore }));
        const args = [
            executable,
            "--config",
            settings,
            "--reporters",
            "json",
            "--output",
            scratch,
            "--min-lines",
            String(config.minLines),
            "--min-tokens",
            String(config.minTokens),
            "--pattern",
            config.include,
            ...(compare ? ["--baseline-from-ref", base] : []),
            ".",
        ];
        execFileSync(process.execPath, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
        const report = path.join(scratch, "jscpd-report.json");
        if (!existsSync(report)) throw new Error("jscpd produced no JSON report");
        const { duplicates } = JSON.parse(readFileSync(report, "utf8")) as { duplicates?: Clone[] };
        if (
            !Array.isArray(duplicates) ||
            (compare && duplicates.some((clone) => typeof clone.isNew !== "boolean"))
        ) {
            throw new Error("Unexpected jscpd JSON report format");
        }
        if (!base) return duplicates;
        if (compare) return duplicates.filter((clone) => clone.isNew);
        if (duplicates.length === 0) return [];
        const cloned = new Set<string>();
        for (const clone of duplicates) {
            cloned.add(blockPath(root, clone.firstFile));
            cloned.add(blockPath(root, clone.secondFile));
        }
        const ranges = new Map<string, LineRange[]>();
        for (const file of files) {
            if (!cloned.has(file)) continue;
            const lines = readFileSync(path.join(root, file), "utf8").split("\n").length;
            ranges.set(file, changedRanges(root, base, file, lines));
        }
        return duplicates.filter((clone) => touchesChange(clone, ranges, root));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}
