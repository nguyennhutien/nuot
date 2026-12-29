import { readFileSync } from "node:fs";
import path from "node:path";
import { readConfig, type ScanConfig } from "../config.ts";
import { type Finding, newFindings, referenceLines } from "./lint/findings.ts";
import { loadPlugins } from "./lint/plugins.ts";
import { patterns } from "./patterns.ts";
import { type Profile, readProfile } from "./profile.ts";
import { baselineReader, filesAtHead, mergeBase, repositoryRoot } from "./repository.ts";
import { readSonarProject } from "./sonar-project.ts";

interface ScanOptions {
    cwd: string;
    mode: "all" | "changed";
    configFile?: string;
    baseRef?: string;
    patternsOnly?: boolean;
    review?: boolean;
}

async function configuredLinter(
    scope: ScanScope,
    cwd: string,
    baseline: ReturnType<typeof baselineReader> | null,
) {
    const { root, config, profile } = scope;
    const { createLinter, lint, verifyTyped } = await import("./lint/linter.ts");
    const { sonarKeys } = await import("./lint/sonar-keys.ts");
    const { profileBlocks, resolveProfile } = await import("./lint/profile-rules.ts");
    const plugins = await loadPlugins(cwd, config.plugins);
    const own = profile?.rules.flatMap(({ key, rule }) => (rule ? [{ key, rule }] : []));
    const keys = sonarKeys(own);
    const resolved = profile && resolveProfile(profile.rules, keys, plugins, config.typed);
    const blocks =
        profile && resolved
            ? profileBlocks(resolved.active, profile.tests, profile.ignored)
            : undefined;
    const linter = createLinter(root, config, plugins, blocks);
    let failure: { file: string; error: unknown } | undefined;
    let original = linter;
    let files = scope.files;
    if (config.typed) {
        const typed = resolved ? createLinter(root, config, plugins) : linter;
        await verifyTyped(typed, root, config.typed);
        if (baseline) {
            const { typedChanges } = await import("./lint/typed-changes.ts");
            const result = typedChanges(
                root,
                config.typed.project,
                files,
                scope.basePath,
                baseline,
            );
            if (result?.failure) {
                // Report the working copy before failing the comparison.
                failure = result.failure;
                files = [failure.file];
            } else if (result) {
                const changed = new Set(files);
                files = filesAtHead(root, null).files.filter(
                    (file) =>
                        inScope(file, config) &&
                        (changed.has(file) || result.affected.has(path.resolve(root, file))),
                );
                original = createLinter(root, config, plugins, blocks, result.programs);
            }
        }
    }

    return {
        files,
        failure,
        check: (file: string, source: string, base = false) =>
            lint(base ? original : linter, file, source),
        /** The Sonar key with the rule in brackets, or the rule alone when it has no key. */
        label(file: string, rule: string) {
            const key = keys.key(file, rule);
            return key ? `${key} (${rule})` : rule;
        },
        notRun: resolved?.notRun,
    };
}

function patternScan(files: string[], review?: boolean) {
    return {
        files,
        failure: undefined,
        check: (file: string, source: string) => patterns(file, source, review),
        label: (_file: string, rule: string) => rule,
        notRun: undefined,
    };
}

interface ScanScope {
    root: string;
    config: ScanConfig;
    profile: (Profile & ReturnType<typeof readSonarProject>) | null;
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

async function reportFindings(scope: ScanScope, { cwd, patternsOnly, review }: ScanOptions) {
    const { root, config, base, basePath } = scope;
    const baseline = base ? baselineReader(root, base) : null;
    const { files, failure, check, label, notRun } = patternsOnly
        ? patternScan(scope.files, review)
        : await configuredLinter(scope, cwd, baseline);
    const originalFor = (previous: string | null) =>
        previous && inScope(previous, config) ? baseline?.(previous) : null;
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
        const source = readFileSync(path.join(root, file), "utf8");
        const head = await check(file, source);
        let findings = head;
        try {
            if (failure) throw failure.error;
            if (head.length === 0) continue;
            const previous = basePath(file);
            const original = originalFor(previous);
            if (base && previous && original != null) {
                findings = newFindings(
                    head,
                    await check(file, original, true),
                    config.complexityMode,
                    referenceLines(original, source),
                );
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
    for (const [reason, rules] of notRun ?? []) {
        console.log(`not run, ${reason}: ${rules.join(", ")}`);
    }
    return { diagnostics, reviews, linted: files.length };
}

/** With a profile, the duplication scan skips test files, as SonarQube does. */
function readSettings(root: string, configFile?: string, patternsOnly?: boolean) {
    const config = readConfig(root, configFile);
    if (!config.profile || patternsOnly) return { config, profile: null };
    const project = readSonarProject(root);
    const { tests = project.tests } = config;
    const profile = { ...readProfile(path.resolve(root, config.profile)), ...project, tests };
    if (tests.length > 0) {
        config.overrides = [{ files: tests, duplication: false }, ...config.overrides];
    }
    return { config, profile };
}

export async function runScan(options: ScanOptions) {
    const { cwd, mode, configFile, baseRef, patternsOnly, review } = options;
    const root = repositoryRoot(cwd);
    const { config, profile } = readSettings(root, configFile, patternsOnly);
    const base = mode === "changed" ? mergeBase(root, baseRef ?? config.base) : null;
    const { files: candidates, basePath } = filesAtHead(root, base);
    const files = candidates.filter((file) => inScope(file, config));
    const scope = { root, config, profile, base, files, basePath };
    const emptyChange = mode === "changed" && files.length === 0;
    const { diagnostics, reviews, linted } = emptyChange
        ? { diagnostics: 0, reviews: 0, linted: 0 }
        : await reportFindings(scope, options);
    if (emptyChange && !patternsOnly) {
        console.log("No changed files in scope. Skipped ESLint setup and typed checks.");
    }
    // Only touched mode requires a clone to intersect a changed line.
    const clones =
        patternsOnly || (emptyChange && config.duplicationMode === "touched")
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
    const source = profile ? ` Profile: ${profile.name}, ${profile.generated}.` : "";
    console.log(
        `nuot ${mode}${patternsOnly ? " --patterns" : ""}: ${linted} files linted, ${diagnostics} findings${suffix}.${source}`,
    );
    return diagnostics || clones.length ? 1 : 0;
}
