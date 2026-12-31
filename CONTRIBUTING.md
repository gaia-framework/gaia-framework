# Contributing to GAIA Framework

Thanks for your interest in improving GAIA Framework. This guide covers how to set up the project, make a change and
open a pull request.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security vulnerability,
follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Before you start

- **Bugs:** search existing issues first, then open a bug report with steps to reproduce.
- Open a pull request directly for small, self-contained improvements such as a documentation update or a focused bug fix.
- For a substantial feature, new dependency, public API change or architectural change, find an existing issue
  or open a feature request before implementation. Describe the use case, the scope you have in mind and any alternatives.
  Give maintainers a chance to agree on the direction. Link that discussion in the eventual pull request.

## Set up the project

You need Node 24 (see [`.nvmrc`](.nvmrc)) and Yarn 4.12.0, which the repository provides through Corepack.

```bash
corepack enable
yarn install --immutable
```

Then follow the [local setup guide](docs/docs/getting-started/setup.md) for configuration, authentication keys, the
database and the initial owner. The [README](README.md#getting-started) has a quick start for running the backend and
frontend.

## Find your way around

- [`AGENTS.md`](AGENTS.md) maps the apps and packages in this monorepo and lists the coding rules used here.
- The [backend architecture guide](docs/docs/architecture/backend-architecture.md) explains the layers and boundaries
  that backend changes must keep.
- The [development and testing guide](docs/docs/getting-started/development.md) covers the test layers and commands.

## Make a change

1. Branch from `develop`. Pull requests target `develop`; `main` receives releases.
2. Keep the change focused on one problem. Avoid unrelated refactors and formatting.
3. Follow existing patterns in nearby code before adding new abstractions, folders or dependencies.
4. Use Yarn only. Don't use npm or pnpm, and don't edit `yarn.lock` by hand.
5. Never commit secrets, tokens, credentials or local `.env` values. Use placeholders and the `.env.example` files.

### Changes to published packages

Run `yarn changeset` from the repository root, select each affected public package, choose its proposed bump,
and describe the change from a consumer's perspective. Commit the generated `.changeset/*.md` file alongside
the code. Leave the versions in `package.json` to the release workflow. Reviewers can request a different bump.

Use **patch** for a compatible fix, **minor** for a compatible feature, and **major** for a breaking change.
When adding a public workspace or making a private one public, include a bump for its first release
so the workflow builds a release candidate before the stable package.
For release-neutral work inside a published package (for example, test coverage only), use
`yarn changeset --empty` and explain why in the PR. Changes limited to private apps, tooling or site docs
need no changeset. Run `yarn changeset status --verbose` to inspect the accumulated plan.

When forking, include `develop` so Changesets can compare against `origin/develop`. If you copied
only `main`, add the upstream repository as the `upstream` remote, then run `git fetch upstream develop`
and `git push origin refs/remotes/upstream/develop:refs/heads/develop` once.

Fork contributors follow the same steps and need no npm credentials. Open the PR against upstream
`develop`. The **Package versions → plan** check summarizes your proposal and the combined release.
See the [package and platform release guide](docs/docs/deployment/versioning.md#npm-package-releases)
for examples, RC testing, and the maintainer workflow.

On a fork, CI uses a validation version even if the fork has only a feature branch.
For an upstream pull request, **Fork PR checks** runs the normal build, tests and lint
with a read-only token. The upstream checkout supplies the base branch for the package
plan. GitHub may ask a maintainer to approve a first run. Never add registry credentials,
signing material or deployment secrets to a fork to make those checks pass.

### HTTP API changes

If you add, change or remove an HTTP endpoint, update its OpenAPI contract beside the router and run:

```bash
yarn openapi:check
```

See the [OpenAPI generation guide](docs/docs/guides/openapi-generation.md) for details.

## Test your change

Run the narrowest checks that cover your change, then broaden them for shared behavior. Common commands:

```bash
yarn workspace @gaia-framework/backend-core build
yarn workspace @gaia-framework/backend-core lint
yarn workspace @gaia-framework/backend-core test:unit
yarn workspace @gaia-framework/backend-core test:integration
yarn workspace @gaia-framework/frontend build
yarn workspace @gaia-framework/frontend test
```

Add or update tests for the behavior you change. Bug fixes should include a regression test where practical.

## Commit messages

Use a short, imperative summary with a type prefix, for example:

- `fix(auth): reject expired refresh tokens`
- `feat(sdk): add project filters to conversation listing`
- `docs: explain local database setup`

Common types are `feat`, `fix`, `docs`, `test`, `refactor` and `chore`.

## SDK and app labels for platform release notes

Choose the SDK or app where users will notice the change, and describe the outcome in the PR title.
A maintainer can apply the label before release if you cannot label the PR yourself.

| Release notes section | PR label |
| --- | --- |
| SDKs (core, browser, and Node SDKs) | `area:sdk` |
| Web app (`apps/frontend`) | `area:web` |
| Admin app (`apps/admin-frontend`) | `area:admin` |
| Backend (`apps/backend`) | `area:backend` |
| Local Agent (`apps/local-agent`) | `area:local-agent` |
| MCP gateway (`apps/mcp-gateway`) | `area:mcp-gateway` |
| Workspace executor (`apps/workspace-executor`) | `area:workspace-executor` |
| Workspace machine agent (`apps/workspace-machine-agent`) | `area:workspace-machine-agent` |

For a change spanning several areas, choose the primary one and mention the others in the title
if that helps users. With multiple area labels, GitHub lists the PR once under the first match
in the table. PRs without a matching area label appear in **Other changes**, including unlabeled PRs and
those carrying only labels such as `documentation`.

These labels group PR descriptions. The release workflow lists every public package version regardless of labels.
Changes to a published npm package still follow
the [Changesets instructions](#changes-to-published-packages).

## Open a pull request

- Describe what changed and why, and link the related issue.
- Put validation evidence in the PR description. Include the steps or commands you ran and what you observed.
  For a visible change, attach a screenshot or short video showing the affected flow. Before-and-after images
  help with layout fixes. For API, CLI or other nonvisual changes, give a reproducible example with its result
  or a focused test result. Use sample data and redact credentials and personal information from all evidence.
- Note any follow-up work, known limitations or breaking changes.
- Keep pull requests reviewable. Split unrelated changes into separate pull requests.

A maintainer reviews each pull request. Workflow runs for first-time contributors may need maintainer approval before
CI starts.

## License

GAIA Framework is licensed under the [MIT License](LICENSE). By contributing, you agree that your contributions are
licensed under the same license. GAIA names and logos are covered separately in the
[Trademarks section of the README](README.md#trademarks).
