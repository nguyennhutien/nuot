import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { hostKey } from "../src/scan/native.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

const wasm = "wasm32-unknown-unknown";
const host = hostKey();
const run = (args: string[]) =>
    execFileSync("cargo", [...args, "--locked"], { cwd: "engine", encoding: "utf8" });

interface Crate {
    name: string;
    version: string;
    manifest_path: string;
    source: string | null;
}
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

function licenses(crates: Crate[], out: string) {
    // Some crates share a workspace license. Ship each distinct text once.
    const notices = new Map<string, string[]>();
    for (const crate of crates) {
        if (!crate.source) continue;
        const dir = path.dirname(crate.manifest_path);
        const files = crate.name.startsWith("oxc_")
            ? ["engine/OXC-LICENSE"]
            : crate.name.startsWith("napi")
              ? ["engine/NAPI-LICENSE"]
              : readdirSync(dir)
                    .filter((f) => /^(?:LICENSE|NOTICE)/.test(f) && !f.includes("GPL"))
                    .map((name) => path.join(dir, name));
        if (files.length === 0) throw new Error(`Missing license for ${crate.name}`);
        for (const file of files) {
            const text = readFileSync(file, "utf8").trim();
            const names = notices.get(text) ?? [];
            names.push(`${crate.name} ${crate.version}`);
            notices.set(text, names);
        }
    }
    writeFileSync(
        path.join(out, "THIRD-PARTY.txt"),
        Array.from(notices, ([text, names]) => `${names.join(", ")}\n\n${text}\n`).join("\n"),
    );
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
