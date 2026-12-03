# GAIA Framework - Backend

## Project Structure

- `src/start.ts` – backend server entrypoint.
- `src/config/` – app-local bootstrap such as environment loading.
- `src/workers/` – operational worker entrypoints for runs, scheduler, webhooks, maintenance,
  generic embedding generations, memory, Conversation recall, and the combined worker host.

Embedding projection operations are available through `embeddings:status`, `embeddings:reindex`,
`embeddings:rollback`, and `embeddings:indexes reconcile`. They use the configured database
directly and never accept provider secrets as command arguments. See the Embeddings documentation
before changing a production profile.
- `src/commands/` – one-off operational commands such as passkey metadata sync.

The deployable app stays thin on purpose. Backend runtime internals, Knex config, migrations, and shared implementation live in `packages/backend-core`.
Runtime YAML config files for the deployed backend live in this app directory and are parsed by `packages/backend-core` at startup.

## Boot Order Contract

Each executable app entrypoint follows the same startup order:

1. Load app-local environment setup from `src/config/env.ts`.
2. Call `initializeGaiaTelemetry()` from `@gaia-framework/backend-core/instrumentation`.
3. Dynamically import `@gaia-framework/backend-core` and invoke the specific runtime entrypoint.

This ordering preserves OpenTelemetry auto-instrumentation. No app module should directly or transitively import `@gaia-framework/backend-core` before step 2 completes. During graceful shutdown, the backend-core runtime is also responsible for calling `shutdownGaiaTelemetry()` before the process exits so traces and logs can flush.

## Running the Backend

### Prerequisites

1. Add a `.env` file in `apps/backend` following the `.env.example` in the same directory

   - Follow the [local setup guide](../../docs/docs/getting-started/setup.md), including
     authentication keys, database setup and first-owner bootstrap.

2. For local run, install [ffmpeg](https://ffmpeg.org/download.html) on your machine globally

3. For YouTube audio transcription fallback on videos without usable captions, install [yt-dlp](https://github.com/yt-dlp/yt-dlp) globally:

    - Windows: `winget install yt-dlp.yt-dlp` or `choco install yt-dlp`
    - macOS: `brew install yt-dlp`

    Confirm both binaries are available on your PATH with `ffmpeg -version` and `yt-dlp --version`.

### Run locally

1. Open project root in terminal
2. Run `yarn install --immutable` with Node 24 and Yarn 4.12.0
3. Run `yarn build:backend`
4. Run `yarn start:backend:proxy` to load this app's `.env` explicitly

### Run locally with docker compose

1. Open project root in terminal
2. Build and start with by running:

   ```bash
   docker compose up --build
   ```
   - To stop and remove the container, run:
      ```bash
      docker compose down
      ```

### Run locally with docker

Build from the monorepo root:

```sh
docker build -f apps/backend/Dockerfile -t gaia-backend:local .
docker run --env-file apps/backend/.env -p 3001:3001 --rm gaia-backend:local
```

Configure container-reachable database, storage and callback URLs before starting.
Host `localhost` endpoints refer to the container itself. See the deployment guides
for persistent storage, health checks and production image references.

See [here](#advanced-setup--troubleshooting) for troubleshooting tips in case of errors during setup

## Advanced Setup & Troubleshooting

### Offline Owner Password Reset And Recovery

When an existing active owner with a verified local password is locked out and inbox-backed
forgot-password is unavailable, stop every API and worker process and run:

```bash
yarn workspace @gaia-framework/backend owner:reset-password
```

This changes only the existing local password, invalidates active sessions and authorization
tokens, and preserves independent credentials. It is not an HTTP or Admin CLI command.

First-owner creation is a one-time API bootstrap. If a previously sealed installation has no
active, sign-in-capable owner, stop all API processes and run:

```bash
yarn workspace @gaia-framework/backend owner:recover
```

For automation, both commands accept passwords only through `--password-stdin`; passwords are
never accepted as command arguments. Email authentication must be enabled. See the Initial Owner
Bootstrap deployment guide for preconditions, confirmation phrases, deployment procedures, and
post-recovery credential review.

- May need ffmpeg installed on your local machine if not running the docker container and utilizing services/tools with speech or audio
  - **OpenAI Whisper** has a 25mb limit for audio, split .mp3's into ~15min segments
  - `ffmpeg -i audio.mp3 -f segment -segment_time 00:15:00 -c copy audio_%03d.mp3`

- May need yt-dlp installed on your local machine if not running the docker container and transcribing YouTube videos that do not expose usable captions. Docker images include yt-dlp by default.

- For direct HTTPS, set `SSL_KEY_PATH` and `SSL_CERT_PATH` to your private key and
  certificate. Their defaults are `/mnt/tls/tls.key` and `/mnt/tls/tls.crt`.
  A TLS-terminating reverse proxy can instead forward HTTP to a backend with
  `USE_HTTPS=false`; keep public origins and issuer URLs on HTTPS.

- Generate an ES256 access-token key ring and dedicated refresh/CSRF HMAC keys offline with
  `yarn workspace @gaia-framework/backend auth:keys generate --output-dir <private-path>`.
- Import the protected runtime bundle into a secret manager and set a stable deployment-specific
  `JWT_ISSUER`. Never commit the private key or HMAC values.
- For system-browser native sign-in, configure `API_BASE_URL` as the externally reachable canonical API
  and OAuth issuer. `FRONTEND_BASE_URL` may be the full frontend or a dedicated authorization portal,
  but a public portal must not redirect back to a localhost API origin. Native clients discover the
  authorization and token endpoints from `/.well-known/oauth-authorization-server`.
