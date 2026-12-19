import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import targets from "../src/scan/targets.json" with { type: "json" };

export async function publishRelease(
    version: string,
    directory: string,
    lookup: (url: string) => Promise<Response>,
    publish: (file: string) => void,
    pause: () => Promise<void> = () => sleep(10_000),
) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a stable release version");
    const bindings = Object.keys(targets).map((key) => `binding-${key}`);
    const packages = [...bindings, "cli"].map((name) => {
        const file = path.resolve(directory, `nuot-${name}-${version}.tgz`);
        const integrity = `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;
        return { name, file, integrity };
    });
    type Package = (typeof packages)[number];

    async function visible({ name, integrity }: Package) {
        const response = await lookup(`https://registry.npmjs.org/@nuot%2F${name}/${version}`);
        if (response.status === 404) return false;
        if (response.status !== 200)
            throw new Error(`Cannot check ${name} (HTTP ${response.status})`);
        const metadata = await response.json();
        if (metadata.dist?.integrity !== integrity) {
            throw new Error(`Published @nuot/${name}@${version} differs from the verified tarball`);
        }
        return true;
    }

    // npm can accept an upload several minutes before its version is visible.
    async function waitFor(pkg: Package, failure?: unknown) {
        for (let attempt = 0; attempt < 25; attempt++) {
            if (attempt > 0) await pause();
            if (await visible(pkg)) return;
        }
        throw failure ?? new Error(`Timed out waiting for @nuot/${pkg.name}@${version}`);
    }

    // Check every tarball before uploading any. Only release the CLI when
    // all its exact binding versions can be fetched from the registry.
    const pending: Package[] = [];
    for (const pkg of packages) {
        if (!(await visible(pkg))) pending.push(pkg);
    }
    const uploaded: Package[] = [];
    for (const pkg of pending) {
        if (pkg.name === "cli") await Promise.all(uploaded.map((binding) => waitFor(binding)));
        try {
            publish(pkg.file);
            if (pkg.name !== "cli") uploaded.push(pkg);
        } catch (error) {
            // A retry may race an earlier upload. Require an exact match.
            await waitFor(pkg, error);
        }
    }
}

if (import.meta.main) {
    await publishRelease(process.env.EXPECTED_VERSION ?? "", "release", fetch, (file) => {
        execFileSync(
            "npm",
            ["publish", file, "--access", "public", "--provenance", "--ignore-scripts"],
            {
                stdio: "inherit",
            },
        );
    });
}
