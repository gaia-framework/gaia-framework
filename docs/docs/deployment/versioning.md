---
sidebar_position: 4
---

# Versioning And Release Channels

GAIA uses GitVersion to label platform builds. The stable GitHub Release tag
sets the version for all platform and execution runtime images. Changesets
still assigns versions to individual npm packages.

| Source | Image version | Registry publication |
| --- | --- | --- |
| Contributor, feature, `develop`, and plain `main` builds | CI or alpha label | Validation only |
| Verified `release/X.Y.Z` or `hotfix/X.Y.Z` branch | `X.Y.Z-beta.N` | Exact beta version and full source SHA |
| Verified stable `vX.Y.Z` release tag | `X.Y.Z` | Exact stable version and full source SHA, then `latest` |

The **Package versions** workflow starts the container beta from the
prepared package commit, when one is generated. An image-only change can
produce a beta from its own branch commit. GitVersion calculates the beta
number from that exact commit and branch history. Changesets can independently
produce a different counter, such as `backend-core@5.8.0-rc.0` alongside
`backend:1.2.0-beta.3`. The same full revision ties those artifacts together.
Finalizing package versions and merging the release to `main` produces a
new stable build with the final package versions.

A direct `develop` → `main` merge promotes source without publishing a release.
When the merge has the same files as `develop`, CI checks each version increase
against the package changelog, rejects downgrades, and reports any pending changesets.

### Application release notes

Each new stable GitHub Release names its platform tag in the notes and lists every public npm
workspace at the verified merge. The table compares its version with the version on `main`
immediately before that merge. New and updated packages appear first. The table describes the
tagged source even when registry publication is disabled.

Below the table, GitHub groups merged PRs into **SDKs**, app sections, and **Other changes**
using `.github/release.yml`. Unlabeled PRs appear under **Other changes**. The
[root changelog](https://github.com/gaia-framework/gaia-framework/blob/main/CHANGELOG.md#platform-releases)
includes the command to export stable release notes as Markdown grouped by platform version.
Older releases retain the notes recorded at the time.

When setting up a new repository, create the SDK and app labels listed in
[Contributing](https://github.com/gaia-framework/gaia-framework/blob/main/CONTRIBUTING.md#sdk-and-app-labels-for-platform-release-notes)
under **Issues > Labels**. GitHub stores label definitions in repository settings, separately
from the Git files. The release workflow already enables GitHub's automatic release notes.

### Local Agent installers

After creating a stable Framework release, **Release** dispatches
[Local Agent installers](https://github.com/gaia-framework/gaia-framework/actions/workflows/local-agent-installers.yml)
at the exact tag and merge SHA. The workflow verifies the tag on GitHub,
its ancestry on `main` and the published release before signing and again
before attaching files. Pull requests and the default manual run only
rehearse packaging. They have no signing or publication permissions.

**Set up the Framework repository once**

1. Protect stable release tags and create the `windows-signing` and
   `macos-signing` environments before the first release. Restrict deployments
   to release tags (`v*.*.*`), require trusted reviewers and limit bypass.
2. Follow [Windows signing setup](https://github.com/gaia-framework/gaia-framework/blob/main/apps/local-agent/installers/windows/README.md#framework-release-downloads)
   to configure the eight Azure variables. Federate the profile signer
   to the exact Framework environment subject. With name-based OIDC subjects
   this is `repo:gaia-framework/gaia-framework:environment:windows-signing`.
   Check the actual subject if immutable IDs or customized claims are enabled.
3. Choose the [macOS signing setup](https://github.com/gaia-framework/gaia-framework/blob/main/apps/local-agent/installers/macos/README.md#automated-packaging).
   With `GAIA_MACOS_SIGNING_MODE=keychain` the release Mac uses its existing
   Developer ID identities and saved notarization profile. After approval,
   run `bash scripts/release/local-agent/keychain-stage.sh sign vX.Y.Z FULL_SHA RUN_ID`
   from the tagged checkout. Use the installer run ID, distinct from the
   parent release run. The script sends the signed PKGs to a temporary,
   unpublished draft. Each hosted Mac verifies the signature, ticket and
   executable contents against its original package. Publication removes
   the staging draft after all Mac downloads verify. Never publish the draft.
   Alternatively, configure the two identity variables and five secrets
   for hosted signing with a temporary keychain and a team API key.

4. Run **Local Agent installers** with `publish` unchecked to test all five
   runners. To test locally, run `node --test scripts/release/local-agent/*.test.ts`
   with Node 24 and `bash apps/local-agent/installers/macos/test/test-release.sh`.
   These tests never request a signature.

**Verify each stable release**

Open the installer run linked from **Release**. Review the tag and merge
commit before approving the Windows and Mac jobs. Linux publishes independently
of those approvals. The parent follows the dispatched run for up to two hours.
If the parent times out, check the linked run before retrying.

| Platform | Expected assets in addition to its checksum list |
| --- | --- |
| Windows | x64 MSI and standalone ZIP with timestamped Authenticode signatures on the MSI, tray and agent |
| macOS | Notarized arm64 and x64 PKGs |
| Linux | DEB, RPM and Alpine APK on each of x86-64 and ARM64 |

Each publishing job attests the packages and its checksum list, uploads
missing files, downloads them again and verifies each SHA-256. The list
`gaia-local-agent-vX.Y.Z-PLATFORM-SHA256SUMS.txt` appears last for that platform.
Check all ten downloads and three lists with the appropriate filename,
stable tag and full source SHA.

```sh
gh attestation verify FILE --repo gaia-framework/gaia-framework \
  --signer-workflow gaia-framework/gaia-framework/.github/workflows/local-agent-installers.yml \
  --source-ref refs/tags/vX.Y.Z --source-digest FULL_SHA --deny-self-hosted-runners
```

The [Linux installation guide](https://github.com/gaia-framework/gaia-framework/blob/main/apps/local-agent/installers/linux/README.md#verified-release-downloads)
explains verification for local package files. The workflow publishes GitHub
assets only. Repository signing keys and desktop update feeds are separate.

**Recover a failed publication**

Rerun failed jobs first. If the five-day signing inputs expired, rerun the
whole installer workflow at its original stable tag. For a manual dispatch,
substitute the published tag and original 40-character merge SHA.

```sh
gh workflow run local-agent-installers.yml --repo gaia-framework/gaia-framework \
  --ref vX.Y.Z -f publish=true -f revision=FULL_SHA
```

Retries preserve verified downloads. If a rebuilt package differs because
of timestamps, the job requires matching provenance for the original
file, tag, workflow and commit before reusing it. Investigate missing
provenance, incomplete uploads or checksum conflicts before proceeding.
The workflow never overwrites a release asset.

Publishing is on by default in the official repository. Setting the
repository variable `PUBLISH_LOCAL_AGENT_INSTALLERS=false` disables the new
publication path. Only in that mode can `PUBLISH_WINDOWS_LOCAL_AGENT=true`
enable the older ZIP-only workflow using `WINDOWS_CODESIGN_CERT_BASE64`
and `WINDOWS_CODESIGN_CERT_PASSWORD`.

### Published images

The [container image guide](./container-images.md) covers image selection, runtime settings and how to pin a deployment.

The primary registry is `ghcr.io/gaia-framework`. Docker Hub mirrors the
same digests under `docker.io/gaiaframework`.

| Group | Image names |
| --- | --- |
| Platform | `base`, `backend`, `voice-media`, `frontend`, `code-frontend`, `admin-frontend`, `gaia-workspace-executor`, `gaia-workspace-executor-gui` |
| Execution runtimes | `node-runtime`, `python-runtime`, `ubuntu-runtime`, `jupyter-runtime`, `dotnet-runtime` |

Each release builds `linux/amd64` and `linux/arm64` on native runners.
Both architectures must pass runtime tests and authenticated execution
checks. The publisher assembles each pair of staged GHCR digests into
one image index, then mirrors that index and its contents to Docker Hub.
It checks both sets of receipts, source labels, and destination tags before
moving stable aliases. Run failed publisher jobs again to reuse the
verified digests. If a more recent release already owns `latest`, the
older release can complete its immutable tags without moving that alias.

Use the exact version, commit tag, or digest in deployments. The
`containers.json` workflow artifact records both registry references and
digests, the source revision, the lockfile hash, public workspace versions,
per-image workspace dependency inputs, and the runtime versions observed in
the tested images. Each runtime includes the tested reference and engine version
for each architecture under `platforms`. Stable releases also attach it to the GitHub Release.
The release's npm manifest lists package tarballs and their integrity hashes.

### Enable container publishing

Only `gaia-framework/gaia-framework` publishes images. Set the repository variable
`PUBLISH_CONTAINERS=true` when you are ready to distribute their contents publicly.
Forks and ordinary CI build without either registry's publishing credentials.

1. Set the repository variable `DOCKERHUB_USERNAME` to the login that can
   push to `docker.io/gaiaframework`. Add the corresponding write token as
   the Actions secret `DOCKERHUB_TOKEN`.
2. Set up the Docker Hub repositories with public pull access. Before the
   first release of a new image such as `gaiaframework/code-frontend`,
   confirm that the publishing account can push to its repository. GHCR uses
   the publishing job's `GITHUB_TOKEN` with `packages: write`. Verify each
   package is linked to the Framework repository and make it public when
   ready for anonymous pulls.
3. Set `PUBLISH_CONTAINERS=true` and cut a verified release. Pull the exact
   references in `containers.json` from both registries using anonymous
   sessions. The npm publishing variable is configured separately.

For a first release or a manual publication, tag the current `main` commit and
create its stable GitHub Release. Run **Release** from `main` with that tag:

```sh
gh workflow run release.yml --repo gaia-framework/gaia-framework --ref main -f container_tag=v1.0.0
```

The workflow checks that the tag resolves to the dispatch commit and that the
GitHub Release is published and stable. It builds and tests the thirteen images,
publishes their version and source tags, verifies both registries, advances
`latest`, and attaches `containers.json` to the release. This dispatch only
publishes container images. A private source repository requires the manual
dispatch for public image distribution. Once the source repository is public,
verified release branches and stable release merges use the automatic paths above.

See [Container registry access](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
and [Docker Hub access tokens](https://docs.docker.com/security/access-tokens/).
The Helm validation workflow still packages the chart with the platform
version for both `version` and `appVersion`.

## npm package releases

GitVersion labels a platform build. Changesets versions each public Yarn workspace under `packages/`
independently. Private apps, examples and the UI workspace keep their own versions. When Changesets
updates a private consumer's dependency range, that edit travels with the release commit. A platform release such as
`v1.1.0` can therefore contain `backend-core@5.8.0` and an unchanged `browser-sdk@2.7.1`.

### Propose a release

From a clone with Node 24, run these commands:

```bash
corepack enable
yarn install --immutable
yarn changeset
yarn changeset status --verbose
```

Commit the generated Markdown note with the PR. For example:

```markdown
---
"@gaia-framework/backend-core": minor
---

Add an optional tool registration API for backend extensions.
```

Three accepted notes for the same package proposing patch, minor and patch produce one minor release
(for example, 5.7.0 → 5.8.0) with all three explanations. Three patches produce 5.7.1.
A minor for a different SDK affects that SDK's version. Changesets also accounts for internal dependency
ranges. Yarn converts workspace dependencies to installable ranges when packing the archives.

### Prepare and test a candidate

1. Review the combined plan on `develop`. Branch the tested commit as `release/X.Y.Z`, or branch a
   hotfix from `main` and add its fixes and notes. The branch number is the desired **platform** version.
2. On trusted release and hotfix pushes, **Package versions** enters Changesets prerelease mode.
   It builds the affected packages and their dependencies, verifies archive entry points and dependency
   ranges, and pushes the version commit and package-specific RC tags together.
   The run's **npm-packages** artifact contains the tarballs and their SHA-512 integrity values.
   Before creating package tags, the workflow checks that GitVersion calculated a beta for the
   exact release or hotfix commit and that its platform version matches the branch name.
   An additional accepted changeset can produce `5.8.0-rc.1` after `5.8.0-rc.0`.
   Sequence branches targeting the same package version so their RC tags cannot collide.

   Each preparation checks public package edits since the previous preparation on that branch. The first
   check starts where the branch diverged from `main`. Include a changeset for each affected package.
   New public workspaces, including previously private ones, need an explicit bump to produce their first RC.
   Changes under `firmware/gaia-embedded-device-kit/src/` affect `@gaia-framework/device-runtime-cli`,
   which ships those sources in its generated projects.
   For a test-only change, commit `yarn changeset --empty` with the direct edit or include it in the
   same merged PR. To mark one specific package as release-neutral in a follow-up commit, use a changeset
   entry such as `"@gaia-framework/backend-core": none` and explain why in the note.
3. Each version preparation writes a `CHANGELOG.md` in each affected package directory, for example
   `packages/core-sdk/CHANGELOG.md`. The first RC creates the file if needed. Later RCs and stable
   finalization prepend entries. These files reach `develop` when the release is synced back.
   The platform GitHub Release has its own generated release notes.

   During RC testing, versioned notes are kept in `.changeset/pre/`. When registry publishing is enabled,
   install an exact candidate in a consumer, for example
   `yarn add @gaia-framework/backend-core@5.8.0-rc.0`. For an offline rehearsal install the downloaded
   tarballs, including any changed internal dependencies.
4. When the candidate is ready, open **Actions → Package versions → Run workflow**, select the exact
   release or hotfix branch, and run it. Wait for the RC job that includes your latest package changes to succeed first.
   When public container publishing is enabled, also wait for **publish-container-beta / publish** on
   the current candidate. An early dispatch stops before updating the branch. If the beta failed,
   resolve its failure and rerun it, then dispatch stable preparation again.
   Finalization verifies those inputs, writes stable manifests and changelogs, and consumes the notes.
   This run prepares the stable tarballs. Package files, workspace manifests, the lockfile, changesets
   and the Yarn configuration must still match the finalized commit on both the release branch and the merged tree.
   After a hotfix, incorporate the released package versions before preparing the next RC. Each package being finalized must have a higher version than the one already on `main`.
   Stable registry publication requires the release merge.
5. Open the PR to `main` **after finalization** so checks evaluate the final commit. Use a merge commit,
   which preserves the previous main revision as the first parent. The PR check validates the platform
   version on the reviewed head. After merge, the workflow rechecks the reviewed
   branch version and verifies the stable version at the merge. It then builds the changed packages
   at that merge, claims the stable Git tag, creates the platform GitHub Release, and attaches the
   tarballs and manifest. If another release already claimed the tag for a different commit, the job stops.
   On a retry, it attaches missing package assets and checks existing ones byte for byte.
   OpenAPI and Windows assets are attached by their existing workflows. A platform-only
   release can have an empty package manifest. Sync the released changes back to `develop` before the next cut.

To rehearse the release locally with a disposable Git remote, run
`node --test scripts/release/rehearse.test.ts`. The separate platform-version test
(`node --test scripts/release/platform-version.test.ts`) uses GitVersion.Tool 6.8.0.
Install it as a .NET global tool or set `GITVERSION_PATH` to its absolute installation directory.

### Enable npm publishing for the public repository

Package checks and archive preparation work with publishing disabled. A fork can submit changes and see
the plan without release credentials. Official npm writes require the Actions repository variable
`PUBLISH_TO_NPM=true` on the repository that owns the release; forks never publish. An absent or false value
keeps publication disabled. No contributor PR receives npm publishing permissions. npm accepts provenance only
from public repositories, so a private repository publishes without it, and the public repository adds it.

Before the first registry release:

1. On a fresh source import, create both `main` and `develop` with common ancestry, with the release
   workflows on the default branch. Choose a fresh version for every launch package. npm permanently reserves previously published
   name/version pairs, including ones you unpublished. Commit the initial release changesets on the new public history and check their combined plan.
2. Configure npm **trusted publishing** for each package, with the GitHub owner and repository that
   publishes (`gaia-framework` and `gaia-framework` for the public repository), and the exact workflow filenames `package-versions.yml` (RC) and `release.yml`
   (stable). Allow direct `npm publish` for each entry. Register each publisher near its first use
   because npm currently gives a new trust connection two days to complete its first publication.
   For names without a package settings page yet, bootstrap the initial stable release under the scope
   owner before configuring trusted publishing.
3. Protect `main`, `develop`, release and hotfix branches. Restrict who can change release workflows,
   create release branches or finalize candidates. Require the package plan on contributor and release PRs.
4. Enable the repository variable only when ready. GitHub-hosted publish jobs use short-lived OIDC
   credentials. Before publishing, each job matches the archive manifest to its expected channel and commit
   and verifies each tarball's checksum, embedded package name and version. Changed packages publish with
   public access, and provenance when the repository is public, in dependency order. Candidates use
   the `rc` distribution tag, stable packages use `latest`. For a package's first-ever release, establish
   a stable version before advertising RCs. A retry checks the registry's integrity for an existing version
   and stops if the bytes differ. Publication jobs share one queue. If a newer version already owns
   `latest` or `rc`, a delayed job publishes its missing version under `version-<exact-version>`.
   Consumers can install that exact version, and the shared tag continues to point to the newer release. Turn the variable off to pause future publication.

See the [npm trusted publishing setup](https://docs.npmjs.com/trusted-publishers/) and
[Changesets prerelease guide](https://changesets.dev/guide/prereleases).

## Deployment

Prefer an immutable release reference:

```yaml
image:
  repository: ghcr.io/gaia-framework/backend
  tag: 1.2.0
```

For the packaged single-host Compose setup, layer
`infra/compose/self-hosted/compose.release.yaml` after the base
`compose.yaml` and set `GAIA_IMAGE_VERSION` to the release version.
Set `GAIA_REGISTRY=docker.io/gaiaframework` to use the mirror, or set
`GAIA_BACKEND_IMAGE` and `GAIA_FRONTEND_IMAGE` to full digest references.
For Helm, layer `charts/gaia-backend/examples/values-release.yaml` and
set `image.tag` or `image.digest`. Set `voiceMedia.image.digest` if
enabling the voice worker. The standard Compose and Helm source
configurations retain their local image defaults.

Mutable aliases are convenient for a continuously deployed non-production
environment, but the deployment system must restart or roll the workload after
the alias moves. For App Service, configure continuous deployment for the exact
repository and tag or update the container reference in CI. For Kubernetes and
Argo CD, commit the selected semantic version to the deployment repository.

Release and hotfix builds retain their GitVersion beta labels. Changed npm candidates receive package-scoped Git tags. Stable
merges continue to use the `vX.Y.Z` convention. Branches must follow the
repository's GitFlow naming so GitVersion and the release workflows calculate
the same base version.

### Synchronize a released revision into develop

After a release or hotfix merges into `main` and its GitHub Release is ready, Actions opens
`automation/sync-main-to-develop-<sha>` at the exact merged revision. The workflow uses
the built-in `GITHUB_TOKEN`. Enable **Allow GitHub Actions to create and approve pull
requests** in the repository's Actions settings. The sync job never approves a review.

1. If GitHub prompts for **Approve workflows to run**, a contributor with write access
   approves the run on the sync PR. This starts the PR checks, including `validate` and
   `plan`. Code review is a separate approval. Keep CI-skip markers out of release and
   promotion merge commits because the sync PR uses that commit as its head.
2. Obtain the required code review, resolve conversations and let the checks pass. When
   repository auto-merge is enabled, the workflow requests a merge commit after those
   requirements are met. Otherwise choose **Create a merge commit** manually. A merge
   commit preserves the stable tag's ancestry on `develop`.
3. To retry a missed sync or bring a reviewed `main` promotion back into `develop`, run
   **Actions → Sync Main To Develop → Run workflow** on `main`. It selects the main
   revision at dispatch, reuses its existing sync PR when present, and exits successfully
   if `develop` already contains that revision. This dispatch only synchronizes branches.

Complete the sync before cutting the next release.
CI compares the exact branch version with GitVersion and fails before publishing
if the histories are not synchronized.

[GitHub's workflow approval behavior for the built-in token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
