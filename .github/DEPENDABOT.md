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
- Yarn supplies **node-gyp** to packages with native build scripts. The root
  resolution pins that build tool to 12.4.0. When updating it, download fresh
  Node headers and compile and load a native addon. Keep `tar` within
  `node-gyp`'s supported range so header extraction works on a clean install.
- Docs pins **tinypool** for Docusaurus 3.10.2's static renderer. Remove that
  resolution when Docusaurus accepts a patched version and a site build with
  at least two worker threads renders the same pages as the normal build.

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

The npm security job reads both `yarn.lock` and `docs/yarn.lock`. Its
`tar-security` and `tinypool-security` groups precede the catch-all group so
each can open a fix independently. A workspace-only job can report
`security_update_dependency_not_found` for a transitive dependency. Check the
alert's manifest path and the grouped update log for that lockfile. If the
parent's version range blocks the fix, test an update to the parent and keep
the alert open until the affected lockfile contains a patched version.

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
