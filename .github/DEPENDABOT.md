# Dependency updates

Dependabot's configuration lives in [dependabot.yml](dependabot.yml). Routine
updates target `develop` every Monday at 09:00 America/New_York, with a three-day
release cooldown and a small open-PR limit per update job. Related minor and patch
updates are grouped; major upgrades remain separate PRs and require migration
review. These settings do not enable automatic merging.

## Package manifests and lockfiles

The root npm job uses Dependabot's Yarn support. It reads the root `package.json`
workspace declarations and discovers manifests under `apps/*`, `packages/*` and
`examples/*`. Do not add duplicate jobs for individual workspaces that share the
root `yarn.lock`.

Every npm job uses `versioning-strategy: increase`. Dependabot can raise dependency
requirements in the owning `package.json` and update the relevant lockfile. For
example, `^1.2.0` can become `^1.3.0`; an exact pin can become a newer exact pin,
unless an ignore rule holds it. This is not a lockfile-only policy. Internal
`workspace:` references remain local workspace dependencies.

The docs project has its own `docs/yarn.lock` and a separate npm job. The Node
runtime uses the base image's Node binary and has no npm dependencies. Python requirements, GitHub
Actions, Dockerfiles, Compose images and the backend chart's external dependencies
also have update jobs. Locally built GAIA images and the bundled `file://` voice
chart are maintained with the application rather than upgraded from a registry.

## Version constraints requiring manual review

- TypeScript stays exactly **5.9.3** until an explicit compiler migration.
- Node image updates and `@types/node` updates stay on **24.x**. The Actions updater
  updates action references, not `node-version` inputs or the SDK compatibility
  matrix.
- Direct **ioredis** updates are held. When upgrading BullMQ, inspect its declared
  ioredis version, update our direct dependency to match and validate real Redis
  workers. Dependabot cannot enforce that relationship automatically.
- **Sinon** and its types stay at the verified **22.0.0** baseline until the upstream
  fix is qualified without a local patch.

Ignore rules also constrain automated security fixes. They do not resolve or
dismiss alerts. If an advisory affects a held dependency, investigate it and make
an explicit tested update rather than silently leaving the exception in place.

## Security updates and activation

`main` is the repository's default branch. Separate blocks without `target-branch`
configure grouped security PRs for npm, Python and GitHub Actions. Their
`open-pull-requests-limit: 0` disables routine version PRs on `main`; security PRs
have a separate limit and do not wait for the weekly version-update schedule or
release cooldown. Keep Dependabot alerts and security updates enabled in the
repository settings.

Dependabot reads this configuration from the default branch. Merging a config
change into `develop` alone does not activate it: promote the same configuration
to `main` through the normal release or a reviewed configuration backport.

Security fixes merged into `main` must also reach `develop`. The current
`sync-main-to-develop.yml` workflow only handles `release/` and `hotfix/` branches;
it does not automatically synchronize Dependabot branches. Backport or merge those
fixes into `develop` before the next release.

## Reviewing an update

On a same-repository Dependabot PR, GitHub checks which files changed before
starting OpenAPI verification or npm release planning. For example, a Python
runtime update runs the runtime image checks. A shared Yarn lockfile change
still runs OpenAPI and builds the Docs site. The standalone Docs image is also
built when its build context or workflow changes. React manifest updates build
and test the affected app. Compose, Helm, devcontainer and workflow updates each
have a focused check. A public package edit still needs a Changeset or a
release-neutral explanation. Fork PRs follow the normal contributor checks.

Check release notes and the actual manifest/lockfile diff, including transitive
changes. Run the affected package's tests and builds. Queue, provider, storage,
runtime image and deployment updates need their relevant integration or opt-in
acceptance checks; a compatible version range is not proof of working behavior.

Unpinned Python requirements and floating image tags offer less version-change
visibility. Their inclusion here does not pin them, scan image OS packages or
replace runtime image testing and vulnerability scanning.

References: [GitHub's configuration options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)
and [supported ecosystems](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories).
