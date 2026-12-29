import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

function isTypeScript(file: string) {
    return /\.([cm]?ts|tsx)$/.test(file);
}

// Declaration emit erases private member types that indexed access can still
// read in the source project. Keep the importer scan for these files.
function hasPrivateMember(node: ts.Node): boolean {
    return node.kind === ts.SyntaxKind.PrivateKeyword || !!ts.forEachChild(node, hasPrivateMember);
}

function declarations(fileName: string, text: string) {
    if (text.includes("private")) {
        const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest);
        if (hasPrivateMember(source)) return;
    }
    const result = ts.transpileDeclaration(text, { fileName, reportDiagnostics: true });
    return result.diagnostics?.length ? undefined : result.outputText;
}

function exportsChanged(file: string, before: string | null) {
    // JavaScript exports can acquire their types from inference or JSDoc.
    if (before === null || !isTypeScript(file) || /\.d\.[cm]?ts$/.test(file)) return true;
    const declarationsBefore = declarations(file, before);
    return (
        declarationsBefore === undefined ||
        declarationsBefore !== declarations(file, readFileSync(file, "utf8"))
    );
}

type Sources = Map<string, string | null>;

/** Keep the installed dependencies and project settings, but read edited sources from Git. */
function project(config: ts.ParsedCommandLine, sources: Sources) {
    // TypeScript checks the parent directory before probing module files.
    // A rename may have removed the last file in that directory.
    const directories = new Set<string>();
    for (const [file, source] of sources) {
        if (source === null) continue;
        let directory = path.dirname(file);
        while (!directories.has(directory)) {
            directories.add(directory);
            directory = path.dirname(directory);
        }
    }
    const system = {
        ...ts.sys,
        directoryExists(directory: string) {
            return directories.has(path.resolve(directory)) || ts.sys.directoryExists(directory);
        },
        readFile(file: string) {
            const source = sources.get(path.resolve(file));
            return source === undefined ? ts.sys.readFile(file) : (source ?? undefined);
        },
        fileExists(file: string) {
            const source = sources.get(path.resolve(file));
            return source === undefined ? ts.sys.fileExists(file) : source !== null;
        },
    };
    const host = ts.createIncrementalCompilerHost(config.options, system);
    return ts.createSemanticDiagnosticsBuilderProgram(
        config.fileNames.filter(system.fileExists),
        config.options,
        host,
    );
}

function affectedFiles(builder: ts.BuilderProgram, changes: Set<string>, affected: Set<string>) {
    for (const source of builder.getSourceFiles()) {
        if (
            !isTypeScript(source.fileName) ||
            builder.getProgram().isSourceFileFromExternalLibrary(source)
        )
            continue;
        if (builder.getAllDependencies(source).some((file) => changes.has(path.resolve(file)))) {
            affected.add(path.resolve(source.fileName));
        }
    }
}

function changedSources(
    root: string,
    files: string[],
    basePath: (file: string) => string | null,
    baseline: (file: string) => string | null,
) {
    const sources: Sources = new Map();
    const changes = new Set<string>();
    const renamed: Sources = new Map();
    for (const file of files) {
        if (!isTypeScript(file) && !/\.([cm]?js|jsx)$/.test(file)) continue;
        const name = path.resolve(root, file);
        const previous = basePath(file);
        let before: string | null;
        try {
            before = baseline(file);
            sources.set(name, before);
            if (previous && previous !== file) {
                const old = path.resolve(root, previous);
                const prior = baseline(previous);
                sources.set(old, prior);
                changes.add(old);
                renamed.set(name, prior);
            }
        } catch (error) {
            return { failure: { file, error } };
        }
        if (previous !== file || exportsChanged(name, before)) changes.add(name);
    }
    return { sources, changes, renamed };
}

function readProject(file: string) {
    // Match the compiler overrides used by the typescript-eslint watch program.
    // JavaScript modules can supply types or re-export a TypeScript binding.
    return ts.getParsedCommandLineOfConfigFile(
        file,
        {
            allowJs: true,
            allowNonTsExtensions: true,
            checkJs: true,
            noEmit: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
        },
        {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic(error) {
                throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
            },
        },
    );
}

// Like the parser, resolve literal configs first, then expand each pattern in order.
// The first project covering a file supplies its type information.
function projectFiles(root: string, projects: string[]) {
    const files = new Set<string>();
    const patterns: string[] = [];
    for (const entry of projects) {
        const file = path.resolve(root, entry);
        if (existsSync(file)) files.add(file);
        else patterns.push(entry);
    }
    for (const pattern of patterns) {
        for (const match of globSync(pattern, { cwd: root, exclude: ["**/node_modules/**"] })) {
            files.add(path.resolve(root, match));
        }
    }
    return files;
}

export function typedChanges(
    root: string,
    projects: string[],
    files: string[],
    basePath: (file: string) => string | null,
    baseline: (file: string) => string | null,
) {
    const input = changedSources(root, files, basePath, baseline);
    if (input.failure) return { failure: input.failure };
    const { sources, changes, renamed } = input;
    if (!changes.size) return;

    const affected = new Set<string>();
    const programs: ts.Program[] = [];
    const destinations: ts.Program[] = [];
    const added = [...sources.values()].includes(null);
    for (const projectFile of projectFiles(root, projects)) {
        const config = readProject(projectFile);
        if (!config) continue;
        const base = project(config, sources);
        affectedFiles(base, changes, affected);
        programs.push(base.getProgram());
        // A newly added module may satisfy a previously unresolved import.
        if (added) {
            affectedFiles(project(config, new Map()), changes, affected);
        }
        // The parser uses the first program containing a file. Fall back to
        // the destination only for linting the old text under its new path.
        if (renamed.size) {
            destinations.push(project(config, new Map([...sources, ...renamed])).getProgram());
        }
    }
    return { affected, programs: [...programs, ...destinations] };
}
