#!/usr/bin/env node
import { parseArgs } from "node:util";
import { runScan } from "./scan/run.ts";

const usage = `Usage: nuot <changed|all> [--config <file>] [--base <ref>]
  changed   Report new findings relative to the merge base (default target: origin/main).
  all       Report all findings in the configured source scope.`;

function argumentsForScan() {
    const {
        positionals: [mode, extra],
        values,
    } = parseArgs({
        allowPositionals: true,
        options: {
            config: { type: "string" },
            base: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        console.log(usage);
        return null;
    }
    if ((mode !== "changed" && mode !== "all") || extra || (mode === "all" && values.base)) {
        throw new Error(usage);
    }
    return { cwd: process.cwd(), mode, configFile: values.config, baseRef: values.base } as const;
}

try {
    const options = argumentsForScan();
    process.exitCode = options ? await runScan(options) : 0;
} catch (error) {
    const stderr =
        error instanceof Error && "stderr" in error && typeof error.stderr === "string"
            ? error.stderr.trim()
            : "";
    console.error(`nuot: ${stderr || (error instanceof Error ? error.message : String(error))}`);
    process.exitCode = 2;
}
