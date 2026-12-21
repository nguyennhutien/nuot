import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { publishRelease } from "../scripts/publish.ts";
import targets from "../src/scan/targets.json" with { type: "json" };

test("a partial publish resumes from verified tarballs and publishes the CLI last", async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "nuot-publish-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const names = [...Object.keys(targets).map((key) => `binding-${key}`), "cli"];
    const files = names.map((name) => path.join(root, `nuot-${name}-1.2.3.tgz`));
    for (const file of files) writeFileSync(file, path.basename(file));
    const published: string[] = [];
    const attempts: string[] = [];
    let interrupted = false;
    let unavailable = false;
    let cliMismatch = false;
    const visible = new Set<string>();
    const delayed = new Set<string>();
    const run = () =>
        publishRelease(
            "1.2.3",
            path.relative(process.cwd(), root),
            async (url) => {
                const index = names.findIndex(
                    (name) => url === `https://registry.npmjs.org/@nuot%2F${name}/1.2.3`,
                );
                assert.ok(index >= 0, url);
                if (unavailable) return new Response(null, { status: 503 });
                const file = files[index];
                if (cliMismatch && file === files.at(-1))
                    return Response.json({ dist: { integrity: "other" } });
                if (delayed.delete(file)) return new Response(null, { status: 404 });
                if (!published.includes(file)) return new Response(null, { status: 404 });
                const integrity = `sha512-${createHash("sha512").update(path.basename(file)).digest("base64")}`;
                visible.add(file);
                return Response.json({ dist: { integrity } });
            },
            (file) => {
                attempts.push(file);
                if (published.includes(file)) throw new Error("duplicate");
                if (!interrupted && published.length === 1) {
                    interrupted = true;
                    throw new Error("interrupted");
                }
                if (file === files.at(-1))
                    assert.deepEqual([...visible].sort(), files.slice(0, -1).sort());
                published.push(file);
                delayed.add(file);
            },
            async () => {},
        );
    cliMismatch = true;
    await assert.rejects(run(), /differs/);
    assert.deepEqual(published, []);
    cliMismatch = false;
    await assert.rejects(run(), /interrupted/);
    delayed.clear();
    assert.deepEqual(published, files.slice(0, 1));
    unavailable = true;
    await assert.rejects(run(), /503/);
    unavailable = false;
    writeFileSync(files[0], "rebuilt");
    await assert.rejects(run(), /differs/);
    assert.deepEqual(published, files.slice(0, 1));
    writeFileSync(files[0], path.basename(files[0]));
    delayed.add(files[0]);
    await run();
    await run();
    assert.deepEqual(published, files);
    attempts.length = 0;
    await run();
    assert.deepEqual(attempts, []);
});
