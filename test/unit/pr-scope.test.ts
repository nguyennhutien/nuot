import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const probe = fileURLToPath(new URL("../../scripts/pr-scope.mjs", import.meta.url));
const initialAttrs = "/eslint.config.mjs linguist-detectable=false\n";
const productAttrs = "* -linguist-detectable\n/src/** !linguist-detectable\n";

function fixture(t: TestContext, initial = initialAttrs, metadataPath = ".gitattributes") {
    const root = mkdtempSync(join(tmpdir(), "nuot-scope-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = { ...process.env };
    for (const name of execFileSync("git", ["rev-parse", "--local-env-vars"], {
        encoding: "utf8",
    })
        .trim()
        .split("\n")) {
        delete env[name];
    }
    const git = (...args: string[]) =>
        execFileSync(
            "git",
            [
                "-c",
                "user.name=Nuot Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                ...args,
            ],
            { cwd: root, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
        ).trim();
    const write = (file: string, text: string) => {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        git("add", "--", file);
    };
    const commit = (message: string) => {
        git("commit", "--allow-empty", "-m", message);
        return git("rev-parse", "HEAD");
    };
    git("init", "-b", "main");
    write(metadataPath, initial);
    write("README.md", "Nuot\n");
    write("src/cli.ts", "const value = 1;\n");
    const base = commit("base");
    git("switch", "-c", "topic");

    function mergeAndClassify(merge = true, validateParents = true, shallow = false) {
        const head = commit("topic");
        if (merge) {
            git("switch", "main");
            git("merge", "--no-ff", "-m", "merge", "topic");
        }
        let cwd = root;
        if (shallow) {
            cwd = mkdtempSync(join(tmpdir(), "nuot-shallow-"));
            t.after(() => rmSync(cwd, { recursive: true, force: true }));
            git("clone", "--depth=2", pathToFileURL(root).href, cwd);
        }
        return execFileSync(process.execPath, [probe, validateParents ? base : head, head], {
            cwd,
            encoding: "utf8",
            env,
        }).trim();
    }
    return { write, root, git, mergeAndClassify };
}

test("a Linguist-only change takes the metadata lane", (t) => {
    const { write, mergeAndClassify } = fixture(t);
    write(".gitattributes", productAttrs);
    assert.equal(mergeAndClassify(true, true, true), "metadata");
});

test("Markdown keeps the docs checks, even with a Linguist change", (t) => {
    const { write, mergeAndClassify } = fixture(t);
    write(".gitattributes", productAttrs);
    write("README.md", "Nuot CLI\n");
    assert.equal(mergeAndClassify(), "docs");
});

test("code, workflow, dependency, and unknown changes need full checks", async (t) => {
    for (const path of [
        "src/cli.ts",
        "engine/src/lib.rs",
        "engine/Cargo.lock",
        "pnpm-lock.yaml",
        ".github/workflows/ci.yml",
        "scripts/pr-scope.mjs",
        "test/patterns.json",
        ".vale.ini",
        "new-tool.conf",
    ]) {
        await t.test(path, (subtest) => {
            const { write, mergeAndClassify } = fixture(subtest);
            write("README.md", "Nuot CLI\n");
            write(path, "changed\n");
            assert.equal(mergeAndClassify(), "full");
        });
    }
});

test("adding or removing a build-affecting Git attribute needs full checks", async (t) => {
    for (const [before, after] of [
        [initialAttrs, `${productAttrs}*.ts text eol=crlf\n`],
        [`${initialAttrs}scripts/** export-ignore\n`, productAttrs],
        [initialAttrs, `${productAttrs}*.ts -linguist-detectable filter=example\n`],
        [initialAttrs, `${productAttrs}\ufeff#name filter=example\n`],
    ] as const) {
        await t.test(after.trim(), (subtest) => {
            const { write, mergeAndClassify } = fixture(subtest, before);
            write(".gitattributes", after);
            assert.equal(mergeAndClassify(), "full");
        });
    }
});

test("attribute-like content in another file needs full checks", (t) => {
    const { write, mergeAndClassify } = fixture(t, initialAttrs, "tool.conf");
    write("tool.conf", productAttrs);
    assert.equal(mergeAndClassify(), "full");
});

test("a source file renamed into a prose path needs full checks", (t) => {
    const { git, mergeAndClassify } = fixture(t);
    git("mv", "--", "src/cli.ts", "SECURITY.md");
    assert.equal(mergeAndClassify(), "full");
});

test("a prose symlink needs full checks", { skip: process.platform === "win32" }, (t) => {
    const { root, git, mergeAndClassify } = fixture(t);
    symlinkSync("src/cli.ts", join(root, "SECURITY.md"));
    git("add", "--", "SECURITY.md");
    assert.equal(mergeAndClassify(), "full");
});

test("a checkout with missing or different parents needs full checks", async (t) => {
    for (const merge of [false, true]) {
        await t.test(merge ? "different parent" : "no merge", (subtest) => {
            const { write, mergeAndClassify } = fixture(subtest);
            write(".gitattributes", productAttrs);
            assert.equal(mergeAndClassify(merge, !merge), "full");
        });
    }
});
