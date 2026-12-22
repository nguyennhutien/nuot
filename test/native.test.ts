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
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { clearGitHookEnvironment } from "../scripts/git-fixtures.ts";
import { licenses } from "../scripts/licenses.ts";
import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

clearGitHookEnvironment();

test("the native binding rejects a non-string source and remains usable", (t) => {
    if (!Object.hasOwn(targets, hostKey())) return t.skip("No native binding for this platform");
    const { analyze } = createRequire(import.meta.url)("../dist/native/index.node");
    assert.throws(() => analyze("input.ts", null), { code: "StringExpected" });
    assert.deepEqual(JSON.parse(analyze("input.ts", "const x = 1;")), { Ok: [] });
});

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

test("binding notices include lowercase licenses and reject missing licenses", (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-notices-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const crate = {
        name: "windows-link",
        version: "0.2.1",
        manifest_path: path.join(root, "Cargo.toml"),
        source: "registry",
        repository: null,
    };
    assert.throws(() => licenses([crate], root), /Missing license for windows-link/);
    writeFileSync(path.join(root, "license-mit"), "MIT text");
    writeFileSync(path.join(root, "license-apache-2.0"), "Apache text");
    licenses([crate], root);
    const text = readFileSync(path.join(root, "THIRD-PARTY.txt"), "utf8");
    for (const license of ["MIT text", "Apache text"]) {
        assert.ok(text.includes(`windows-link 0.2.1\n\n${license}\n`));
    }
});

test("the CLI and binding ship the license from the oxc_index crate", () => {
    const { packages } = JSON.parse(
        execFileSync(
            "cargo",
            [
                "metadata",
                "--locked",
                "--offline",
                "--format-version",
                "1",
                "--filter-platform",
                "wasm32-unknown-unknown",
            ],
            { cwd: "engine", encoding: "utf8" },
        ),
    );
    const crate = packages.find((pkg: { name: string }) => pkg.name === "oxc_index");
    const text = readFileSync(
        path.join(path.dirname(crate.manifest_path), "LICENSE-MIT"),
        "utf8",
    ).trim();
    for (const dir of Object.hasOwn(targets, hostKey()) ? ["dist", "dist/native"] : ["dist"]) {
        const notices = readFileSync(path.join(dir, "THIRD-PARTY.txt"), "utf8");
        const groups = notices
            .split("\n")
            .filter((line) => line.split(", ").includes(`oxc_index ${crate.version}`));
        assert.ok(
            groups.some((group) => notices.includes(`${group}\n\n${text}\n`)),
            dir,
        );
    }
});

async function wasmPatterns(t: TestContext) {
    const url = new URL("../dist/scan/patterns.js", import.meta.url);
    url.searchParams.set("test", t.name);
    const previous = process.env.NUOT_ENGINE;
    process.env.NUOT_ENGINE = "wasm";
    t.after(() => {
        if (previous === undefined) delete process.env.NUOT_ENGINE;
        else process.env.NUOT_ENGINE = previous;
    });
    return (await import(url.href)).patterns;
}

test("an invalid engine position names the file and line", async (t) => {
    const patterns = await wasmPatterns(t);
    const response = new TextEncoder().encode(
        JSON.stringify({ Ok: [{ rule: "test", line: 2, column: 1 }] }),
    );
    const memory = new WebAssembly.Memory({ initial: 1 });
    t.mock.getter(WebAssembly.Instance.prototype, "exports", () => ({
        memory,
        reserve: () => 0,
        analyze() {
            new Uint8Array(memory.buffer).set(response);
            return 0;
        },
        result_len: () => response.length,
    }));
    assert.throws(() => patterns("bad.ts", ""), /Cannot lint bad.ts: Invalid diagnostic line 2/);
});

test("a Wasm reserve trap names the file and discards the instance", async (t) => {
    const patterns = await wasmPatterns(t);
    const guest = t.mock.getter(WebAssembly.Instance.prototype, "exports", () => ({
        reserve() {
            throw new WebAssembly.RuntimeError("reserve trapped");
        },
    }));
    assert.throws(() => patterns("bad.ts", ""), /Cannot lint bad.ts: .*reserve trapped/);
    guest.mock.restore();
    assert.deepEqual(patterns("ok.ts", "const value = 1;"), []);
});
