import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Crate {
    name: string;
    version: string;
    manifest_path: string;
    source: string | null;
    repository: string | null;
}

export function licenses(crates: Crate[], out: string) {
    // Some crates share a workspace license. Ship each distinct text once.
    const notices = new Map<string, string[]>();
    for (const crate of crates) {
        if (!crate.source) continue;
        const dir = path.dirname(crate.manifest_path);
        const files = readdirSync(dir)
            .filter((f) => /^(?:LICENSE|NOTICE)/i.test(f) && !/GPL/i.test(f))
            .map((name) => path.join(dir, name));
        if (files.length === 0) {
            if (crate.repository === "https://github.com/oxc-project/oxc")
                files.push("engine/OXC-LICENSE");
            if (crate.repository === "https://github.com/napi-rs/napi-rs")
                files.push("engine/NAPI-LICENSE");
        }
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
