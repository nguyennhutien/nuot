import assert from "node:assert/strict";
import { execFileSync, type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { clearGitHookEnvironment } from "../scripts/git-fixtures.ts";

clearGitHookEnvironment();

export const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

export function fixture(t: TestContext, settings: Record<string, unknown> = {}) {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
    git("init", "-b", "main");
    git("config", "user.name", "Nuot Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", process.platform === "win32" ? "NUL" : "/dev/null");
    const write = (file: string, source: string) => {
        const destination = path.join(root, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, source);
    };
    write("nuot.json", JSON.stringify(settings));
    return {
        root,
        git,
        write,
        commit: (...files: string[]) => {
            git("add", "--", ...files);
            git("commit", "-m", "fixture");
        },
        run: (args: string[], cwd = root, engine = process.env.NUOT_ENGINE) =>
            spawnSync(process.execPath, [cli, ...args], {
                cwd: path.resolve(root, cwd),
                env: { ...process.env, NUOT_ENGINE: engine },
                maxBuffer: 4 * 1024 * 1024,
                encoding: "utf8",
            }),
    };
}

export function expect(result: SpawnSyncReturns<string>, status: number, output: RegExp) {
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, output);
}
