# Nuot

> **N**ice. **U**nless… **o**ne **t**hing.

JavaScript and TypeScript code quality checks for cognitive complexity, duplicated blocks, and optional ESLint rules. Run it on changed code or across the project.

The answer comes on your machine, before the change reaches a pull request. Use `changed` to catch findings your edits introduce, including in code that uses a type you changed.

In Vietnamese, _nuột_ means smooth, with nothing sticking out.

Requires Git and Node.js 22.18 or later on Node 22, or Node.js 24 or later. Install it with its two peer plugins in the workspace you check:

```sh
pnpm add -D @nuot/cli eslint-plugin-sonarjs eslint-plugin-unicorn
```

```sh
nuot changed --base origin/main
nuot all
```

`changed` compares the working tree, including staged and untracked source files, with the merge base of the target ref and HEAD. It reports new findings and complexity increases above the limit. An existing violation can stay at the same score or improve. When a SonarJS message refers to another line in the file, Nuot follows that line through insertions and deletions. The comparison recognizes JavaScript line endings, including Unicode line and paragraph separators.

When no changed files match the scan scope, `changed` still reads the configuration and profile and checks the merge base. It skips ESLint plugins, profile rule resolution and typed checks. Run `nuot all` to check that setup. The default duplication check still compares the project with its baseline. With `"duplicationMode": "touched"`, there are no changed lines to check, so Nuot skips duplication too.

When Git detects a rename and both paths are in scope, Nuot reads the original file at its old path and checks both versions with the rules for the new path. If Git sees an added file, all its findings are new. Moving a declaration between files or rewriting its diagnostic line can also make an existing finding appear new. Duplication uses jscpd's Git baseline, so an unchanged file can be the source of a new copy.

`all` reports existing findings as well. Both commands use the Git root for source paths, including when invoked from a nested workspace. They exit 0 for a clean run, 1 for findings and 2 when the scan could not finish. A missing merge base exits 2. If `changed` finds issues in a file but cannot check its base copy, it prints all findings for the working copy, explains why it could not tell which are new, and exits 2.

## Rust pattern checks

Run these six checks in a Git working tree, even one without a remote. Nuot runs the Rust checks locally in Node.js. You don't need Rust or a hosted service.

```sh
pnpm exec nuot all --patterns
pnpm exec nuot all --patterns --review
pnpm exec nuot changed --patterns --base origin/main
```

Nuot loads a prebuilt Node-API addon on Linux x64 (glibc or musl), macOS (Intel or Apple silicon) and Windows x64. If the matching package is missing or fails to load, Nuot uses the bundled WebAssembly build of the same engine. Set `NUOT_ENGINE=native` to require the addon or `NUOT_ENGINE=wasm` to use WebAssembly. The default is `auto`.

`--patterns` runs a fixed suite. It reads `base`, `include` and `exclude` and honors `NOSONAR` comments. It skips ESLint, plugin loading, typed checks and duplication. ESLint settings, overrides and disable directives do not apply in this mode.

The Rust checks accept JSX in JavaScript files and ignore a leading byte order mark when counting columns. Syntax errors that Oxc detects while parsing or resolving names stop the scan with exit 2. Examples include a top-level `break` and two declarations of the same constant in one scope. These checks do not type-check the program.

In regular lint mode, Nuot uses the rules enabled for each path before it runs the Rust checks. An inline ESLint comment alone cannot turn them on.

Both engines check expression depth before resolving names. A standalone chain such as `root.next.next` can contain up to 5,000 static property accesses. Enclosing expressions count toward the same limit. Calls and computed properties reach it sooner. If a file exceeds the limit, Nuot names it and exits 2.

For source longer than 64 bytes, both engines run two checks before parsing. They flag runs of more than 64 opening parentheses, even with whitespace or comments between them. They also report unclosed parentheses in nested `async` calls early to avoid repeated parsing. These checks cover source where the scanner can distinguish code from literal text.

TypeScript types use the same depth budget as expressions. With `--patterns`, a standalone array type such as `type T = string[][]` can contain up to 1,250 array layers. The regular lint scan parses TypeScript with ESLint first and can report a parser error sooner.

Add `--review` to either pattern command to include cases that depend on how the code is used. Nuot counts them separately. A scan with only review items exits 0. The same `include` and `exclude` globs apply to source, tests and scripts. For example, `"include": "{src,scripts}/**/*.{js,ts}"` selects JavaScript and TypeScript in those two directories.

For the regular `all` and `changed` commands, enable individual checks in `nuot.json`. They are off by default. These commands apply the usual ESLint settings and overrides.

```json
{
  "rules": {
    "nuot/no-unsafe-code-interpolation": "error",
    "nuot/no-incomplete-html-tag-filter": "error",
    "nuot/no-file-check-before-use": "error",
    "nuot/no-void-result": "error",
    "nuot/no-superlinear-regex": "error",
    "nuot/no-unvalidated-file-write": "error"
  }
}
```

Each check works within one file. Review findings in context, especially for generated code and intentional downloads.

| Rule                            | What it reports                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-unsafe-code-interpolation`  | Raw `JSON.stringify` output inserted into a script element or JSX attribute. Use an encoder for the destination.                                 |
| `no-incomplete-html-tag-filter` | A regex that misses a case variant of a common tag or assumes a strict closing tag. Use an HTML parser to inspect tags.                          |
| `no-file-check-before-use`      | A Node file operation after a check on the same path. An existence check alone followed by `readFile` or `readFileSync` is skipped.              |
| `no-void-result`                | Code that reads the result of a local synchronous function with no value-returning statement. Check the effect of the call instead.              |
| `no-superlinear-regex`          | Selected overlapping repetitions and unanchored searches in regex literals and static `RegExp` strings. Bound repetition or split the input.     |
| `no-unvalidated-file-write`     | A `fetch` response body flowing into a Node file write through local bindings, property reads or serialization. Check the data before saving it. |

The two review rules are also available individually in `nuot.json`. Enabling them there makes them regular lint rules that count toward the exit status.

| Review rule              | When to look closer                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `review-generated-json`  | A generated JS or TS declaration contains serialized JSON. Check whether the generated code will later be embedded in HTML.  |
| `review-html-extraction` | A non-global `match` reads a capture by index. Check whether the input follows a fixed format or must handle arbitrary HTML. |

A metadata or permission check (`stat`, `lstat` or `access`) before a read still triggers `no-file-check-before-use`. So does an existence check before opening, writing or deleting a file. Handle errors from the operation itself.

The engine tracks simple aliases. It does not follow values through arbitrary helper functions or across modules. A clean run cannot establish that all paths are safe.

### GitLab and Bitbucket

In a merge request or pull request job, install dependencies and fetch enough history to reach the merge base. Use a full clone if necessary. The target branch must be available on `origin`. These shell commands use the [GitLab target branch](https://docs.gitlab.com/ci/variables/predefined_variables/) or the [Bitbucket Pipelines destination branch](https://support.atlassian.com/bitbucket-cloud/docs/variables-and-secrets/).

```sh
target="${CI_MERGE_REQUEST_TARGET_BRANCH_NAME:-${BITBUCKET_PR_DESTINATION_BRANCH:?missing target branch}}"
git fetch origin "refs/heads/$target"
pnpm exec nuot changed --patterns --base FETCH_HEAD
```

## Configuration

Put `nuot.json` at the Git root, or pass `--config <file>`. A top-level key Nuot does not know stops the scan with exit 2, except `$schema`, which is there for editors. This example scans multiple workspace source roots and enables an additional rule.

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

Each finding names its [Sonar rule](https://rules.sonarsource.com/) when there is one, with the ESLint rule in brackets, as in `typescript:S1764 (sonarjs/no-identical-expressions)`. The prefix is `typescript` or `javascript`, after the language of the file. Nuot reads the keys from the installed SonarJS plugin. A rule without a key is printed by its ESLint name.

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

With `typed`, `changed` also checks TypeScript files in scope that import a changed type, directly or through other modules. The file count includes these checks. A widely used type can make the scan take longer and use more memory. Nuot skips these extra checks when TypeScript can tell from each edited file that its declarations stayed the same. It still checks importers of a file with a `private` member because another file can read its type through indexed access such as `Box["value"]`.

JavaScript modules can supply or re-export types. Nuot checks their TypeScript importers even when you edit only JavaScript. It compares the edited JavaScript and TypeScript files in scope with their versions at the merge base. Both checks use your current TSConfig and installed dependencies. Run `nuot all` after deleting a module or changing dependencies, project settings or types outside the scan scope.

To check array callback arity, set `"nuot/array-callback-arity": "error"` in
`typed.rules`. The rule starts with Unicorn's iterator findings and checks
TypeScript signatures before reporting. It skips receivers whose array or
tuple type cannot be established, and skips callbacks with signatures that
all accept at most one parameter. For example, `values.map(parseInt)` is
reported and `values.map(decode)` is accepted when `decode` has one parameter.
Files without type information are skipped by this rule. Use
`unicorn/no-array-callback-reference` for the syntax-based check.

### Sonar profile

To run the rules of your SonarQube Cloud quality profile, save them in a file and name it under `profile` in `nuot.json`. The path starts at the Git root. `tests` lists the globs of your test files.

```json
{
  "profile": "scripts/sonar-profile.json",
  "tests": ["**/tests/**", "**/*.test.ts"]
}
```

The profile file lists rule keys. Nuot finds the ESLint rule for each key in the installed plugins:

```json
{
  "format": 1,
  "name": "Sonar way comprehensive",
  "generated": "2026-12-14",
  "plugins": { "eslint-plugin-sonarjs": "4.2.3" },
  "rules": [
    { "key": "typescript:S1764", "scope": "ALL" },
    {
      "key": "typescript:S2933",
      "scope": "MAIN",
      "rule": "@typescript-eslint/prefer-readonly"
    }
  ]
}
```

The second rule in this example needs `typed` and an `@typescript-eslint` entry under `plugins` in `nuot.json`. Without them it is listed as `not run`.

- `key` starts with `typescript:` or `javascript:`. The rule runs on files of that language only.
- `scope` is `MAIN`, `TEST` or `ALL`, as SonarQube reports it. Test files get the `TEST` and `ALL` rules, and other files get the `MAIN` and `ALL` rules.
- `rule` is optional. Set it for a key Nuot does not know, or to replace the rule Nuot would use.
- `plugins` records the versions the list was made with. Nuot does not compare them with the installed versions.

Every field except `rule` is required, and an unknown field stops the scan with exit 2.

With a profile, Nuot also reads two settings from `sonar-project.properties` at the Git root:

- `sonar.test.inclusions` lists the test files when `nuot.json` has no `tests`. Nuot does not read `sonar.tests`, so set `tests` if your project names its test folder there.
- `sonar.issue.ignore.multicriteria` switches a rule off for the files where SonarQube Cloud ignores it.

Rules run with their default options. `complexityLimit` still sets the complexity limit. Test files are left out of the duplication scan. Complexity is off for them unless the profile lists `S3776` with the scope `TEST` or `ALL`. Settings under `rules`, `typed.rules` and `overrides` win over the profile.

If a rule in the profile cannot run, Nuot leaves it out and goes on. Reasons are a plugin or rule that is not installed, or a rule that needs type information. Set `typed` for the TypeScript rules. Nuot has no type information for JavaScript files. The report lists those keys on a `not run` line with the reason, and the exit status does not change. When no changed files match, `changed` skips rule resolution and omits that list. A rule you name under `rules` still has to exist.

The last line of the report names the profile and its date. `--patterns` does not read the profile.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm pack
```

Install [rustup](https://rustup.rs/) to build from source. Cargo reads the compiler version and WebAssembly target from `rust-toolchain.toml`. Mise pins Node, pnpm, Cocogitto and Vale. From a fresh clone, run:

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile --ignore-scripts
mise exec -- pnpm run hooks:install
mise exec -- pnpm run verify
```

`pnpm run build` compiles the CLI, the WebAssembly fallback and the local addon on supported platforms. `pnpm pack` bundles the fallback and lists the native packages as optional dependencies pinned to the CLI version. CI verifies the minimum supported Node version and the version pinned by Mise.
CI also runs `cargo fmt` and clippy on the engine for the host, the addon and WebAssembly.
The security workflow scans npm and Cargo dependencies and Git history and runs Semgrep.
The public repository also runs code scanning and dependency review.

Run `pnpm run lint:fast` for Biome or `pnpm run check:self` to scan Nuot
with its own CLI. The self-check uses `nuot.json` for cognitive complexity,
duplication and a small set of SonarJS rules. It runs offline. SonarCloud
results can differ because the server runs a separate analyzer and profile.
Both local checks run as part of `pnpm run verify`.

`pnpm run coverage` runs the tests with Node's coverage and fails when a line
under `src/` or `engine/src/` that differs from `origin/main` ran in no test.
Engine lines come from `cargo test` and from the CLI tests run against an
instrumented addon, which needs
[cargo-llvm-cov](https://github.com/taiki-e/cargo-llvm-cov) 0.9.2. Pass another
base to the last step with `node scripts/patch-coverage.ts --base=<ref>` and
the four reports in `coverage/`. `pnpm run lint:prose`
runs Vale on the Markdown files with the styles in `.vale/styles/nuot`. The
pre-push hook runs `pnpm run verify:push`, which adds both to `verify`.

See [Contributing](CONTRIBUTING.md) for development and releases and [Security](SECURITY.md) for vulnerability reporting. Nuot is available under the [MIT License](LICENSE).
