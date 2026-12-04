---
sidebar_position: 3
sidebar_label: Develop locally with Yarn
---

# Setup

This guide runs the backend and React frontend from the framework checkout. To build an application using GAIA packages, start with [Extend GAIA with your first tool](./extend-gaia.md). Choose a [deployment method](../deployment/run-gaia.md#run-a-backend-that-you-own) when you are ready to host it.

For continuous voice, follow the [GPT-Live guide](../core-concepts/live.md) and its
[deployment checks](../using-gaia/live/live-voice-operations.md#qualification-checklist). Live admissions default off; existing Realtime
providers keep their defaults. Provider credentials remain on the backend.

## 1. System Requirements

Install the following tools:

- **Node.js** v24, matching the workspace engine requirement
- **Yarn 4.12.0**, selected by Corepack or the checked-in Yarn release
- **TypeScript 5.9.3**, installed by Yarn; no global compiler is needed
- **Docker** for the container-based setup or optional services
- **ffmpeg** (required for backend audio processing tools)
- **yt-dlp** (required for YouTube audio fallback when a video has no usable captions)

### Install ffmpeg

Install [FFmpeg for your platform](https://ffmpeg.org/download.html) when using audio or video tools outside Docker.

Confirm it is available on your PATH:

```bash
ffmpeg -version
```

### Install yt-dlp

Docker images include `yt-dlp` by default. Install it globally only when running the backend directly on your local machine and using YouTube transcription for videos that do not expose usable captions.

Windows:

```powershell
winget install yt-dlp.yt-dlp
```

or, if you use Chocolatey:

```powershell
choco install yt-dlp
```

macOS:

```bash
brew install yt-dlp
```

Confirm it is available on your PATH:

```bash
yt-dlp --version
```

## 2. Clone Repository

Clone the GAIA Framework repository and navigate into the project directory:

```bash
git clone https://github.com/gaia-framework/gaia-framework.git
cd gaia-framework
```

## 3. Install Project Dependencies

### Install Node.js and Yarn

Install Node 24 for your operating system, matching the checkout’s `.nvmrc`. From the repository root, enable Corepack and check that Yarn prints `4.12.0`.

```bash
corepack enable
yarn --version
```

If Corepack is unavailable, run `node .yarn/releases/yarn-4.12.0.cjs --version`. Use `node .yarn/releases/yarn-4.12.0.cjs` in place of `yarn` for the remaining commands.

Install the workspace dependencies from the same directory.

```bash
yarn install --immutable
```

This installs `packages/*`, `apps/*` and `examples/*`. Yarn links the local workspaces and
downloads registry dependencies anonymously. A fresh clone needs no npm token.

## 4. Environment Variables

Copy `apps/backend/.env.example` to `apps/backend/.env` and the frontend's example to
`apps/frontend/.env`. Keep them local. Backend YAML defines environment-variable
mapping; `config.local.yaml` supplies ignored overrides.

For loopback development, set these backend values alongside the required auth secrets:

```dotenv
NODE_ENV=development
PORT=3001
USE_HTTPS=false
API_BASE_URL=http://localhost:3001
PUBLIC_API_BASE_URL=http://localhost:3001/api/v1
JWT_ISSUER=http://localhost:3001
FRONTEND_BASE_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000
FRONTEND_ALLOWED_URLS=http://localhost:3000
AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY=http://localhost:3000
WEBAUTHN_RP_ID=localhost
WEBAUTHN_ORIGIN_PRIMARY=http://localhost:3000
DATABASE_TYPE=sqlite
SQLITE_FILENAME=./gaia.local.sqlite
DATABASE_MIGRATIONS_MODE=auto
REDIS_ENABLED=false
QUEUE_PROVIDER=memory
GAIA_ROUTING_PROVIDER=local
GAIA_RATE_LIMIT_PROVIDER=memory
GAIA_DEPLOYMENT_MODE=standalone
GAIA_PROCESS_ROLE=combined
GAIA_ACCESS_MODE=restricted
RUNTIME_EXECUTOR_ENABLED=false
```

Configure a supported model provider before sending model requests. Provider keys
belong only in the backend. See [configuration](./configuration.md) for providers,
PostgreSQL and object storage. In the frontend `.env`, set:

```dotenv
VITE_API_BASE_URL=http://localhost:3001
VITE_GAIA_AUTH_EMAIL_ENABLED=true
```

The frontend appends `VITE_API_BASE_PATH` (default `/api/v1`) to this origin;
do not include that prefix in `VITE_API_BASE_URL`.

Use `localhost` consistently for browser origins and callbacks. Public deployments
and tunnels require HTTPS and their own origin settings.

## 5. Authentication and startup

Build the backend and generate its ES256 signing keys and refresh/CSRF secrets:

```sh
yarn build:backend
yarn workspace @gaia-framework/backend auth:keys generate --output-dir "$HOME/.gaia/local-auth-keys"
```

If the backend build exits with `JavaScript heap out of memory` and your machine has enough RAM,
retry it with an 8 GiB Node heap. In Bash or zsh, run `NODE_OPTIONS=--max-old-space-size=8192 yarn build:backend`.
In PowerShell, set `$env:NODE_OPTIONS = '--max-old-space-size=8192'` in the build terminal and rerun `yarn build:backend`.
Once the build succeeds, run the key generator command above.

Use a new private directory outside the repository. Copy the five settings from the generated
`auth-runtime-secrets.json` into `apps/backend/.env`, preserving the public key map as JSON
on one line. See [Authentication Setup](../deployment/authentication-setup.md#2-generate-authorization-secrets)
for the generated files. Set the following in the same backend file before its first start:

```dotenv
EMAIL_CONFIRMATION_TOKEN_HMAC_KEY=<independent-high-entropy-secret>
TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY=<64-hexadecimal-characters>
GAIA_AUTH_EMAIL_ENABLED=true
INITIAL_OWNER_EMAIL=owner@example.com
INITIAL_OWNER_PASSWORD=<strong-unique-password>
```

Generate the email confirmation key and continuation key independently. Run the following command
twice in a private terminal and use one output for each setting. Keep these keys across restarts.
Choose a unique owner password of at least 12 characters and at most 72 UTF-8 bytes.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The continuation key protects saved run state, including runs paused for a tool approval.
See [long-running runs](../core-concepts/long-running-runs.md#backend-policy) for rotation.

In one terminal at the repository root:

```sh
yarn start:backend:proxy
```

This loads `apps/backend/.env`. With the settings above, GAIA applies the database migrations
and creates the first owner in the local SQLite file. In a second terminal:

```sh
yarn build:frontend
yarn start:frontend
```

Open `http://localhost:3000` and sign in as the owner. After the first successful login, remove
only `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from `apps/backend/.env`. Restart the backend
with the same command, then sign out and back in to verify the stored account. Keep email sign-in enabled
while the owner uses it. See [Initial Owner Bootstrap](../deployment/owner-bootstrap.md).

To manage other users, run the [Admin frontend](../using-gaia/clients/admin-dashboard.md) on port `3002`. Include both the chat and Admin origins in the backend's CORS and browser-client settings. See the [Admin app README](https://github.com/gaia-framework/gaia-framework/tree/main/apps/admin-frontend#local-development) for the local environment and origin settings. Then run `yarn build:admin-frontend` and `yarn start:admin-frontend` and sign in as the owner. In restricted mode, add users’ sign-in addresses in **Allowed Users** before sharing the chat URL.

## 6. Verify startup

```sh
curl --fail http://localhost:3001/health/live
curl --fail http://localhost:3001/health/ready
curl --fail http://localhost:3000/
```

Liveness proves that the process responds. Readiness checks configured dependencies;
a `503` identifies a missing dependency. Enabling runtime execution requires its
configured images before readiness can pass. To test the provider as well, configure a model and send a short message from chat. See [development and testing](./development.md) for the project test commands.
