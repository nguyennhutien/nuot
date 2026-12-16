import assert from "node:assert/strict";
import { test } from "node:test";
import { hostKey, loadNative, platformKey, selectEngine } from "../../src/scan/native.ts";
import targets from "../../src/scan/targets.json" with { type: "json" };

test("supported platforms resolve to distinct native packages", () => {
    const keys = [
        platformKey("darwin", "x64", false),
        platformKey("darwin", "arm64", false),
        platformKey("linux", "x64", true),
        platformKey("linux", "x64", false),
        platformKey("win32", "x64", false),
    ];
    assert.deepEqual(keys.sort(), Object.keys(targets).sort());
    assert.throws(() => loadNative("unknown"), /Unsupported native platform/);
});

test("the local binding must match the requested target", () => {
    const key = hostKey();
    if (!Object.hasOwn(targets, key)) return;
    const other = Object.keys(targets).find((name) => name !== key);
    assert.ok(other);
    assert.throws(() => loadNative(other), /Expected @nuot/);
    const wasm = () => "fallback";
    assert.equal(selectEngine(wasm, "wasm"), wasm);
    assert.throws(() => selectEngine(wasm, "unknown"), /NUOT_ENGINE/);
    const analyze = selectEngine(wasm, "auto");
    assert.deepEqual(JSON.parse(analyze("empty.ts", "")), { Ok: [] });
    assert.ok(JSON.parse(analyze("bad.ts", "const =")).Err);
});

test("unsupported CPUs always have a portable engine unless native is required", () => {
    const cpu = process.arch;
    const wasm = () => "fallback";
    try {
        Object.defineProperty(process, "arch", { value: "unsupported" });
        assert.equal(selectEngine(wasm, "auto"), wasm);
        assert.throws(() => selectEngine(wasm, "native"), /Unsupported native platform/);
    } finally {
        Object.defineProperty(process, "arch", { value: cpu });
    }
});
