---
title: CI image builds and publication
---

Routine CI verifies the application images and Helm chart. The release workflow publishes the complete platform set, including the five one-shot execution runtimes, to GHCR and Docker Hub when the maintainer has enabled container publishing. See [platform and container releases](../deployment/versioning.md) for registry names, release versions, stable and beta tags, and publication controls.

## Build graph

The main `build` job starts alongside the SDK matrix. Five image jobs run
after both checks and release versioning succeed:

| Job | Images | Reason |
| --- | --- | --- |
| Backend | Base, backend, voice-media | One Buildx Bake solve provides the common base and backend application files. Validation-only runs use the tested Linux build from CI for backend and voice-media. Publishing runs compile once from source for both images. Each runtime image runs its production-artifact checks. |
| Frontend | React frontend | Independent final image. |
| Admin frontend | Admin frontend | Independent final image. |
| Workspace | Headless workspace executor | Independent runtime and build. |
| Workspace GUI | GUI workspace executor | Builds and validates the GUI runtime on a separate runner. |

The matrix does not cancel sibling jobs after a failure, so their validation
results remain available. A newer push cancels obsolete `codex/**`, `feature/**`,
`bugfix/**` or `deps/**` runs. Develop, release, hotfix, main and tag runs are not coalesced
or cancelled by this concurrency policy.

## Optional Azure Container Registry publication

By default CI builds the images inside BuildKit, checks their digests and packages
the Helm chart locally. To publish to Azure Container Registry, set the GitHub
Actions repository variable `PUBLISH_TO_AZURE_ACR` to `true` and configure
the `ACR_LOGIN_SERVER`, `ACR_USERNAME` and `ACR_PASSWORD` secrets. Setting the
variable to `false` or removing it turns publication off. The same switch gates
runtime image pushes. Docs and npm releases have their own workflows.

With publication enabled, eligible release channels upload candidates **by digest**, without semantic,
commit-SHA or channel tags. Small receipts record the seven digests and bind
them to the workflow run, attempt, commit and release policy.

The aggregate `build-images` job waits for every image group and CLI validation.
It rejects incomplete, duplicate or mismatched receipts; checks every candidate's
revision and every existing semantic tag; then promotes the complete set to the
planned version, SHA and channel tags. Helm remains downstream of
this gate, with its existing validation and publication policy.

No release tags advance when a build fails. Registry tag writes themselves are
**not transactional**: a registry outage during promotion can still leave a
partially tagged set, as it could before. The job fails and Helm cannot publish.
Do not bypass the gate or silently move a semantic tag owned by another commit.
Digest-only candidates from failed publishing runs can remain untagged in ACR;
this change does not alter registry retention or delete existing artifacts.

GitHub's **Re-run failed jobs** can reuse successful receipts from earlier
attempts of the *same run and commit*. The newest successful receipt per image
wins. Receipts expire after one day; if required receipts have expired, rerun all
jobs. A different run, commit, version or publication policy is never accepted.

## Cache boundaries and cost

BuildKit restores GitHub Actions cache v2 with a separate scope per image.
A publishing run can refresh the full backend cache (`mode=max`). Routine
validation skips that backend cache export. Base, voice-media, workspace and
both frontend caches retain their existing export settings. Cache export is
best effort. Image validation runs even on a cache miss.

On validation-only runs, the backend image job downloads the compiled outputs
from the same workflow run and commit and passes them to Buildx as a named
context. Docker installs production dependencies and runs both final-image
checks. The build archive expires after three days. If it has expired when
retrying an image job, rerun all jobs to recreate it. Direct Docker and Compose
builds compile from source.

Each application Dockerfile collects workspace manifests in a small intermediate
stage. Only those manifest bytes cross into the dependency-install stage, so an
unrelated source edit does not invalidate installation. Lockfiles, root metadata,
Yarn files and all workspace manifests remain build inputs. Later source copies
still invalidate the applicable build/test steps. Frontend Yarn configuration
retains environment placeholders; credentials come from BuildKit secret mounts,
not rendered files exported with intermediate caches.

CI builds all seven application images because their inputs overlap. A change to a shared package, lockfile or base image can affect several targets. Unchanged build layers can be reused subject to GitHub Actions cache limits and branch scope.

## Validation and measurement

### Backend integration scheduling

The backend build/type-check, coverage run and command tests have separate CI
steps. `backend-core test` still runs every unit and integration test under the
same `nyc` invocation when called through `coverage`; LCOV/HTML reporting and the
release gates are unchanged.

Integration tests run in two consecutive groups on the **same runner**.
`test:integration:parallel` runs the files listed in
`packages/backend-core/test/run-integration-tests.ts` with two Mocha workers.
`test:integration:serial` runs the rest, including the short-deadline subagent
progress fixture and the 100-worker load campaign. A new file starts in the
serial group. Add it to the list after checking that its fixture owns its
resources, cleans up process state, and passes alongside other tests.

Both groups use `.mocharc.integration.json` for shared Mocha settings. The
launcher derives the exclusions for the serial group from the parallel list.
A regression test uses Mocha's file discovery to check that the groups cover
the full integration selection exactly once.

To diagnose a scheduling issue, run
`yarn workspace @gaia-framework/backend-core test:integration:parallel --no-parallel`.
Parallel reporter output arrives when each file finishes.

Use the individual workflow step timings to distinguish compilation, tests, cache transfer and image assembly. A change in runner duration alone does not identify which step improved.

### Image qualification

The backend Docker builder no longer repeats the complete backend-core unit and
integration suites. The required upstream `build` job runs them with coverage,
including the distributed tests that cannot run inside an ordinary Docker build.
An image build cannot bypass that job in CI. Standalone local `docker build`
validates packaging; it is not a replacement for running the test suite.

The backend, frontend and Admin validation jobs restrict build inputs to their
owner, simulating a checkout with `umask 077`. The backend job also restricts the
restored build artifact and builds the optional MCP gateway, which checks its
entrypoint and imports its runtime as the Node user. The images set permissions
on the public files their runtime users need. Both web images check their startup
script, templates, license and static assets as the Nginx user.

Both backend and voice-media targets run
`apps/backend/scripts/check-runtime-image.mjs` **after** production dependency
pruning and assembly, as their configured non-root user. BuildKit disables
networking for these checks and a 60-second bound fails a hung check. The script
loads public backend/protocol modules, checks entrypoint syntax and packaged
OpenAPI/configuration files, loads all bundled parent/child/live/code-review
instructions, executes an in-memory SQLite round trip, allocates/closes native
voice handles and checks writable runtime directories. The backend target also
executes version checks for Chromium, FFmpeg, yt-dlp and Deno. The script is a
read-only build mount, not a shipped runtime dependency.

These checks use the actual final filesystem and production dependencies, rather
than the builder's development dependencies. They do not start a configured
application, connect to providers or databases, or claim deployment readiness or
physical-media acceptance. A failed check prevents that target's digest receipt
and therefore prevents release-tag promotion. Successful checks can be cached
only with their unchanged image inputs and check script, under normal BuildKit
cache rules.

`scripts/ci-images.test.ts` covers build plans, branch publication boundaries,
receipt validation, reruns, immutable-tag conflicts and registry failures.
`scripts/ci-images.integration.test.ts` uses a disposable local registry and
BuildKit builder on Linux to exercise actual digest-only exports, tag promotion
and manifest/source cache invalidation. It never uses ACR credentials. Local
Docker Desktop may select its existing trusted engine with
`GAIA_CI_CACHE_TEST_BUILDER=default` for the cache fixture; CI uses the isolated
builder throughout.

