---
sidebar_position: 3
---

# Quickstart

Use the self-hosted Compose stack to run GAIA on your machine, or use Yarn to develop from source. Each path sets up a backend, the chat web app and the first owner account.

For a stock installation on Linux AMD64, you can [run the published containers](../deployment/self-hosted.md#run-from-a-copy-with-prebuilt-images). If you already started the service, [find the owner password and choose your login methods](./first-sign-in.md).

## Run locally with Yarn

1. Start with [system requirements and installation](./setup.md#1-system-requirements). You need Node 24 and the locked Yarn dependencies.
2. In [environment configuration](./setup.md#4-environment-variables) and [authentication and startup](./setup.md#5-authentication-and-startup), configure the frontend, a persistent local database and the backend keys. Set `GAIA_AUTH_EMAIL_ENABLED=true`, `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` in `apps/backend/.env` before starting the API.
3. Complete the [startup checks](./setup.md#6-verify-startup). Sign in at `http://localhost:3000`, remove the two `INITIAL_OWNER_*` entries and restart the backend. Sign in again with the same owner.

## Self-host with Docker Compose

1. Follow [Self-host GAIA – First start](../deployment/self-hosted.md#first-start) from a dedicated checkout. Run the initializer with your email. It enables email sign-in and generates your owner password and server keys.
2. Build and start the stack using the commands there. Check the services with `dc ps` and sign in at `http://localhost:3000` using the password from the installation's private `backend.env`.
3. Save that password in your password manager. Remove only `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from `backend.env`, run `dc up -d --wait` and verify you can sign in again.

Keep email sign-in enabled while the owner relies on it. The database records the owner on first startup. See [Initial Owner Bootstrap](../deployment/owner-bootstrap.md) for password requirements and recovery, and [Configuration](./configuration.md) to connect a model for your first chat.

## Root development Compose

The repository's `docker-compose.yml` adds services such as Azurite and Mailpit for framework development. For an always-on personal installation, use the self-hosted recipe above.

1. From a fresh checkout, copy the backend and frontend `.env.example` files to `.env` in their respective app directories. Apply the [loopback settings](./setup.md#4-environment-variables). Compose supplies PostgreSQL and its connection settings. With Node 24, generate the signing keys in a new private directory outside the checkout:

   ```sh
   node apps/backend/src/commands/auth-keys.ts generate --output-dir "$HOME/.gaia/compose-auth-keys"
   ```

   Copy the five generated settings to `apps/backend/.env` and generate its independent email confirmation and continuation keys as described in [Authentication and startup](./setup.md#5-authentication-and-startup).
2. Keep `GAIA_AUTH_EMAIL_ENABLED=true` in `apps/backend/.env`. Set the following two entries in the **repository-root** `.env`, replacing the placeholders. Compose reads the owner credentials from that file or the shell and passes them to the backend. Leave the two unprefixed owner entries in `apps/backend/.env` blank on this path.

   ```dotenv
   GAIA_COMPOSE_INITIAL_OWNER_EMAIL=you@example.com
   GAIA_COMPOSE_INITIAL_OWNER_PASSWORD='<your strong unique password>'
   ```

3. In `apps/frontend/.env`, set the browser's API origin and the Nginx upstream inside the Compose network.

   ```dotenv
   VITE_API_BASE_URL=http://localhost:3001
   VITE_GAIA_AUTH_EMAIL_ENABLED=true
   SERVER_NAME=localhost
   API_URL=http://backend:3001
   ```

4. From the repository root, build the shared base image locally and start the stack.

   ```sh
   docker build -t gaiaframework/base:latest -f docker/Dockerfile.base .
   docker compose config --quiet
   docker compose up -d --build
   ```

5. Wait for `http://localhost:3001/health/ready` to return HTTP 200, then sign in at `http://localhost:3000`. Remove the two `GAIA_COMPOSE_INITIAL_OWNER_*` values from the root file or shell and run `docker compose up -d backend` to apply the change. Sign out and sign in again using the same password. Keep the database volume when stopping the stack with `docker compose down`.

## Choose a connected-device runtime

Connected devices are optional. When GAIA should operate a machine or hardware, choose the runtime by
the capability being controlled:

| Goal | Start here |
| --- | --- |
| Linux files, shell, OS inspection, screenshots, mouse, or keyboard | [Linux computer agent](../using-gaia/linux-agent.mdx) |
| Raspberry Pi GPIO, camera, sensors, lights, or servos | [Official device runtimes](../using-gaia/device-runtimes.mdx#runtime-packages) |
| A custom board, robot, gateway, or protocol | [Custom device runtimes](../using-gaia/custom-device-runtimes.mdx) |

A Raspberry Pi can run the Linux computer agent, a Pi hardware runtime, or both as separately enrolled
devices. Use Linux when controlling the operating system; use Pi hardware when controlling peripherals.

## Connect a native app

Once your GAIA website is reachable over HTTPS and the operator has enabled your platform, enter its address in the [Android](https://github.com/gaia-framework/gaia-android), [iOS](https://github.com/gaia-framework/gaia-ios) or [Windows](https://github.com/gaia-framework/gaia-windows) app. See [Native app server discovery](../deployment/native-server-discovery.md) for the connection steps and operator settings.
