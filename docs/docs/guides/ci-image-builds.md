---
title: CI image builds and publication
---

Routine CI verifies the application images and Helm chart. The release workflow publishes the complete platform set, including the five one-shot execution runtimes, to GHCR and Docker Hub when the maintainer has enabled container publishing. See [platform and container releases](../deployment/versioning.md) for registry names, release versions, stable and beta tags, and publication controls.

## Build graph

The main build, SDK matrix and Chrome bridge checks run in parallel. After those checks and release versioning succeed, each of the six groups runs on native Linux AMD64 and ARM64 runners.

| Job | Images | Reason |
| --- | --- | --- |
| Backend | Base, backend, voice-media | One Buildx Bake solve provides the common base and backend application files. Validation-only runs use the tested Linux build from CI for backend and voice-media. Publishing runs compile once from source for both images. Each runtime image runs its production-artifact checks. |
| Frontend | React frontend | Independent final image. |
| Code frontend | GAIA Code workbench | Independent final image with the Code API proxy. |
| Admin frontend | Admin frontend | Independent final image. |
| Workspace | Headless workspace executor | Independent runtime and build. |
| Workspace GUI | GUI workspace executor | Builds and validates the GUI runtime on a separate runner. |

The matrix does not cancel sibling jobs after a failure, so their validation
results remain available. A newer push cancels obsolete `codex/**`, `feature/**`,
`bugfix/**` or `deps/**` runs. Develop, release, hotfix, main and tag runs are not coalesced
or cancelled by this concurrency policy.

## Validation and release publication

Routine CI builds inside BuildKit without registry writes. The `build-images`
job waits for the image groups and CLI validation. It checks receipts for
all eight application images on each architecture before Helm validation.

When `PUBLISH_CONTAINERS` is enabled, the separate release workflow stages
the application images and five runtimes by digest in GHCR. It tests each
runtime by digest, then exercises authenticated execution on both architectures.
The publisher combines each pair into one multi-platform index and verifies
both image configurations before promoting any tags. Docker Hub receives
the same index digest, including the build attestations.

A registry outage during promotion can leave a partially tagged set. Rerun the
failed job to complete missing tags. A conflicting immutable tag blocks promotion.
The newest successful receipt for each image and architecture from the same run,
commit and release policy wins. Validation receipts expire after one day and
release receipts after 14 days. Rerun all jobs if required receipts have expired.

## Cache boundaries and cost

BuildKit restores GitHub Actions cache v2 with a separate scope per image and architecture.
A publishing run can refresh the full backend cache (`mode=max`). Routine
validation skips that backend cache export. Base, voice-media, workspace and
all three frontend caches retain their existing export settings. Cache export is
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

CI builds all eight application images because their inputs overlap. A change to a shared package, lockfile or base image can affect several targets. Unchanged build layers can be reused subject to GitHub Actions cache limits and branch scope.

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

The backend, frontend, Code and Admin validation jobs restrict build inputs to their
owner, simulating a checkout with `umask 077`. The backend job also restricts the
restored build artifact and builds the optional MCP gateway, which checks its
entrypoint and imports its runtime as the Node user. The images set permissions
on the public files their runtime users need. All three web images check their startup
script, templates, license and static assets as the Nginx user.

Both backend and voice-media targets run
`apps/backend/scripts/check-runtime-image.mjs` **after** production dependency
pruning and assembly, as their configured non-root user. BuildKit disables
networking for these checks. Native checks time out after 60 seconds. Cross-architecture builds allow 300 seconds for emulation. The script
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

