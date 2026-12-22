---
title: Run your own containers
---

# Run your own containers

Use this path when your platform starts containers and supplies their environment. Build the stock images below, or provide a compatible application-owned backend such as [gaia-example-app](https://github.com/gaia-framework/gaia-example-app). For a packaged installation with generated keys, a database and storage on one machine, see [Single-host Compose](./self-hosted.md).

## Build and configure the stock images

From the framework checkout root, build the base, backend and React frontend:

```sh
docker build -t gaia-self-hosted-base:local -f docker/Dockerfile.base .
docker build --build-arg BASE_IMAGE=gaia-self-hosted-base:local -t gaia-backend:local -f apps/backend/Dockerfile .
docker build -t gaia-frontend:local -f apps/frontend/Dockerfile .
```

Use the base Compose file at `infra/compose/self-hosted/compose.yaml` as a checklist for runtime settings. Supply the backend secrets, database and Redis addresses, writable data volume, production configuration mount and health check. Give the frontend a backend upstream it can resolve, its public API origin and its server name. The installation's `.env` supplies Compose variables; passing that file alone to a container will not translate them into GAIA settings. Your supervisor owns readiness, restart and backups. To develop from source, follow the [Yarn setup guide](../getting-started/setup.md).

Start the backend after its configured dependencies are ready. Verify `/health/ready`, then open the frontend through its intended origin, sign in and reload. For an application-owned backend, use its image, entrypoint and migrations. [Application-owned backend setup](./run-gaia.md#run-a-backend-that-you-own) · [Authentication setup](./authentication-setup.md)

### Sandboxed browser tools

If you enable Puppeteer on Linux, test Chromium under the same user and
runtime policy that will run browser tools. The [Compose instructions](./self-hosted.md#chromium-sandbox)
include a preflight check. For a Docker-managed backend, add the following
options to the existing `docker run` command before the image name, from
the repository root.

```sh
--cap-drop=ALL \
--security-opt=no-new-privileges \
--security-opt="seccomp=$PWD/infra/compose/self-hosted/puppeteer/seccomp.json" \
--env GAIA_CONFIG_tools_puppeteer_requireSandbox=true
```

Keep the image's non-root user. The profile applies to the whole container.
Test any custom subprocesses before rollout. Enable the tool separately with
`PUPPETEER_TOOL_ENABLED=true` after verifying the sandbox. In a distributed
deployment, apply the policy to each process that runs browser tools.

## Extending GAIA container images

Extend a GAIA image when your deployment needs additional packages or startup
behavior. Use an exact release tag or digest and check the base OS before choosing
package-manager commands.

### Backend

The backend image uses Debian Bookworm, runs as `10001:10001` and starts from
`/app/apps/backend`. Keep its application files and startup command when adding
system packages:

```dockerfile
ARG GAIA_BACKEND_IMAGE
FROM ${GAIA_BACKEND_IMAGE}

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends jq \
    && rm -rf /var/lib/apt/lists/*
USER 10001:10001
```

Build with `--build-arg GAIA_BACKEND_IMAGE=ghcr.io/gaia-framework/backend:<version>`.
Use the image version or digest from the GitHub Release. Docker Hub mirrors the same image as `docker.io/gaiaframework/backend`.
Authenticate to the private registry when required.

Mount deployment configuration and writable data/log directories with permissions
for the application user. Do not put credentials in image layers.

### Reuse the chat and Admin frontends

A backend that registers its own tools, routes or providers can serve the stock chat client. Deploy a compatible chat image directly. To offer the Admin UI, deploy the admin frontend image separately with its own hostname and the same backend. Configure the backend to allow the intended browser origins and sign-in redirects. Restrict access to the Admin site and verify sign-in with an authorized account.

Choose a [published platform version](./container-images.md). The commands below pull from GHCR. To use its Docker Hub mirror, set `GAIA_REGISTRY=docker.io/gaiaframework` in the same shell before running them. Both registries serve the same image digests.

```sh
GAIA_VERSION=1.0.0
docker pull "${GAIA_REGISTRY:-ghcr.io/gaia-framework}/frontend:${GAIA_VERSION:?Set GAIA_VERSION to the release tag}"
docker pull "${GAIA_REGISTRY:-ghcr.io/gaia-framework}/admin-frontend:${GAIA_VERSION}"  # optional
```

For a local installation using the example's Compose launcher, set `GAIA_FRONTEND_IMAGE` to the chat image you pulled and run the launcher. For a container deployment, the following example assumes your backend already runs on the Docker network named by `GAIA_NETWORK` and resolves there as `backend:3001`. It binds both UIs to loopback. Register the chat and Admin browser origins with backend authentication before signing in.

```sh
docker run -d --name gaia-chat --network "${GAIA_NETWORK:?Set GAIA_NETWORK to the backend network}" \
  -p 127.0.0.1:3000:80 -e SERVER_NAME=localhost -e API_URL=http://backend:3001 \
  -e VITE_API_BASE_URL=http://localhost:3000 -e VITE_API_BASE_PATH=/api/v1 \
  -e VITE_GAIA_AUTH_EMAIL_ENABLED=true "${GAIA_REGISTRY:-ghcr.io/gaia-framework}/frontend:${GAIA_VERSION}"

docker run -d --name gaia-admin --network "${GAIA_NETWORK}" \
  -p 127.0.0.1:3102:80 -e SERVER_NAME=localhost -e API_URL=http://backend:3001 \
  -e VITE_API_BASE_URL=http://localhost:3102 -e VITE_API_BASE_PATH=/api/v1 \
  -e VITE_GAIA_AUTH_EMAIL_ENABLED=true "${GAIA_REGISTRY:-ghcr.io/gaia-framework}/admin-frontend:${GAIA_VERSION}"
```

Open chat at `http://localhost:3000` and Admin at `http://localhost:3102`. Enable the sign-in methods your backend actually provides. For deployment on public hostnames, follow the [Admin access and origin example](./mac-cloudflare.md).

Both images listen on port 80. Their startup scripts configure Nginx and generate `/env-config.js`, which the browser reads as `window._env_`. For example, a chat container on the example backend's Docker network could use these runtime settings:

```dotenv
SERVER_NAME=chat.example.com
API_URL=http://backend:3001
VITE_API_BASE_URL=https://chat.example.com
VITE_API_BASE_PATH=/api/v1
```

Here the browser calls its own origin and Nginx proxies API requests to the backend. For a separate public API origin, set `VITE_API_BASE_URL` to that origin and configure backend authentication and CORS accordingly. For Admin, use its own `SERVER_NAME` and the browser API origin appropriate to that deployment. Recreate the container to apply changed settings. Check `/health`, then inspect `/env-config.js` for the intended public values. Only keys listed in each image's runtime template reach the browser. Keep credentials in the backend environment. [Environment variables](../core-concepts/env.md)

Use an available release tag or digest, or a compatible locally built image. A derived Dockerfile makes sense when adding an OS package or changing the web server. Preserve the image's startup script for runtime configuration. To change React components, rebuild the corresponding frontend from source.

## Azure App Service

Point the Linux Web App at the chosen frontend image, route HTTP to container port 80 and set the same runtime variables in App Service application settings. The backend upstream must be reachable from the Web App. For the app on a separate public API origin, use its HTTPS address. The [authentication setup guide](./authentication-setup.md) covers browser origins and callbacks.

App Service can serve the image without an SSH daemon. For diagnostics, the newer App Service exec path supports a shell already present in the running container, such as `/bin/sh`. If your deployment specifically requires legacy Kudu WebSSH, follow Microsoft's custom-image requirements in a deployment-owned image. [Configure a custom container on App Service](https://learn.microsoft.com/en-us/azure/app-service/configure-custom-container?pivots=container-linux#enable-ssh)
