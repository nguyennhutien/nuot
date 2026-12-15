import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ESLint } from "eslint";

/**
 * The plugins a config names, as `{ prefix: package }`, resolved from the
 * directory nuot runs in: the workspace whose dependencies `pnpm exec nuot`
 * sees, so the consumer holds the version. One resolve and import per entry.
 */
export async function loadPlugins(cwd: string, plugins: Record<string, string>) {
    const require = createRequire(path.join(cwd, "package.json"));
    const loaded: Record<string, ESLint.Plugin> = {};
    for (const [prefix, name] of Object.entries(plugins)) {
        try {
            const module = (await import(pathToFileURL(require.resolve(name)).href)) as {
                default?: ESLint.Plugin;
            };
            loaded[prefix] = module.default ?? (module as ESLint.Plugin);
        } catch (error) {
            throw new Error(
                `Cannot load plugin "${prefix}" from ${name} in ${cwd}. Install it in this workspace.`,
                { cause: error },
            );
        }
    }
    return loaded;
}
