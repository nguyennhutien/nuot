# Contributing to Nuot

Install [Mise](https://mise.jdx.dev/), then run these commands from the repository root:

```sh
mise trust
mise install
pnpm install --frozen-lockfile --ignore-scripts
pnpm run hooks:install
pnpm run verify
```

Open a pull request against `main` and describe the behavior that changes and how you verified it. For scan changes, use a small fixture that shows the expected exit status and findings. Run both scan modes if the change affects source discovery, Git baselines, or rule matching. Use Conventional Commits such as `fix: report lint failures correctly`.

Report sensitive issues using the [security policy](SECURITY.md). Follow the [code of conduct](CODE_OF_CONDUCT.md) in project discussions.

## Releasing

Releases come from the Conventional Commit subjects on `main`. The **Release** workflow keeps a release PR open with the next version and its `CHANGELOG.md` section. Merging that PR tags `v<version>`, creates the GitHub release, and dispatches **npm publish** with that version. The run checks the dependency audit, verifies the CLI, and uploads the tarball after installing and smoke-testing it.

The dispatch is a dry run until the repository variable `NPM_TRUSTED_PUBLISHING` is `true`. Set it once the trusted publisher below is configured.

For a package that already exists on npm, configure a GitHub Actions trusted publisher for `nguyennhutien/nuot`, workflow `npm-publish.yml`, environment `npm-publish`, with permission to publish. Restrict the environment to `main` and add a maintainer review if supported by the repository plan. Enable private vulnerability reporting before opening the repository to contributions.

The initial npm publication requires an authenticated maintainer to publish the dry-run tarball and establish package ownership. Once the trusted publisher is configured and `NPM_TRUSTED_PUBLISHING` is set, merging a release PR publishes that version. The workflow publishes the same tarball that its build job tested.
