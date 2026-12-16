import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import targets from "./targets.json" with { type: "json" };

export type Analyze = (file: string, source: string) => string;

export function platformKey(platform: string, arch: string, glibc: boolean) {
    const suffix =
        platform === "linux" ? (glibc ? "-gnu" : "-musl") : platform === "win32" ? "-msvc" : "";
    return `${platform}-${arch}${suffix}`;
}

export function hostKey() {
    const header =
        process.platform === "linux"
            ? (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header
            : undefined;
    return platformKey(process.platform, process.arch, Boolean(header?.glibcVersionRuntime));
}

const require = createRequire(import.meta.url);

export function loadNative(key: string): Analyze {
    if (!Object.hasOwn(targets, key)) throw new Error(`Unsupported native platform ${key}`);
    const name = `@nuot/binding-${key}`;
    const local = path.resolve(import.meta.dirname, "../../dist/native/package.json");
    const manifest = existsSync(local) ? local : require.resolve(`${name}/package.json`);
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const cli = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    if (pkg.name !== name || pkg.version !== cli.version) {
        throw new Error(`Expected ${name}@${cli.version}`);
    }
    const addon = require(path.join(path.dirname(manifest), "index.node"));
    if (typeof addon.analyze !== "function") throw new Error(`Invalid binding ${name}`);
    return addon.analyze;
}

/** Resolve once, before scanning. Parser failures must never trigger a second scan. */
export function selectEngine(wasm: Analyze, mode = process.env.NUOT_ENGINE ?? "auto"): Analyze {
    if (mode === "wasm") return wasm;
    if (mode !== "auto" && mode !== "native")
        throw new Error("NUOT_ENGINE must be auto, native or wasm");
    try {
        return loadNative(hostKey());
    } catch (cause) {
        if (mode === "native")
            throw new Error(`Cannot load native engine: ${String(cause)}`, { cause });
        return wasm;
    }
}
