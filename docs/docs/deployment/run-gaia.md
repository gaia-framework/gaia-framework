---
title: Choose how to run GAIA
description: Choose between local Yarn development, running your own containers, single-host Compose and Kubernetes. Each can use the stock backend or an application you own.
---

# Choose how to run GAIA

Choose where your backend will run, then choose whose application code it will run. You can use the stock GAIA backend or ship a backend that registers your own tools, providers and routes. Both can serve the GAIA React frontend.

| How you want to run GAIA | What you operate | Start here |
| --- | --- | --- |
| **1. Develop from source with Yarn** | Run the backend and frontend in separate terminals. Start only the dependencies your configuration uses. With PostgreSQL and Redis, for example, run `docker compose up -d db redis` from the framework root and point the host processes at their published ports. The root `docker-compose.yml` is the development stack. | [Set up the repository and verify the first login](../getting-started/setup.md) |
| **2. Build images and supply your own environment** | Build the backend and frontend Dockerfiles. Your platform supplies runtime configuration, networking, persistent storage, migrations, restarts and the public origin. Keep secrets on the backend. Give the browser frontend its public API URL. | [Image build commands and runtime settings](./overriding-containers.md) |
| **3. Keep an installation on one machine with Compose** | A dedicated recipe runs the frontend, backend, PostgreSQL and Redis. The initializer creates a private installation directory and keys. Docker volumes retain application data. Localhost is a complete deployment. Public access and Admin are optional. | [Install with Compose](./self-hosted.md) → [back up and rehearse restore](./self-hosted-backup.md) → optionally [publish with Cloudflare](./mac-cloudflare.md) or [connect integrations](./self-hosted-integrations.md) |
| **4. Deploy to Kubernetes with Helm** | Use the backend chart with your cluster's values, secrets, storage and ingress. Choose standalone or distributed roles. Deploy the frontend separately. | [Install with Helm](./kubernetes.md) · [Multi-instance operation](./multi-instance.md) · [Argo CD](./argocd.md) |

The native workflow engine uses GAIA’s existing database. To connect a self-hosted Temporal service or Temporal Cloud to any of these deployments, follow the [workflow runtime guide](./workflows.md).

## Provision infrastructure

For Terraform roots that provision Azure App Service, PostgreSQL or AKS, and for Kustomize overlays that deploy GAIA through Argo CD, start with [GAIA Infrastructure](https://github.com/gaia-framework/gaia-infrastructure). Its guides show where to supply your own images, resource names, secrets and environment settings.

## Run a backend that you own

[gaia-example-app](https://github.com/gaia-framework/gaia-example-app) is a standalone backend built from GAIA packages. It owns its entrypoint, registrations, configuration and dependency versions. Choose it if you want to ship application-specific behavior independently of the framework checkout. Use a compatible GAIA frontend or your own client.

- **With Yarn**, run `yarn install --immutable` from the example app checkout. Follow the [example app setup guide](https://github.com/gaia-framework/gaia-example-app/blob/HEAD/docs/setup.md) to build it and configure its database. Start it with `yarn start:proxy` to load the app’s own `.env` and apply pending migrations.
- **With your container platform**, build the app's Dockerfile, inject its backend environment at runtime and run its migration against the same database. Supply your frontend as a separate image.
- **With single-host Compose**, the example app builds its own backend and runs it with the GAIA frontend, PostgreSQL and Redis. Follow the [example app hosting guide](https://github.com/gaia-framework/gaia-example-app/blob/HEAD/docs/self-hosted.md) for its image and package prerequisites.
- **With Helm or Argo CD**, a single combined backend uses your image's startup command. For separate workers, configure the chart's working directory, command and arguments to match your app's compiled entrypoint. The migration and storage preparation Jobs also accept their own startup settings. Deploy the frontend separately. Verify migrations and recover a saved conversation after replacing a backend Pod. [Chart and deployment values](./kubernetes.md) · [Worker layouts and commands](./workers.md)

### Use an existing backend environment for local development

If the example app should use the **same development environment** as a framework checkout, it can read compatible backend variables directly from that checkout's `apps/backend/.env`. From the **example app** directory, after installing and building with Node 24, set the file's absolute path. Confirm the database target and package migration compatibility first, and stop the previous backend if it uses the same port or runs workers against the same queues.

```sh
backend_env=/absolute/path/to/gaia-framework/apps/backend/.env
yarn dotenv --no-expand -e "$backend_env" -- gaia-backend migrate
HOST=127.0.0.1 node --env-file="$backend_env" \
  --import ./build/telemetry/instrumentation.js build/index.js
```

Check `/health/ready` and point the frontend at that origin. The app still loads its own YAML configuration, so review file paths, enabled providers and app-specific settings. For a separate installation, use separate database and storage, stable signing and encryption keys, and credentials appropriate to that installation. The browser receives only public client settings. [Example app setup and migrations](https://github.com/gaia-framework/gaia-example-app/blob/HEAD/docs/setup.md)
