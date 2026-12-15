# Nuot

> **N**ice. **U**nless… **o**ne **t**hing.

JavaScript and TypeScript code quality checks for cognitive complexity, duplicated blocks, and optional ESLint rules. Run it on changed code or across the project.

The answer comes on your machine, before the change reaches a pull request. Only the lines you changed are judged; the code that was already there is left alone.

In Vietnamese, _nuột_ means smooth, with nothing sticking out.

Requires Git and Node.js 22.18 or later on Node 22, or Node.js 24 or later. Install it with its two peer plugins in the workspace you check:

```sh
pnpm add -D @nuot/cli eslint-plugin-sonarjs eslint-plugin-unicorn
```

```sh
nuot changed --base origin/main
nuot all
```

`changed` compares the working tree, including staged and untracked source files, with the merge base of the target ref and HEAD. It reports new findings and complexity increases above the limit. An existing violation can stay at the same score or improve. A moved or rewritten declaration may be reported as new because lint findings are matched by file, rule and the source line at the diagnostic. Duplication is compared using jscpd's Git baseline support, so an unchanged file can be the source of a new copy.

`all` reports existing findings as well. Both commands use the Git root for source paths, including when invoked from a nested workspace. They exit 0 for a clean run, 1 for findings and 2 when the scan could not run. A missing merge base exits 2.

## Configuration

Put `nuot.json` at the Git root, or pass `--config <file>`. This example scans multiple workspace source roots and enables an additional rule.

```json
{
  "base": "origin/main",
  "include": "{web/src,packages/vui/src,packages/vicon/src}/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}",
  "exclude": ["**/*.generated.ts", "**/*.d.ts"],
  "complexityLimit": 15,
  "minLines": 10,
  "minTokens": 50,
  "rules": {
    "unicorn/prefer-node-protocol": "error"
  }
}
```

The default scope covers JavaScript and TypeScript, including JSX and TSX. Dependencies, Git metadata and `dist` directories are excluded. Rule options follow ESLint's flat-config syntax under `rules`. Nuot builds its own ESLint config with the SonarJS and Unicorn plugins, and uses the SonarJS complexity rule for scoring. A comment that starts with `NOSONAR`, such as `// NOSONAR: kept for compatibility`, suppresses lint findings on the line where the comment starts. The word inside a string does not. SonarJS (LGPL-3.0-only) and Unicorn (MIT) are peer dependencies. Declare both alongside Nuot in the consuming workspace, so Nuot runs the plugin versions your project already uses. Nuot supports SonarJS 4.2.3 and Unicorn 74 or later. Unicorn loads ESLint from that workspace and needs ESLint 10.4 or later there.

Only rules Nuot switched on are reported. An `eslint-disable` comment that names a rule from a plugin Nuot has not loaded is ignored, not reported.

`sonarjs/no-empty-test-file` is reported only on a file named as a test-case file: `.test`, `.spec` or `.cy` before the extension, as in `login.test.ts`. SonarQube applies the same limit, so a helper or a fixture in a test folder is not reported, whichever setting switches the rule on.

To run rules from another ESLint plugin, map its rule prefix to the package under `plugins`. Nuot resolves the package from the directory it runs in, so install the plugin in that workspace:

```json
{
  "plugins": { "@typescript-eslint": "@typescript-eslint/eslint-plugin" },
  "typed": {
    "project": ["./tsconfig.json"],
    "canaryFile": "src/index.ts",
    "rules": { "@typescript-eslint/no-floating-promises": "error" }
  }
}
```

The prefixes `sonarjs`, `unicorn` and `nuot` are reserved.

Use `overrides` for settings that hold for some files only. Each entry takes `files`, an array of globs, and optionally `rules` and `duplication`. Later entries win. `rules` follow the same syntax as the top-level `rules`, so a different complexity limit is `"sonarjs/cognitive-complexity": ["error", 25]`, and switching a rule off for a folder is `"off"`. `"duplication": false` leaves the matched files out of the duplication scan and still lints them. This example checks tests with one rule and no complexity limit:

```json
{
  "overrides": [
    {
      "files": ["**/tests/**", "**/*.test.ts"],
      "rules": {
        "sonarjs/cognitive-complexity": "off",
        "sonarjs/no-identical-expressions": "error"
      },
      "duplication": false
    }
  ]
}
```

An override can switch on a rule that reads types only for files covered by `typed.project`.

For changed scans, set `"complexityMode": "diagnostic"` to report a changed over-limit
diagnostic even when its score improved. Set `"duplicationMode": "touched"` to report clones
that overlap added or edited lines, including clones already present in the baseline.
The defaults are `"ratchet"` and `"new"`, respectively.

To enable typed rules, add `typed` with a `project` array of TSConfig paths, a `canaryFile` belonging to one of those projects, and a `rules` object. Nuot uses the type-aware `sonarjs/no-selector-parameter` rule in this mode and checks it against a deliberate violation before scanning.

To check array callback arity, set `"nuot/array-callback-arity": "error"` in
`typed.rules`. The rule starts with Unicorn's iterator findings and checks
TypeScript signatures before reporting. It skips receivers whose array or
tuple type cannot be established, and skips callbacks with signatures that
all accept at most one parameter. For example, `values.map(parseInt)` is
reported and `values.map(decode)` is accepted when `decode` has one parameter.
Files without type information are skipped by this rule. Use
`unicorn/no-array-callback-reference` for the syntax-based check.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm pack
```

Mise pins Node, pnpm, Cocogitto and Vale. From a fresh clone, run:

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile --ignore-scripts
mise exec -- pnpm run hooks:install
mise exec -- pnpm run verify
```

The CLI source and tests are TypeScript. `pnpm run build` emits the runnable CLI in
`dist/`, and `pnpm pack` builds it before packaging. CI verifies the minimum supported Node version and the version pinned by Mise.
The security workflow scans dependencies and Git history and runs Semgrep.
CodeQL and dependency review run once the repository is public.

Run `pnpm run lint:fast` for Biome or `pnpm run check:self` to scan Nuot
with its own CLI. The self-check uses `nuot.json` for cognitive complexity,
duplication and a small set of SonarJS rules. It runs offline. SonarCloud
results can differ because the server runs a separate analyzer and profile.
Both local checks run as part of `pnpm run verify`.

`pnpm run coverage` runs the tests with Node's coverage and fails when a line
under `src/` that differs from `origin/main` ran in no test. Pass another base
to the last step with `node scripts/patch-coverage.ts --base=<ref>
--report=coverage/cli.lcov --report=coverage/unit.lcov`. `pnpm run lint:prose`
runs Vale on the Markdown files with the styles in `.vale/styles/nuot`. The
pre-push hook runs `pnpm run verify:push`, which adds both to `verify`.

See [Contributing](CONTRIBUTING.md) for development and releases and [Security](SECURITY.md) for vulnerability reporting. Nuot is available under the [MIT License](LICENSE).
