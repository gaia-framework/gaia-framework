# Maintained operational scripts

Use Node 24. These scripts use erasable TypeScript and local `.ts` imports; they run with native Node type stripping, without `tsx` or a compilation step. `scripts/package.json` establishes ESM. Release-channel and image-revision bootstrap scripts import only Node built-ins and remain runnable before dependency installation. Other scripts still require their existing installed dependencies and external tools.

Provider-free compiler and direct operational tests, from the repository root:

```powershell
yarn node node_modules/typescript/bin/tsc -p scripts/tsconfig.json
yarn node --test scripts/extract-image-revisions.test.ts scripts/resolve-gaia-release-channel.test.ts
```

Bootstrap commands used by CI:

```powershell
node scripts/resolve-gaia-release-channel.ts
node scripts/extract-image-revisions.ts
```

The release resolver reads its existing GitVersion/ref environment variables and writes `GITHUB_OUTPUT`; image extraction reads JSON from standard input. Their tests exercise the actual native Node entry points with no loader hooks.

Packaging, Helm/Kubeconform and Compose validators retain their arguments,
environment variables, isolation and cleanup semantics. Typechecking does not
invoke them. Release packaging and external-tool commands are operational opt-ins.
CLI archive output intentionally remains JavaScript `.mjs`; that generated
distribution format is separate from the TypeScript sources.

This directory owns build, release, development and operational setup commands.
The realtime-media Compose bridge and Windows UDP profile are supported local
media topologies, not disposable voice investigation probes.

## Web container compatibility

After building the three production Dockerfiles, test the actual images with:

```powershell
yarn node scripts/web-containers.acceptance.test.ts <frontend-image> <admin-image> <docs-image>
```

The Docker-only test creates an isolated upstream/network and temporary loopback
ports. It verifies non-root processes, protected static files, built assets,
runtime config, SPA routes, API forwarding and buffering, frontend discovery and
WebSocket upgrades, docs redirects and IPv6 loopback, reload and clean stop/start.
It also checks writable and read-only configuration mounts across restarts. Each image runs
both on the default port 80 and on configurable port 8080 with privileged-port
restrictions, all capabilities dropped and no-new-privileges. It removes only its
own containers, network and temporary files. If Docker's automatic address pool is
full, set `GAIA_WEB_TEST_SUBNET` to an unused local subnet for the test network.
This is transport validation with a synthetic upstream; it does not sign into a
real identity provider or qualify a production deployment.

## Local realtime media setup

Keep these helpers while supporting the documented self-hosted media topologies:

| File | Responsibility |
| --- | --- |
| `realtime-media/prepare-local.ps1` | Generate local service configuration, credentials, certificates and staging settings. |
| `realtime-media/docker-compose.bridge.yml` | Attach the local media services to a Docker bridge network. |
| `realtime-media/docker-compose.windows-host-udp.yml` | Use explicit LiveKit media ports with host-networked Ingress on Windows. |
| `realtime-media/validate-compose.ts` | Validate media image repositories and digest pinning, merged Compose networks, ports and staging configuration without starting services. Image versions and digests are maintained in the Compose files. |
| `lib/resolve-executable.ts` | Locate executable paths for the Compose and Helm validators. |

Setup instructions live in the [realtime-media guide](../docs/docs/using-gaia/realtime-media.mdx).
Changes to the supported profiles should update their documentation and validators
together. Local configuration generation is covered by
[integration tests](../packages/backend-core/test/integration/realtime-media/prepare-local.test.ts).
Set `GAIA_TEST_MEDIA_COMPOSE=1` when running those tests with Docker available to
also render all six topology/storage combinations against the disposable prepared
profile. `GAIA_REALTIME_MEDIA_ENV_FILE` can select an existing prepared env file
for `yarn test:realtime-media-compose`; validation does not recreate credentials
or start containers.
The unused synthetic WHIP publisher was retired; it is not a runtime dependency
or part of the maintained setup.

## Test ownership

Backend testing code belongs in
[`packages/backend-core/test`](../packages/backend-core/test/README.md).
Unit and local integration regressions run through Mocha; provider and
Kubernetes release journeys are opt-in. Their fixtures
and support modules live beside the owning test suites.

`publish-kubernetes-acceptance-image.ps1` publishes an already-built image to
the local acceptance registry; it does not run the Kubernetes test matrix.

The old unified browser/native candidate builder was retired with its campaigns.
Keep historical build identities in engineering records; do not treat them as
current setup instructions. Retain only automation with a reproducible purpose.
