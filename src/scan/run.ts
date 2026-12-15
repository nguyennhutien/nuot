import { readFileSync } from "node:fs";
import path from "node:path";
import { readConfig } from "../config.ts";
import { duplication } from "./duplication.ts";
import { createLinter, lint, newFindings, verifyTyped } from "./lint/linter.ts";
import { loadPlugins } from "./lint/plugins.ts";
import { baselineReader, filesAtHead, mergeBase, repositoryRoot } from "./repository.ts";

interface ScanOptions {
    cwd: string;
    mode: "all" | "changed";
    configFile?: string;
    baseRef?: string;
}

export async function runScan({ cwd, mode, configFile, baseRef }: ScanOptions) {
    const root = repositoryRoot(cwd);
    const config = readConfig(root, configFile);
    const base = mode === "changed" ? mergeBase(root, baseRef ?? config.base) : null;
    const files = filesAtHead(root, base).filter(
        (file) =>
            path.matchesGlob(file, config.include) &&
            !config.exclude.some((glob) => path.matchesGlob(file, glob)),
    );
    const baseline = base ? baselineReader(root, base) : null;
    const linter = createLinter(root, config, await loadPlugins(cwd, config.plugins));
    if (config.typed) await verifyTyped(linter, config.typed.canaryFile);

    let diagnostics = 0;
    for (const file of files) {
        const head = await lint(linter, file, readFileSync(path.join(root, file), "utf8"));
        if (head.length === 0) continue;
        const original = baseline?.(file);
        const findings =
            original == null
                ? head
                : newFindings(head, await lint(linter, file, original), config.complexityMode);
        for (const finding of findings) {
            console.log(
                `${file}:${finding.line}:${finding.column} ${finding.ruleId} ${finding.message}`,
            );
            diagnostics++;
        }
    }
    const clones = duplication(root, config, base, files);
    for (const clone of clones) {
        console.log(
            `${clone.firstFile.name}:${clone.firstFile.start} duplicates ${clone.secondFile.name}:${clone.secondFile.start}`,
        );
    }
    console.log(
        `nuot ${mode}: ${files.length} files linted, ${diagnostics} findings, ${clones.length} clones.`,
    );
    return diagnostics || clones.length ? 1 : 0;
}
