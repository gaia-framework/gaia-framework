---
sidebar_position: 5
---

# Development and testing

Use Node 24, Yarn 4.12.0 and TypeScript 5.9.3 for repository work. SDK packages also
support Node 22 consumers; CI checks them on Node 22 and 24. The devcontainer selects
Node 24 and installs the workspace dependencies, including the pinned compiler.

## Devcontainer

Open the repository in VS Code and run **Dev Containers: Reopen in Container**.
Docker Desktop or another compatible Docker host must be running first. The
container installs dependencies with `yarn install --immutable` and forwards
frontend port 3000, backend port 3001 and admin port 3002.

The image includes native build tools, Python, Git, ffmpeg/ffprobe, yt-dlp, Deno
and the system libraries used by Puppeteer's Chrome download during installation.
Docker runs in the container through the Docker-in-Docker feature. Keep local
configuration and credentials ignored, as described in [setup](./setup.md).

The development browser tools open a headed browser. When no display is attached,
run the backend with the included virtual display:

```sh
xvfb-run --auto-servernum yarn start:backend:proxy
```

PostgreSQL, Redis, LiveKit and runtime/workspace images are separate services;
the devcontainer does not start them or download every runtime image. Enable only
the services required by your configuration. Helm and kubectl are optional tools
for the [Kubernetes workflow](../deployment/kubernetes.md), rather than baseline
requirements for backend/frontend development.

To test from a phone or reach your checkout over HTTPS, follow [Test GAIA over HTTPS with NGINX and ngrok](../core-concepts/nginx.md). The guide serves chat, Admin, the API and WebSockets on one development hostname.

## Test layers

| Layer | Runner and location | Dependencies |
| --- | --- | --- |
| Backend unit tests | Mocha; source and `packages/backend-core/test/unit` | Deterministic fixtures |
| Backend integration | Mocha; `packages/backend-core/test/integration` | Disposable databases, files or sockets; some suites require flags |
| SDK tests | `node:test`; each SDK's `test` directory | Local HTTP and protocol fixtures |
| Packed SDK contracts | `node:test`; `test/integration/sdk-packaging` | Local archives, public dependency installation and TypeScript compilation |
| React tests | Vitest; frontend/admin packages | DOM and API fixtures |
| Acceptance | `packages/backend-core/test/acceptance` | Explicit Docker, cluster, provider or hardware setup |

Keep ordinary tests independent of paid providers and developer credentials. Add a
focused regression at the lowest layer that can prove the contract. Acceptance
covers behavior those tests cannot establish; its setup and evidence limits belong
beside the suite.

## Commands

Run from the repository root:

```sh
yarn build:sdks
yarn test:sdks
yarn workspace @gaia-framework/node-sdk typecheck:tests
yarn workspace @gaia-framework/browser-sdk typecheck:tests
yarn test:packed-sdks
yarn workspace @gaia-framework/backend-core test:unit
yarn workspace @gaia-framework/backend-core test:integration
yarn workspace @gaia-framework/frontend test
yarn workspace @gaia-framework/admin-frontend test
yarn typecheck:tooling
```

`test:packed-sdks` installs built SDK archives in a temporary external project. It
checks strict ESM/CommonJS `NodeNext` consumers, bundler resolution and runtime
exports without workspace links. A local resolution selects the candidate core
archive for both wrappers because its version may already exist in the registry.
Published version ranges remain in the archives.

This supplements examples' `workspace:` dependencies. Keep those links: they catch
source contract changes before publication.

## Runtime and deployment checks

See [runtimes](../core-concepts/runtimes.md) for execution boundaries and the runtime
directory's README for offline image checks and the authenticated Docker Run suite.
The [Helm guide](../deployment/kubernetes.md) distinguishes render validation from
installation in a real cluster. Provider and voice acceptance instructions live
beside their suites in `packages/backend-core/test/acceptance`.

The code-review corpus uses self-contained diffs rather than old repository commits:

```sh
yarn workspace @gaia-framework/backend-core test:code-review-eval
```

Live evaluation is opt-in and has separate credentials and cost limits. Ordinary
regressions do not require the original repository's Git history.
