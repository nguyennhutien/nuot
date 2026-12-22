import { execFileSync } from "node:child_process";

// Git hooks can point even `git -C <fixture>` at the caller's worktree.
// Each test file runs in its own process. Clear the variables there so
// in-process scans and every child CLI use the fixture's repository too.
export function clearGitHookEnvironment() {
    const names = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
    for (const name of names.trim().split(/\r?\n/)) delete process.env[name];
}
