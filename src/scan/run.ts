import { readFileSync } from "node:fs";
import path from "node:path";
import { readConfig, type ScanConfig } from "../config.ts";
import { type Finding, newFindings } from "./lint/findings.ts";
import { loadPlugins } from "./lint/plugins.ts";
import { patterns } from "./patterns.ts";
import { baselineReader, filesAtHead, mergeBase, repositoryRoot } from "./repository.ts";

interface ScanOptions {
    cwd: string;
    mode: "all" | "changed";
    configFile?: string;
    baseRef?: string;
    patternsOnly?: boolean;
    review?: boolean;
}

async function configuredLinter(root: string, config: ScanConfig, cwd: string) {
    const { createLinter, lint, verifyTyped } = await import("./lint/linter.ts");
    const linter = createLinter(root, config, await loadPlugins(cwd, config.plugins));
    if (config.typed) await verifyTyped(linter, config.typed.canaryFile);
    const { sonarKeys } = await import("./lint/sonar-keys.ts");
    const keys = sonarKeys();

    return {
        check: (file: string, source: string) => lint(linter, file, source),
        /** The Sonar key with the rule in brackets, or the rule alone when it has no key. */
        label(file: string, rule: string) {
            const key = keys.key(file, rule);
            return key ? `${key} (${rule})` : rule;
        },
    };
}

function patternScan(review?: boolean) {
    return {
        check: (file: string, source: string) => patterns(file, source, review),
        label: (_file: string, rule: string) => rule,
    };
}

interface ScanScope {
    root: string;
    config: ScanConfig;
    base: string | null;
    files: string[];
    basePath: (file: string) => string | null;
}

function inScope(file: string, config: ScanConfig) {
    return (
        path.matchesGlob(file, config.include) &&
        !config.exclude.some((glob) => path.matchesGlob(file, glob))
    );
}

async function reportFindings(
    { root, config, base, files, basePath }: ScanScope,
    { cwd, patternsOnly, review }: ScanOptions,
) {
    const baseline = base ? baselineReader(root, base) : null;
    const { check, label } = patternsOnly
        ? patternScan(review)
        : await configuredLinter(root, config, cwd);
    let diagnostics = 0;
    let reviews = 0;
    function printFindings(file: string, findings: Finding[]) {
        for (const finding of findings) {
            console.log(
                `${file}:${finding.line}:${finding.column} ${label(file, finding.ruleId as string)} ${finding.message}`,
            );
            if (patternsOnly && finding.severity === 1) reviews++;
            else diagnostics++;
        }
    }

    for (const file of files) {
        const head = await check(file, readFileSync(path.join(root, file), "utf8"));
        if (head.length === 0) continue;
        let findings = head;
        try {
            const previous = basePath(file);
            const original = previous && inScope(previous, config) ? baseline?.(previous) : null;
            if (original != null) {
                findings = newFindings(head, await check(file, original), config.complexityMode);
            }
        } catch (error) {
            console.error(
                `nuot: Incomplete scan. Showing all findings for ${file} without a base comparison.`,
            );
            printFindings(file, head);
            throw error;
        }
        printFindings(file, findings);
    }
    return { diagnostics, reviews };
}

export async function runScan(options: ScanOptions) {
    const { cwd, mode, configFile, baseRef, patternsOnly, review } = options;
    const root = repositoryRoot(cwd);
    const config = readConfig(root, configFile);
    const base = mode === "changed" ? mergeBase(root, baseRef ?? config.base) : null;
    const { files: candidates, basePath } = filesAtHead(root, base);
    const files = candidates.filter((file) => inScope(file, config));
    const scope = { root, config, base, files, basePath };
    const { diagnostics, reviews } = await reportFindings(scope, options);
    const clones = patternsOnly
        ? []
        : (await import("./duplication.ts")).duplication(root, config, base, files);
    for (const clone of clones) {
        console.log(
            `${clone.firstFile.name}:${clone.firstFile.start} duplicates ${clone.secondFile.name}:${clone.secondFile.start}`,
        );
    }
    const suffix = patternsOnly
        ? review
            ? `, ${reviews} for review`
            : ""
        : `, ${clones.length} clones`;
    console.log(
        `nuot ${mode}${patternsOnly ? " --patterns" : ""}: ${files.length} files linted, ${diagnostics} findings${suffix}.`,
    );
    return diagnostics || clones.length ? 1 : 0;
}
