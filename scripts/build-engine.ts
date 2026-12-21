import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

import { type Crate, licenses } from "./licenses.ts";

const wasm = "wasm32-unknown-unknown";
const host = hostKey();
const run = (args: string[]) =>
    execFileSync("cargo", [...args, "--locked"], { cwd: "engine", encoding: "utf8" });

function build(target: string, out: string, profile: string, features: string[]) {
    const triple =
        target === wasm || target !== targets[host as keyof typeof targets]
            ? ["--target", target]
            : [];
    run(["build", ...triple, "--profile", profile, ...features]);
    const metadata: { packages: Crate[]; target_directory: string } = JSON.parse(
        run(["metadata", "--format-version", "1", "--filter-platform", target, ...features]),
    );
    mkdirSync(out, { recursive: true });
    licenses(metadata.packages, out);
    return path.join(metadata.target_directory, ...(triple.length ? [target] : []), profile);
}

function buildNative(key: string) {
    if (!Object.hasOwn(targets, key)) throw new Error(`Unsupported target ${key}`);
    const triple = targets[key as keyof typeof targets];
    const [os, cpu, abi] = key.split("-");
    const out = key === host ? "dist/native" : `dist/native-${key}`;
    const lib =
        os === "win32"
            ? "nuot_patterns.dll"
            : os === "darwin"
              ? "libnuot_patterns.dylib"
              : "libnuot_patterns.so";
    if (abi === "musl") {
        process.env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS =
            "-Ctarget-feature=-crt-static";
        if (key !== host && !process.env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER) {
            throw new Error("Set CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER to a musl linker");
        }
    }
    const dir = build(triple, out, "native", ["--features", "native"]);
    copyFileSync(path.join(dir, lib), path.join(out, "index.node"));
    const { version, license, repository } = JSON.parse(readFileSync("package.json", "utf8"));
    const binding = {
        name: `@nuot/binding-${key}`,
        version,
        license,
        repository,
        main: "index.node",
        os: [os],
        cpu: [cpu],
        ...(os === "linux" ? { libc: [abi === "gnu" ? "glibc" : "musl"] } : {}),
    };
    writeFileSync(path.join(out, "package.json"), `${JSON.stringify(binding, null, 2)}\n`);
    copyFileSync("LICENSE", path.join(out, "LICENSE"));
}

const target = process.argv[2];
if (target) {
    buildNative(target);
} else {
    const dir = build(wasm, "dist", "release", []);
    mkdirSync("dist/scan", { recursive: true });
    copyFileSync(path.join(dir, "nuot_patterns.wasm"), "dist/scan/patterns.wasm");
    if (Object.hasOwn(targets, host)) buildNative(host);
}
