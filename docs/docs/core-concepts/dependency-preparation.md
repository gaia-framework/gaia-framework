---
title: Dependency preparation
description: Prepare, verify and review a manifest and lockfile update for an authorized GitHub repository.
---

# Dependency preparation

Use [Activity](./activity.md) to prepare a private dependency diff for an authorized repository. An owner can inspect the patch and its SHA-256 digest before deciding whether to start a separate operation that creates a branch.

## Ask for a patch

Connect GitHub and select the repository in Insights. Enable dependency checks and background investigations. Choose **Prepare** in Activity. Replace the example commit with the current full lowercase commit ID of the repository's default branch.

```text
patch example/client 0123456789abcdef0123456789abcdef01234567 is-odd@3.0.1
patch example/monorepo 0123456789abcdef0123456789abcdef01234567 packages/client is-odd@3.0.1 @types/ms@2.1.0
```

The optional path identifies one declared workspace. Omit it or use `.` to target the root. Request one to six distinct, existing direct packages in `dependencies`, `devDependencies` or `optionalDependencies`. Each selected package must appear in exactly one of those sections and have its own line. GAIA replaces existing ranges with exact versions, retains each package's section and resolves transitive changes in the root lockfile. It leaves unrelated manifest content in place. A reviewable patch must change both files.

Public npm can see the package names and versions queried during resolution, including transitive packages. Use projects intended for public registry resolution. A repository grant does not supply private registry credentials. A dependency shared with `peerDependencies`, an undeclared dependency or a global transitive override requires manual review.

## Enable isolated resolution

A single compatible exact npm leaf pin with a version 3 lockfile can use an in-memory edit. More complex changes require an operator-provided resolver image. The default `delegation.resolverImage` value is `disabled`.

Build the packaged runner from a reviewed checkout and pre-load it on the Docker daemon used by each API and scheduling host. The build needs public registry access. Run these commands from the Framework root in PowerShell.

```powershell
$runner = 'packages/backend-core/src/modules/delegation/infrastructure/preparation/runner'
docker build --tag gaia-dependency-resolver:local $runner
$env:DELEGATION_RESOLVER_IMAGE = docker image inspect gaia-dependency-resolver:local --format '{{.Id}}'
```

Set `DELEGATION_RESOLVER_IMAGE` on each host to the immutable local image ID or a preloaded repository digest such as `registry.example.com/gaia/resolver@sha256:...`. Tags and implicit pulls are disabled. Start with these YAML settings and keep the API and scheduler in sync.

```yaml
delegation:
  mode: prepare
  resolverImage: ${DELEGATION_RESOLVER_IMAGE:-disabled}
```

The host needs a Docker CLI and access to a dedicated restricted Linux Docker daemon. The worker uses fixed Docker CLI locations. On Windows it uses `C:\Program Files\Docker\Docker\resources\bin\docker.exe`. On other hosts it checks `/usr/bin/docker`, `/usr/local/bin/docker` and `/Applications/Docker.app/Contents/Resources/bin/docker` in order. Keep the executable and its parent directories under administrator control. Use a separate rootless endpoint for hosted services. Do not mount a privileged host Docker socket into the backend. Trust the resolver image and daemon with sanitized manifests and the root lockfile. No GitHub token, repository checkout, host directory or registry credentials are passed into the resolver.

## Verification and limits

1. GAIA verifies the selected GitHub account, repository, default branch commit and each requested Git blob. It rejects symlinks, ambiguous lockfiles, incomplete trees and unsupported sources.
2. GAIA verifies requested package tarball bytes against public npm integrity metadata. It stages dependency-related manifest fields in an isolated container with a read-only root, temporary storage, no external network and no host mounts. Project scripts and repository package manager configuration are excluded. A bounded broker permits anonymous reads from the public npm registry.
3. The selected manager runs twice with lifecycle scripts disabled. The normalized lockfile must be identical on the second pass. GAIA checks each workspace import and the exact locked version. It verifies changed registry archives independently, including new transitive dependencies. Yarn records ZIP checksums separately from npm tarball integrity.
4. GAIA replays both file edits, rechecks the default branch and returns a private diff with a SHA-256 digest. It discards full source files. A separate `apply-patch` operation repeats preparation and requires the exact same diff, the original destination and repository grant, and permission to create the specified new branch. A changed dependency graph requires fresh review.

| Manager in the supplied image | Inputs |
| --- | --- |
| npm 11 | `package-lock.json` versions 2 and 3 |
| Yarn 4 | Modern `yarn.lock` with metadata version 6 or 8 |
| pnpm 10 | `pnpm-lock.yaml` version 9 with an optional `pnpm-workspace.yaml` containing package patterns |

Use regular JSON manifests and one root lockfile. Workspace paths can span up to four segments with a full-segment `*` wildcard. Limits include 64 workspace manifests totaling up to 2 MiB, 64 changed public archives, a 128 KiB diff and a 120-second preparation deadline. The broker caps the manager at 512 requests and 128 MiB. The solver has 768 MiB of memory, 256 MiB of temporary storage and 1.5 CPUs. Split larger changes into smaller reviewed updates.

A successful solve establishes a replayable dependency edit. It does not establish build compatibility, platform-specific installation, lifecycle behavior or deployment success. Run separate build checks against the resulting commit. Private registries, custom package manager plugins, bundled dependencies, file or Git dependencies and nested lockfiles need a different preparation path.

## Reproduce the checks

With the image variable set above, run the integration tests from the repository root. The tests use synthetic GitHub trees, real anonymous npm reads and disposable containers. They do not create Git refs or publish packages.

```powershell
$env:GAIA_TEST_RESOLVER_IMAGE = $env:DELEGATION_RESOLVER_IMAGE
node --import tsx node_modules/mocha/bin/mocha.js --no-config "packages/backend-core/src/modules/delegation/infrastructure/preparation/*.test.ts" --exit
```

If a patch stops before review, check the current default branch, pinned image availability, registry connectivity, workspace membership and peer conflicts. A failed solve produces no branch. Keep the original assignment and propose a new patch if the repository changed.
