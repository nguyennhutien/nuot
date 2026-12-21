# Contributing to Nuot

Install [Mise](https://mise.jdx.dev/) and [rustup](https://rustup.rs/), then run these commands from the repository root:

```sh
mise trust
mise install
pnpm install --frozen-lockfile --ignore-scripts
pnpm run hooks:install
pnpm run verify
```

Cargo uses the pinned toolchain and WebAssembly target in `rust-toolchain.toml`. Run `pnpm build` to compile the engine and TypeScript CLI. To add a pattern, start with independent failing and passing examples in `test/patterns.json`. The Rust tests, Node-API addon, WebAssembly build and ESLint adapter share these cases. When two examples share a cause, express it once in the engine and keep both as regression cases. Include a similar example that should stay quiet. Use a `review-` rule ID for matches that need context before they should fail a build. Run `node scripts/bench-patterns.ts` after building to compare native and WebAssembly runs in fresh CLI processes on 100, 1,000 and 10,000 generated files. The benchmark checks the findings against the fixtures before reporting elapsed time.

Open a pull request against `main` and describe the behavior that changes and how you verified it. For scan changes, use a small fixture that shows the expected exit status and findings. Run both scan modes if the change affects source discovery, Git baselines, or rule matching. Use Conventional Commits such as `fix: report lint failures correctly`.

Report sensitive issues using the [security policy](SECURITY.md). Follow the [code of conduct](CODE_OF_CONDUCT.md) in project discussions.

## Releasing

Releases come from the Conventional Commit subjects on `main`. The **Release** workflow keeps a release PR open with the next version and its `CHANGELOG.md` section. Merging that PR tags `v<version>`, creates the GitHub release, and dispatches **npm publish** with that version. The run checks the dependency audit, verifies the CLI, and tests each platform package, then installs and checks the packed CLI on Linux with both engines.

The dispatch is a dry run until the repository variable `NPM_TRUSTED_PUBLISHING` is `true`. Set it once the trusted publisher below is configured.

For each existing package on npm, configure a GitHub Actions trusted publisher for `nguyennhutien/nuot`, workflow `npm-publish.yml`, environment `npm-publish`, with permission to publish. Restrict the environment to `main` and add a maintainer review if supported by the repository plan. Enable private vulnerability reporting before opening the repository to contributions.

The CLI and each `@nuot/core-<platform>` package need separate npm ownership and trusted publishers. The platform names come from `src/scan/targets.json`. For each new package, an authenticated maintainer must first publish its dry-run tarball. Publish the bindings before the CLI. Enable `NPM_TRUSTED_PUBLISHING` once all packages are configured.

If an upload fails, rerun the failed publish job with the original artifacts. The job compares each tarball with the integrity value on npm and skips matching versions. If the contents differ, the job stops before any uploads. Check the release artifacts and version before trying again.

To check a binding locally, run `pnpm build`, then `node scripts/check-binding.ts dist/native` and `npm pack ./dist/native --ignore-scripts`. Use `pnpm pack` for the CLI. Its packing hook adds the exact binding versions. CI checks these versions against the native tarballs before the publish job runs.
