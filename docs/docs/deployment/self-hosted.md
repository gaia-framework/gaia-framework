---
title: Self-host GAIA with Docker Compose
---

# Self-host GAIA with Docker Compose

For a new installation using the published Linux AMD64 images, follow the [Docker Compose quickstart](../getting-started/quickstart.md#self-host-with-docker-compose). It walks you through startup, owner sign-in and your first chat.

Run one GAIA installation on a Linux host or a Mac with a Linux container engine. React and the API share one browser origin. Nginx is the only service with a published port, bound to loopback. One combined backend runs the API and workers. PostgreSQL 18 with pgvector, Redis and uploaded originals use separate Docker volumes. Keep this installation to one backend replica. For separate API and worker replicas see [multi-instance deployment](./multi-instance.md).

This is the single-host Compose path in [Choose how to run GAIA](./run-gaia.md). Once the local installation works, [back up and test a restore](./self-hosted-backup.md). Continue to the [Cloudflare guide](./mac-cloudflare.md) if you want public access.

## First start

Use the [standalone recipe](#run-from-a-copy-with-prebuilt-images) if you have only the Compose files. To run the backend and web app in development terminals, follow [Develop from source with Yarn](../getting-started/setup.md).

### Restrictive checkouts

The images set their own permissions for packaged application files. Compose also mounts two public files directly from the checkout. A restrictive umask such as `077` can leave those files readable only by your host account. On systems that preserve Linux file ownership, PostgreSQL and Nginx need read access **before the first start**. If you use a restrictive umask, run this from the repository root and repeat it when Git replaces either file.

```sh
chmod a+r infra/compose/self-hosted/initialize-db.sql infra/compose/self-hosted/backend-upstream.conf
```

For a standalone copy, run the command on the same two filenames in the recipe directory. Keep the installation directory, environment files and keys private.

### Build from source

To build your own container images, install Git, Node.js 24 and Docker with the Compose plugin. Check out the revision you want to run and allow enough free disk and memory for a backend build. From the checkout root, in Bash or Zsh:

```sh
node infra/compose/self-hosted/init.mts you@example.com
. ./infra/compose/self-hosted/compose.sh
docker build -t gaia-self-hosted-base:local -f docker/Dockerfile.base .
dc config --quiet
dc build backend
dc build frontend
dc up -d --wait
dc ps
```

Building the two applications sequentially reduces peak resource usage. The build uses the checked-out Dockerfiles and public dependencies. It requires network access for the initial downloads. The database and Redis image digests are in the recipe.

Open **http://localhost:3000**. Sign in with the email you supplied and the generated `INITIAL_OWNER_PASSWORD` in the private `backend.env`. Save the password in your password manager. After confirming login, remove both `INITIAL_OWNER_*` lines and run `dc up -d --wait`. The database records completion of [owner bootstrap](./owner-bootstrap.md).

For a local CLI profile, use the same published web port:

```sh
gaia --profile self-hosted config set --api-url http://localhost:3000/api/v1
gaia --profile self-hosted auth login
```

A fresh setup publishes its settings together. If initialization stops before the host directory appears, rerun it. An older interrupted first install may contain `backend.env` without `.env`. **Only if its database volumes have never been initialized**, run `node infra/compose/self-hosted/init.mts --resume /path/to/host` from the repo root. This keeps the existing keys and configuration and creates the missing database passwords. For a previously running installation, restore its original `.env` from backup.

If you used the `v1.0.0` initializer with a restrictive umask and the backend reports `EACCES` reading `config.production.local.yaml`, check the file in your private install directory. For the freshly generated file containing only `{}`, run `chmod 644 "$gaia_dir/config.production.local.yaml"`, then start the stack again. Keep the installation directory and both env files private. If you customized the YAML, move secrets to `backend.env` before granting the container read access.

## Configuration and providers

| Location | Purpose |
| --- | --- |
| `infra/compose/self-hosted/` in the checkout | Reusable recipe, initialization script and public defaults. |
| `~/.gaia/self-hosted/.env` | Compose settings, including the published image version, installation directory, origins, port and database credentials. |
| `~/.gaia/self-hosted/backend.env` | GAIA signing and encryption keys, initial owner and backend-only provider settings. |
| `~/.gaia/self-hosted/config.production.local.yaml` | Read-only mount over the backend's production YAML override. Use it for structured settings and keep secrets in the env file. |
| `~/.gaia/self-hosted/compose.override.yaml` | Optional Docker services, volumes and container settings for this installation. |
| Docker volumes | PostgreSQL data, Redis persistence and GAIA filesystem blobs. |

The user and admin CLI profiles live alongside the server under `~/.gaia/cli/` and `~/.gaia/admin-cli/`. Device credentials stay in `~/.gaia/device-runtimes/`. A checkout can still supply its own [project MCP configuration](../core-concepts/mcp.md) in a repository-relative `.gaia/mcp.yml`.

The initializer accepts an optional second argument for a different **new** private directory. Set `gaia_dir` to that directory before sourcing `compose.sh`. The initializer refuses to replace an existing installation. The `dc` shortcut reads the installation's `.env` and includes its Compose override whenever the file exists. Treat both env files and backups as secrets. `dc config --quiet` checks the merged configuration without printing values.

Configure at least one model for chat. For example, in `backend.env` set `OPENAI_LLM_PROVIDER_ENABLED=true`, `OPENAI_API_KEY` and `DEFAULT_MODEL` to an available catalog ID such as `openai/gpt-6.2-sol`. To index Knowledge using the default text embedding profile, also set `OPENAI_EMBEDDINGS_PROVIDER_ENABLED=true` with access to its embedding model. Recreate the backend with `dc up -d --wait` after changing environment settings. See [GAIA configuration](../getting-started/configuration.md) for other providers.

The frontend resolves the backend service name through Docker DNS so a replacement backend can receive requests and WebSocket sessions at its new container address. Redis is available for caching. The combined backend uses the standalone queue and routing defaults. Original uploads are stored locally in the backend data volume and survive container replacement. Neo4j, MQTT, sandbox execution and voice media infrastructure require their own services and credentials when enabled.

## Using your own container runtime

If your platform already manages containers, follow [Run your own containers](./overriding-containers.md). Application developers can use the same four-service recipe with their own backend. The stock checkout adds `compose.source.yaml` through `dc` when building from source.

### Run from a copy with prebuilt images

Copy the entire `infra/compose/self-hosted/` directory, including hidden files such as `.env.example`. The folder contains the runtime Compose files, initializer, license, database setup, Nginx configuration and optional service files. You can give the copy any name. Keep credentials and host overrides in a separate private directory.

Install Node.js 24 and Docker with the Compose plugin. From the copied recipe directory, initialize a new installation with your owner email. Save the generated password from `~/.gaia/self-hosted/backend.env`, or set your own there before starting GAIA.

```sh
node ./init.mts you@example.com
```

For a new installation, enable the [release images](./container-images.md) and save the version once. If you already customized `compose.override.yaml`, merge the release file’s backend and frontend settings into your existing override before starting the stack.

```sh
if [ ! -e ~/.gaia/self-hosted/compose.override.yaml ]; then
  cp ./compose.release.yaml ~/.gaia/self-hosted/compose.override.yaml
fi
grep -q '^GAIA_IMAGE_VERSION=' ~/.gaia/self-hosted/.env || echo 'GAIA_IMAGE_VERSION=1.0.0' >> ~/.gaia/self-hosted/.env

. ./compose.sh
dc up -d --no-build --wait
```

Open [the chat app at localhost:3000](http://localhost:3000) and [sign in as the initial owner](../getting-started/first-sign-in.md). For later starts, return to the same recipe directory and run the last two commands. Compose reads the saved image version and downloads any missing images. To pull from Docker Hub, set `GAIA_REGISTRY=docker.io/gaiaframework` in the installation's private `.env`.

For a custom backend, set `GAIA_BACKEND_CONFIG_TARGET` to the config path inside its image (for example, `/app/config.production.local.yaml`). It must listen on port 3001 and support the GAIA API and readiness endpoint. If the app runs migrations separately, start `db` and `redis`, run its migration command, then start the full stack. Give concurrent installations distinct project names, private directories and loopback ports.

## Chromium sandbox

Puppeteer is optional. If you use [browser tools](../core-concepts/tools.md#puppeteer),
you can run sandboxed Chromium inside the existing backend container. Use a
backend image that supports `tools.puppeteer.requireSandbox` and a Linux Docker
host that permits unprivileged user namespaces. Images through `1.16.0`
ignore this setting. Use the backend and recipe from the same supported release
or build both from this checkout. The overlay applies to the
entire backend container, including its workers and media processes. It leaves
the frontend, database and Redis unchanged.

1. In your private `compose.override.yaml`, add the following `extends` to
   the existing `services.backend` entry. Keep your image selection and other
   settings. Compose resolves the path from the base recipe directory.

   ```yaml
   services:
     backend:
       extends:
         file: ./addons/puppeteer.yaml
         service: backend
   ```

2. Check the host before switching on the tool. From the checkout root, with
   the [Compose helper](#build-from-source) loaded, run the following commands.
   For a standalone recipe copy, use `puppeteer/check-sandbox.mjs` as the input
   path instead. The backend image must already be built or available locally.

   ```sh
   dc config --quiet
   dc run --rm -T --no-deps backend node --input-type=module < infra/compose/self-hosted/puppeteer/check-sandbox.mjs
   ```

   The check verifies that the installed backend recognizes the setting, then
   launches a temporary browser and verifies that Chromium reports
   PID namespaces, network namespaces and its seccomp-BPF sandbox as active.
   If the check fails, leave the tool disabled and check host support for user
   namespaces. Avoid privileged containers or disabling Docker's syscall filter.
   A required sandbox that fails to start can surface as a browser launch or
   target-closed error. GAIA does not retry with sandboxing disabled.

3. After the check passes, set `PUPPETEER_TOOL_ENABLED=true` in your private
   `backend.env`. Run `dc up -d --wait`, then `dc ps`. Verify a browser tool
   can open a public page. Backend health alone does not exercise Chromium.

The overlay drops Linux capabilities, prevents privilege gains and supplies
a Docker seccomp profile with five additional rules for Chromium. Keep the entire `puppeteer/`
folder when updating a copied recipe. To return to the original deployment,
disable the tool in `backend.env`, remove the overlay's `extends` and run
`dc up -d --wait` again.

## Optional services

For WebSocket devices, LAN MQTT, standard GAIA bots and managed or self-hosted LiveKit, see [Devices, bots and live media](./self-hosted-integrations.md).

If you already run a service, configure its reachable address and credentials in the backend settings. To run it alongside GAIA, add it to `compose.override.yaml` in your private installation directory. For bind mounts from that directory, use `${GAIA_HOST_DIR}/filename`. Compose resolves relative paths against the base recipe in the checkout.

For example, to enable GAIA's knowledge graph with a private Neo4j instance, add `NEO4J_PASSWORD` with a strong generated password to the installation's `.env`. Merge the following services and volume into `compose.override.yaml` beside it, keeping your image selections and other settings.

```yaml
services:
  neo4j:
    image: neo4j:5.26.29
    restart: unless-stopped
    environment:
      NEO4J_AUTH: "neo4j/${NEO4J_PASSWORD:?Set NEO4J_PASSWORD in the private .env}"
    volumes:
      - neo4j-data:/data
    healthcheck:
      test: ["CMD", "wget", "-q", "--spider", "http://127.0.0.1:7474/"]
      interval: 10s
      timeout: 5s
      retries: 12
  backend:
    depends_on:
      neo4j:
        condition: service_healthy
    environment:
      ENABLE_KNOWLEDGE_GRAPH: "true"
      NEO4J_URI: bolt://neo4j:7687
      NEO4J_USERNAME: neo4j
      NEO4J_PASSWORD: ${NEO4J_PASSWORD}
volumes:
  neo4j-data:
```

Run `dc config --quiet`, then `dc up -d --wait`. Check `dc ps` for Neo4j. The backend reaches it on the private Compose network. Include its data volume in your [backup and restore procedure](./self-hosted-backup.md).

## Remote clients and the Mac mini

To run the web app at `example.com`, the API at `api.example.com`, and an owner-only Admin site at `admin.example.com`, follow [Self-host GAIA on a Mac with Cloudflare Tunnel and Zero Trust](./mac-cloudflare.md).

Start with localhost. For remote clients, use a TLS reverse proxy or a tunnel on the host forwarding to `http://127.0.0.1:3000`. For the simplest web setup, use one public host for both origins. In the private `.env`, set `GAIA_WEB_HOST` to that hostname and both `GAIA_WEB_ORIGIN` and `GAIA_API_ORIGIN` to its full HTTPS origin. Keep `GAIA_WEB_PORT` as the loopback listener. For a different local port adjust the port and both localhost origins together. Recreate the services. Check native-client discovery, the configured client IDs, redirect/association URLs, OAuth login and WebSocket routing with your actual domain before switching clients. See [authentication setup](./authentication-setup.md) and [Android configuration](./android-client.md). For separate chat and API hostnames, set `GAIA_WEB_HOST` and `GAIA_WEB_ORIGIN` to the chat hostname and its HTTPS origin, and `GAIA_API_ORIGIN` to the HTTPS API origin. Route the chat hostname to the loopback frontend. For a tunnel connector running directly on the host, the following private override makes the backend available at a separate loopback origin. Route the API hostname there with the original path, including discovery and WebSocket requests.

```yaml
services:
  backend:
    ports:
      - "127.0.0.1:3101:3001"
```

Passkeys default to the web hostname. If your relying party uses a trusted parent domain across clients, set `GAIA_WEBAUTHN_RP_ID` to that domain in the installation's private `.env`, keep the exact allowed origin, and verify native association files. Decide this before registering passkeys. The relying party ID is part of the credential's scope.

The frontend Nginx access log records signed Media Library downloads as `/media/content/[redacted]` with their HTTP status and byte count. If you add a proxy or tunnel that logs requests, configure its access logs to redact signed media paths and omit query strings and referrers that may contain those links.

On macOS with Docker Desktop, enable **Start Docker Desktop when you sign in to your computer** and keep the Mac awake while serving. Running containers use `restart: unless-stopped` and resume when the engine starts. With FileVault enabled, plan for someone to unlock the Mac and sign in after a reboot. To check recovery, sign in, open GAIA and download a known file before manually starting Docker or running `dc up`.

## Maintenance

From the checkout root, run `. ./infra/compose/self-hosted/compose.sh` in each new shell. Use `dc ps` to check service health, `dc logs --tail 100 backend` to read startup logs, `dc stop` to pause GAIA and `dc up -d --wait` to resume.

Before upgrading, [back up your installation](./self-hosted-backup.md).

- **Published images (Quickstart).** In `~/.gaia/self-hosted/.env`, change the existing `GAIA_IMAGE_VERSION` to the new release version (without the `v` prefix). Run `dc up -d --no-build --wait` to pull any missing images and wait for the services to become healthy.
- **Images built from source.** Check out the new release, repeat the three image builds in [Build from source](#build-from-source), then run `dc up -d --wait`.

For a PostgreSQL major version change, follow the [database upgrade guide](./postgresql.md).

### Measure host resources

From the checkout, run `dc stats --no-stream` for a snapshot of CPU and memory per GAIA container. Run `dc stats` during a typical chat, file upload or embedding job to see how demand changes. Docker reports CPU relative to one logical core (100% is one core). On macOS, Activity Monitor shows the Docker Linux VM and the separate `cloudflared` process. The VM includes the containers it hosts, so adding both figures would double-count their memory. A model server running outside this Compose project has its own resource use.

Use `docker system df` to distinguish image storage, volumes and build cache. Its totals cover the whole Docker engine. PostgreSQL data, uploaded files and optional models grow with use; a fresh installation's volume sizes are only a starting point.

## Optional: Moving an existing installation

If you want to keep existing GAIA data, leave the original host serving while you rehearse the move on an isolated host. Restore the database, original files, auth and encryption keys, and external-service settings **before starting the backend against the restored data**. For an existing Compose installation, follow [Back up and restore](./self-hosted-backup.md).

If uploads already live in Azure Blob, you can keep using that container with its existing access settings and signing key. To switch to filesystem storage, migrate the original files separately. Before switching traffic, sign in with an existing account, open a known conversation, download a previously uploaded file, stream a reply and verify a scheduled task.
