import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { clearGitHookEnvironment } from "../scripts/git-fixtures.ts";

clearGitHookEnvironment();

test("Git fixtures leave the calling worktree's refs, index and config intact", (t) => {
    const root = mkdtempSync(join(tmpdir(), "nuot-hook-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const tree = join(root, "linked");
    const git = (...args: string[]) =>
        execFileSync("git", args, {
            cwd: root,
            encoding: "utf8",
            stdio: "pipe",
        }).trim();
    git("init", "-b", "main");
    git("config", "user.name", "Caller");
    git("config", "user.email", "caller@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", devNull);
    git("commit", "--allow-empty", "-m", "base");
    git("worktree", "add", "-b", "topic", tree);
    writeFileSync(join(tree, "staged.txt"), "staged\n");
    git("-C", tree, "add", "staged.txt");
    const dir = git("-C", tree, "rev-parse", "--absolute-git-dir");
    const index = join(dir, "index");
    const snapshot = () => ({
        refs: git("show-ref"),
        head: readFileSync(join(dir, "HEAD"), "utf8"),
        index: readFileSync(index),
        config: readFileSync(join(root, ".git", "config"), "utf8"),
    });
    const before = snapshot();
    const run = spawnSync(
        process.execPath,
        [
            "--test",
            "--test-reporter=tap",
            "--test-name-pattern=^reviews are optional|^changedRanges reads",
            "test/cli.test.ts",
            "test/unit/pure.test.ts",
        ],
        {
            cwd: new URL("../", import.meta.url),
            encoding: "utf8",
            env: {
                ...process.env,
                NODE_TEST_CONTEXT: undefined,
                // The unit test loads `src/` itself and would hide the lines the CLI ran.
                NODE_V8_COVERAGE: undefined,
                GIT_DIR: dir,
                GIT_WORK_TREE: tree,
                GIT_INDEX_FILE: index,
                GIT_COMMON_DIR: join(root, ".git"),
            },
        },
    );
    assert.deepEqual(snapshot(), before);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^ok \d+ - reviews are optional and do not fail the pattern scan$/m);
    assert.match(
        run.stdout,
        /^ok \d+ - changedRanges reads added lines and treats an untracked file as new$/m,
    );
});
