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

async function configuredLinter({ root, config, profile }: ScanScope, cwd: string) {
    const { createLinter, lint, verifyTyped } = await import("./lint/linter.ts");
    const { sonarKeys } = await import("./lint/sonar-keys.ts");
    const { profileBlocks, resolveProfile } = await import("./lint/profile-rules.ts");
    const plugins = await loadPlugins(cwd, config.plugins);
    const own = profile?.rules.flatMap(({ key, rule }) => (rule ? [{ key, rule }] : []));
    const keys = sonarKeys(own);
    const resolved = profile && resolveProfile(profile.rules, keys, plugins, config.typed);
    const linter = createLinter(
        root,
        config,
        plugins,
        profile && resolved
            ? profileBlocks(resolved.active, profile.tests, profile.ignored)
            : undefined,
    );
    if (config.typed) {
        const typed = resolved ? createLinter(root, config, plugins) : linter;
        await verifyTyped(typed, config.typed.canaryFile);
    }

    return {
        check: (file: string, source: string) => lint(linter, file, source),
        /** The Sonar key with the rule in brackets, or the rule alone when it has no key. */
        label(file: string, rule: string) {
            const key = keys.key(file, rule);
            return key ? `${key} (${rule})` : rule;
        },
        notRun: resolved?.notRun,
    };
}

function patternScan(review?: boolean) {
    return {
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
    const { root, config, base, files, basePath } = scope;
    const baseline = base ? baselineReader(root, base) : null;
    const { check, label, notRun } = patternsOnly
        ? patternScan(review)
        : await configuredLinter(scope, cwd);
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
        if (head.length === 0) continue;
        let findings = head;
        try {
            const previous = basePath(file);
            const original = previous && inScope(previous, config) ? baseline?.(previous) : null;
            if (base && previous && original != null) {
                findings = newFindings(
                    head,
                    await check(file, original),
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
    return { diagnostics, reviews };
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
    const { diagnostics, reviews } = emptyChange
        ? { diagnostics: 0, reviews: 0 }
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
        `nuot ${mode}${patternsOnly ? " --patterns" : ""}: ${files.length} files linted, ${diagnostics} findings${suffix}.${source}`,
    );
    return diagnostics || clones.length ? 1 : 0;
}
