import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

test("a packed CLI selects a matching binary and falls back only during loading", (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-native-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pkg = path.join(root, "node_modules", "@nuot", "cli");
    execFileSync("git", ["init", "-q", root]);
    mkdirSync(pkg, { recursive: true });
    cpSync("package.json", path.join(pkg, "package.json"));
    cpSync("dist", path.join(pkg, "dist"), {
        recursive: true,
        filter: (name) => path.basename(name) !== "native",
    });
    writeFileSync(path.join(root, "input.ts"), "const filter = /<script>/;");
    const run = (mode = "auto") =>
        spawnSync(process.execPath, [path.join(pkg, "dist", "cli.js"), "all", "--patterns"], {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, NUOT_ENGINE: mode },
        });
    const wasm = run("wasm");
    assert.equal(wasm.status, 1, wasm.stderr);
    assert.match(wasm.stdout, /input.ts:1:16 nuot\/no-incomplete-html-tag-filter/);
    assert.equal(run().stdout, wasm.stdout);
    assert.equal(run("native").status, 2);
    assert.match(run("invalid").stderr, /NUOT_ENGINE/);
    if (!Object.hasOwn(targets, hostKey())) return;
    const manifest = JSON.parse(readFileSync("dist/native/package.json", "utf8"));
    const dir = path.join(root, "node_modules", manifest.name);
    cpSync("dist/native", dir, { recursive: true });
    assert.equal(run("native").stdout, wasm.stdout);
    assert.equal(run().stdout, wasm.stdout);
    const fallback = path.join(pkg, "dist", "scan", "patterns.wasm");
    renameSync(fallback, `${fallback}.bak`);
    assert.equal(run().stdout, wasm.stdout);
    assert.equal(run("wasm").status, 2);
    renameSync(`${fallback}.bak`, fallback);
    const change = (version: string) =>
        writeFileSync(path.join(dir, "package.json"), JSON.stringify({ ...manifest, version }));
    change("0.0.0");
    assert.equal(run().stdout, wasm.stdout);
    assert.equal(run("native").status, 2);
    change(manifest.version);
    writeFileSync(path.join(dir, "index.node"), "invalid binary");
    assert.equal(run().stdout, wasm.stdout);
    assert.equal(run("native").status, 2);
});
