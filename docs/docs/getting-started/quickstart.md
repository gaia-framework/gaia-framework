---
sidebar_position: 1
---

# Quickstart

To try GAIA on your machine, start with the published Linux AMD64 containers below. To change the backend or web app, [develop from source with Yarn](#run-locally-with-yarn). Both paths give you a chat app and an owner account.

## Self-host with Docker Compose

### 1. Initialize GAIA

Install Git, Node.js 24 and Docker with Compose. From Bash or Zsh, run these commands for a new installation. Replace `you@example.com` with the email you’ll use for the owner account.

```sh
git clone --branch main --depth 1 https://github.com/gaia-framework/gaia-framework.git
cd gaia-framework

node infra/compose/self-hosted/init.mts you@example.com
```

The initializer enables email sign-in and writes a randomly generated password to `~/.gaia/self-hosted/backend.env`. Save the `INITIAL_OWNER_PASSWORD` value in your password manager. To choose your own, edit that entry before the first startup. Use at least 12 characters, at most 72 UTF-8 bytes, and no control characters. Email sign-in for the owner works without a mail server.

### 2. Start the published containers

If your checkout uses a restrictive umask such as `077`, [check the two files mounted from the checkout](../deployment/self-hosted.md#restrictive-checkouts) before starting PostgreSQL and Nginx.

The first two commands save the image selection for future starts. The last two load the `dc` Compose shortcut and start the backend, chat web app, PostgreSQL and Redis.

```sh
cp infra/compose/self-hosted/compose.release.yaml ~/.gaia/self-hosted/compose.override.yaml
echo 'GAIA_IMAGE_VERSION=1.0.0' >> ~/.gaia/self-hosted/.env

. ./infra/compose/self-hosted/compose.sh
dc up -d --no-build --wait
```

For subsequent starts, run just the last two commands from the checkout. To build the images yourself, follow [Build from source](../deployment/self-hosted.md#build-from-source).

### 3. Sign in

Open [the chat app at localhost:3000](http://localhost:3000), choose email sign-in and use your owner email and password. Once sign-in succeeds, remove only `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from `backend.env`. Keep email sign-in enabled. GAIA stores the account in the database, so your saved password continues to work. To enable other login methods or recover an existing account, see [First sign-in](./first-sign-in.md).

### Connect a model for your first chat

Choose a provider you have access to. For example, to use OpenAI, add the following to the same private `backend.env` file. Replace the placeholder with your API key and choose a GAIA model ID your provider account can use.

```dotenv
OPENAI_LLM_PROVIDER_ENABLED=true
OPENAI_API_KEY='<your OpenAI API key>'
DEFAULT_MODEL=openai/gpt-6.2-sol
```

Run `dc up -d --no-build --wait` again to apply the environment changes, including removal of the bootstrap credentials. Open a new chat, select your model and send a message. See [Configuration](./configuration.md) for other providers.

## Run locally with Yarn

1. Start with [system requirements and installation](./setup.md#1-system-requirements). You need Node 24 and the locked Yarn dependencies.
2. In [environment configuration](./setup.md#4-environment-variables) and [authentication and startup](./setup.md#5-authentication-and-startup), configure the frontend, a persistent local database and the backend keys. Set `GAIA_AUTH_EMAIL_ENABLED=true`, `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` in `apps/backend/.env` before starting the API.
3. Complete the [startup checks](./setup.md#6-verify-startup). Sign in at `http://localhost:3000`, remove the two `INITIAL_OWNER_*` entries and restart the backend. Sign in again with the same owner.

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
