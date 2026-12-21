import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import type { Rule, SourceCode } from "eslint";
import type { Finding } from "./lint/findings.ts";

import { type Analyze, selectEngine } from "./native.ts";

interface Engine {
    memory: WebAssembly.Memory;
    reserve(length: number): number;
    analyze(): number;
    result_len(): number;
}

interface Diagnostic {
    rule: string;
    message: string;
    line: number;
    column: number;
}

let engine: Engine | undefined;
function load() {
    const bytes = readFileSync(new URL("./patterns.wasm", import.meta.url));
    return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as Engine;
}

/** Run one analysis per source and decode the result before reusing the Wasm buffer. */
function wasmScan(file: string, source: string): string {
    engine ??= load();
    const wasm = engine;
    const request = Buffer.from(`${file}\0${source}`);
    try {
        const start = wasm.reserve(request.length);
        new Uint8Array(wasm.memory.buffer, start, request.length).set(request);
        const result = wasm.analyze();
        return Buffer.from(wasm.memory.buffer, result, wasm.result_len()).toString();
    } catch (cause) {
        // A trapped guest may still hold a borrow of its buffer.
        engine = undefined;
        throw new Error(`Cannot lint ${file}: ${String(cause)}`, { cause });
    }
}

let analyze: Analyze | undefined;
function scan(file: string, source: string): Diagnostic[] {
    analyze ??= selectEngine(wasmScan);
    const response = analyze(file, source);
    const parsed: { Ok: Diagnostic[] } | { Err: string } = JSON.parse(response);
    if ("Err" in parsed) throw new Error(`Cannot lint ${file}: ${parsed.Err}`);
    return parsed.Ok;
}

const isReview = (rule: string) => rule.startsWith("review-");

export function patterns(file: string, source: string, review = false): Finding[] {
    // ESLint removes a leading BOM before constructing SourceCode.
    const text = source.replace(/^\uFEFF/, "");
    const found = scan(file, text).filter(({ rule }) => review || !isReview(rule));
    if (found.length === 0) return [];
    const lines = text.split(/\r\n|[\r\n\u2028\u2029]/);
    return found.map(({ rule, ...diagnostic }) => {
        const line = lines[diagnostic.line - 1];
        if (line === undefined) {
            throw new Error(`Cannot lint ${file}: Invalid diagnostic line ${diagnostic.line}`);
        }
        return {
            ...diagnostic,
            ruleId: `nuot/${rule}`,
            text: line.trim(),
            severity: isReview(rule) ? 1 : 2,
        };
    });
}

// ESLint can invoke a rule through an inline comment even when Nuot left it off.
export const activeLintRules = new AsyncLocalStorage<ReadonlySet<string>>();

const cached = new WeakMap<SourceCode, Diagnostic[]>();
function patternRule(id: string): Rule.RuleModule {
    return {
        meta: { type: "problem", schema: [] },
        create(context) {
            return {
                Program() {
                    if (!activeLintRules.getStore()?.has(`nuot/${id}`)) return;
                    const code = context.sourceCode;
                    const findings = cached.get(code) ?? scan(context.filename, code.text);
                    cached.set(code, findings);
                    for (const { rule, line, column, message } of findings) {
                        if (rule === id)
                            context.report({ loc: { line, column: column - 1 }, message });
                    }
                },
            };
        },
    };
}

export const patternRules = Object.fromEntries(
    [
        "no-incomplete-html-tag-filter",
        "no-superlinear-regex",
        "no-unsafe-code-interpolation",
        "no-file-check-before-use",
        "no-unvalidated-file-write",
        "no-void-result",
        "review-generated-json",
        "review-html-extraction",
    ].map((id) => [id, patternRule(id)]),
);
