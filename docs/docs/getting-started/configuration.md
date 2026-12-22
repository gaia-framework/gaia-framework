---
sidebar_position: 4
---

# Configuration

| How you run GAIA | Where to set backend credentials and provider options |
| --- | --- |
| Self-hosted Compose | Edit `~/.gaia/self-hosted/backend.env` (or `backend.env` in your custom installation directory). For a working example, [connect a model for your first chat](./quickstart.md#connect-a-model-for-your-first-chat). |
| From source with Yarn | Edit `apps/backend/.env` and restart the backend. See [local environment setup](./setup.md#4-environment-variables). |

For the repository-root development Compose stack, follow its [separate environment instructions](./quickstart.md#root-development-compose). Browse the [configuration reference](../core-concepts/configuration-reference.mdx) for individual settings.

For Amazon Bedrock chat, see [Bedrock environment variables and local YAML overrides](../core-concepts/llms.md#amazon-bedrock). The guide also lists the AWS permissions needed to discover and invoke models.

Meta uses independent opt-in switches for LLM, images and transcription, sharing `META_API_KEY`.
See [Meta models](../using-gaia/meta-providers.md) for paths, limits and data-handling distinctions.

## Google and Microsoft integrations

Optional account connections provide Gmail, Google Drive, Google Calendar, Outlook, OneDrive and
Outlook Calendar tools. They use separate OAuth clients from GAIA sign-in and are disabled by default.
Follow [Google Workspace setup](../deployment/google-workspace.md) or
[Microsoft setup](../deployment/microsoft-workspace.md) for provider registration, exact environment
variables, YAML mappings, permissions, callbacks and deployment checks. The
[integration reference](../core-concepts/integrations.md#available-services-and-tools) lists supported
operations and tool selection requirements.

The shipped backend loads `apps/backend/config.yaml` from its workspace working directory. File
discovery uses `GAIA_FRAMEWORK_CONFIG_DIR` when set; the environment is selected by `GAIA_ENV`, then
`NODE_ENV`, then `development`. Explicit configuration paths/options take precedence. Discovered
layers merge in this order, with later values overriding earlier ones:

1. `config.yaml`
2. `config.{environment}.yaml`
3. `config.local.yaml`
4. `config.{environment}.local.yaml`

Objects merge; arrays replace earlier arrays. The provider environment variables are interpolated
by the YAML examples, not inferred from their names. `GAIA_CONFIG` and `GAIA_CONFIG_*` overrides
apply after file layers. When using a custom backend-core application or a mounted container
configuration directory, include the provider and tool sections in that application's loaded YAML.
Keep local overrides ignored by Git and inject production secrets through the deployment's secret store.

Configure the browser's exact return URL separately from each provider's backend OAuth callback:

```yaml
frontendAllowedUrls:
  - https://app.example.com/
```

With the shipped YAML, `FRONTEND_ALLOWED_URLS=https://app.example.com/` supplies that value. A React
return such as `https://app.example.com/#settings/integrations` matches the root path above; a deployed
frontend under `/gaia/` needs that exact path in the allowlist. Google/Microsoft web return validation
matches scheme, host, port and path. Native return URIs use the provider's separate `returnUris` list
and must match exactly. Do not use a native return URI as the OAuth client's backend callback.

API and tool-executing worker processes need the same provider configuration and integration
encryption key. Keep an existing `integrations.oauthTokenEncryptionKey`; replacing it makes stored
credentials unreadable without a credential migration. For a new installation, generate 32 random
bytes and store the 64-character hexadecimal value securely. Authentication keys and provider
continuation keys are separate secrets. Approval-enabled Anthropic providers also require
`TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY`, as mapped in `toolApprovals` in the shipped YAML.

The integration tables use GAIA's normal Knex migrations. For an existing checkout, build the backend
and run the migration command against the intended database and configuration before rollout:

```sh
yarn build:backend
yarn workspace @gaia-framework/backend migrate
```

Do not run this command against production merely to validate a local setup. Startup migration mode
`auto` also applies pending migrations; `validate` requires them to be applied first, and `disabled`
does neither. Container and replicated deployments should follow the
[migration deployment guide](../deployment/multi-instance.md#migrations).

Keep each provider's `enabled` flag false until its environment is ready. Then enable only the
intended provider, restart the affected processes and connect a synthetic test account through
Settings → Integrations. Provider registration does not grant users' data access, select tools for
conversations or remove mandatory approval for email sends and calendar writes. Production activation
and Google public-app verification are separate deployment steps.

## Runtime Deployment Profile

Existing installations use `runtime.deploymentMode: standalone` and
`runtime.processRole: combined`. Replicated API and worker processes must opt into the
`distributed` profile, PostgreSQL, Redis, BullMQ, Redis routing and rate limiting, durable user
events, and dedicated worker modes. See [Multi-Instance Backend](../deployment/multi-instance.md)
for service dependencies, readiness checks, migrations and Helm settings.

## Conversation history

Ordinary chats use automatic context management by default. GAIA considers the
saved conversation even when it spans many turns. Personal memory and semantic
search have separate settings. The stock YAML below has the same behavior as
leaving the context block unset. An explicit `auto` in a request also uses this
policy. GAIA estimates text tokens locally with `tiktoken`. If neither the provider
nor the operator supplies a window, GAIA uses a model-specific estimate when
available, then falls back to 32,768 tokens including output.
When the adapter cannot count the request, GAIA can keep the estimated input
and skip provider compaction. Inspect `contextCountingSkips` on the Run.

```yaml
ai:
  llm:
    options:
      execution:
        context:
          mode: auto
          triggerRatio: 0.75
          targetRatio: 0.5
```

GAIA reserves output space first. At 75% of the remaining budget, it asks the
provider adapter to compact toward 50%. Longer inputs and summary requests can
increase costs. Select `disabled` to trim older messages to the input budget
without automatic summaries. See [History and compaction](../core-concepts/long-running-runs.md#history-and-compaction)
for provider requirements, recovery and existing installations.

## Required

### Memory Context And Search

GAIA includes a deterministic durable-memory baseline by default. The shipped backend also enables the memory tool, while framework applications can disable it through their normal tool configuration. Semantic retrieval is asynchronous and degrades to lexical search in `auto` mode:

```yaml
memory:
  context:
    enabled: true
    fullSetMaxRecords: 20
    fullSetMaxCharacters: 8192
    baselineMaxRecords: 8
    baselineMaxCharacters: 4096
  search:
    defaultResults: 8
    maxResults: 20
    semantic:
      mode: auto # auto | required | disabled
      model: openai/text-embedding-3-small
  indexing:
    enabled: true
    hostMode: inline # inline | dedicated-worker
```

Use `semantic.mode: disabled` when an installation has no embedding provider. See [Memory](../core-concepts/memory.md) for the full search, worker, PostgreSQL, and SQLite behavior.

### Embedding profiles and generations

The default knowledge, memory, and Conversation-recall features share the named
`defaultTextRetrieval` profile. A profile fixes the exact provider model, dimension, modality,
metric, query/document transformations, normalization, and version. Changing a feature profile
creates a replacement generation while search remains on the prior active generation.

```env
EMBEDDINGS_DEFAULT_PROFILE=defaultTextRetrieval
KNOWLEDGE_EMBEDDING_PROFILE=defaultTextRetrieval
MEMORY_EMBEDDING_PROFILE=defaultTextRetrieval
CONVERSATION_RECALL_EMBEDDING_PROFILE=defaultTextRetrieval
EMBEDDING_INDEXING_ENABLED=true
EMBEDDING_INDEXING_HOST_MODE=inline
EMBEDDINGS_REQUEST_TIMEOUT_MS=30000
EMBEDDINGS_GENERATION_RETENTION_DAYS=7
EMBEDDINGS_ACTIVATION_SOAK_MS=0
```

Use `dedicated-worker` in distributed deployments and run the combined worker Deployment or
`worker:embedding-indexing`. See [Embeddings](../core-concepts/embeddings.md) for provider catalogs,
API selectors, status, reindex, rollback, and PostgreSQL index reconciliation.

### Database

Use SQLite with a persistent filename for one local API, or PostgreSQL for replicated deployments. See [Database configuration](../core-concepts/database.md) for connection options, migrations and backup guidance.

### Configure Access Mode

The `GAIA_ACCESS_MODE` environment variable controls access behavior of the platform.

- `restricted` (default): Add each user’s sign-in email under **Admin → Allowed Users**, then share the chat URL. The form creates an allowlist entry. It does not send an invitation.
- `open`: Users may sign in without an allowlist entry. User, admin and owner roles still govern what each account can do. The Admin console always requires an admin or owner role.

Any other value stops the backend at startup.

The one-time initial-owner bootstrap automatically adds the owner email to `allowed_users`, so a
fresh restricted installation can sign in without a separate database edit. Later users still
follow the normal allowlist policy. See [manage users and roles](../using-gaia/clients/admin-dashboard.md#grant-access-and-manage-roles).

#### Microsoft Entra Tenant Policy

Microsoft tenant acceptance and GAIA account admission are separate controls. Keep
`MS_ENTRA_ORGANIZATION_TENANT_MODE=single` for one organization, use an explicit `allowlist` for
several trusted organizations, or opt into `any_organization` only with an account-admission review.
None of these modes bypasses `GAIA_ACCESS_MODE` or `allowed_users`. Follow
[Microsoft Entra Authentication And Multitenancy](../deployment/azure/azure-ms-entra.md) before
changing the default.

### Configure The Initial Owner

The self-hosted Compose initializer creates the signing keys and writes the owner credentials to the installation's private `backend.env`. Follow [first sign-in](./first-sign-in.md#find-or-set-the-owner-password) to use the generated password or choose your own before starting the backend.

#### Step 1: Set environment variables

When running from source with Yarn, [generate the signing keys and secrets](./setup.md#5-authentication-and-startup) and set these values in `apps/backend/.env` before the first API start. For other deployments, see [Authentication Setup](../deployment/authentication-setup.md).

```env
INITIAL_OWNER_EMAIL=you@example.com
INITIAL_OWNER_PASSWORD=<strong-unique-password>
GAIA_AUTH_EMAIL_ENABLED=true
```

These credentials create the first owner, verified email identity, restricted-mode allowlist entry,
security event, and permanent `owner_bootstrap` marker in one transaction.
Password bootstrap and offline recovery require email authentication because that identity must be
usable after startup; GAIA fails closed without mutating the database when it is disabled.

#### Step 2: First-run behavior

When you start the backend, a fresh database requires both values. An upgraded database with an
existing owner is sealed without creating another account. Once sealed, bootstrap never reopens,
even if every owner is later removed.

#### Step 3: Remove sensitive credentials

After the first successful sign-in, remove only `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from the file or deployment secrets that supply them. Keep email sign-in enabled while the owner uses it. Restart the Yarn backend, or recreate the self-hosted Compose services with `dc up -d --no-build --wait`, and sign in again. The account persists in the database.

GAIA prevents normal operations from removing the final active owner with a usable primary sign-in
method. If out-of-band work still removes all owner authority, stop the APIs and use the explicit
offline `owner:recover` command. See [Initial Owner Bootstrap](../deployment/owner-bootstrap.md) for
the complete lifecycle, passkey policy, distributed behavior, and recovery procedure.



## Optional

### Puppeteer browser tools

Puppeteer is off by default. Set `PUPPETEER_TOOL_ENABLED=true` only on a backend
that can run Chromium. Each invocation starts with a clean browser context.
Cookies and sign-ins do not carry over between tool calls.

For self-hosted Compose, use the [Chromium sandbox overlay](../deployment/self-hosted.md#chromium-sandbox)
and run its preflight check before enabling the tool. The overlay configures
the existing backend container and requires a sandboxed launch.

On other Linux production hosts that support the Chromium sandbox, set
`tools.puppeteer.requireSandbox: true`. With this setting, browser calls fail
if Chromium cannot start sandboxed. The stock Linux production container
keeps its existing launch mode for compatibility with Docker's default
namespace restrictions. The browser context isolates site data between
calls. It does not provide operating system isolation.

The browser allows public HTTP and HTTPS destinations. If your organization
routes public IP space to internal services, add those networks to your
configuration override. The following addresses are documentation examples.
Replace them with your own IPv4 or IPv6 prefixes.

```yaml
tools:
  puppeteer:
    blockedCidrs:
      - "192.0.2.0/24"
      - "2001:db8:1234::/48"
```

The list can only add restrictions. An empty list keeps the built-in address
checks. These settings apply to Puppeteer and leave other tools unchanged.
Use a network egress policy as an additional deployment boundary.

### Generate images with Black Forest Labs

Set these variables in the backend environment and restart the backend:

```dotenv
BLACKFORESTLABS_PROVIDER_ENABLED=true
BLACKFORESTLABS_API_KEY=<your BFL API key>
IMAGE_GENERATION_DEFAULT_MODEL=bfl/flux-3.1-image
IMAGE_GENERATION_TOOL_ENABLED=true
```

In the web app, open **Settings → Tools**, enable **generate_image**, and ask GAIA to generate an image. The tool uses the configured image model and saves the result to your Library.

To edit saved images with FLUX 3.1, also set `IMAGE_EDITING_ENABLED=true` and `IMAGE_EDITING_TOOL_ENABLED=true` and enable **edit_image** in Settings. Set `IMAGE_EDITING_DEFAULT_MODEL=bfl/flux-3.1-image` to make FLUX the default editor. See [Image editing](../using-gaia/image-editing.md) for the approval flow and reference-image limits.

API clients can select `bfl/flux-3.1-image` on individual generation requests. The model produces one JPEG or PNG and chooses dimensions automatically when you omit `size`. To request an exact size, pass a value such as `1536x1024`. See the [BFL image model guide](https://docs.bfl.ai/flux_3_1/flux31_image_overview).

### Realtime Connected-Device Media

Continuous connected-device video is disabled by default and uses a separate WebRTC media plane.
WebSocket or MQTT remains the authenticated control plane for session leases, start/stop, approvals,
and Device Rules. A deployment must configure LiveKit, private recording staging, and an image-capable
model before enabling vision:

```env
REALTIME_MEDIA_ENABLED=true
REALTIME_MEDIA_PROVIDER=livekit
REALTIME_MEDIA_DEPLOYMENT=self_hosted
REALTIME_MEDIA_API_URL=https://livekit-api.example.com
REALTIME_MEDIA_WEBSOCKET_URL=wss://livekit.example.com
REALTIME_MEDIA_WEBHOOK_PUBLIC_URL=https://gaia.example.com/api/v1/realtime-media/livekit/webhook
REALTIME_MEDIA_API_KEY=<secret>
REALTIME_MEDIA_API_SECRET=<secret>
REALTIME_MEDIA_TEMP_STORAGE_PROVIDER=s3
REALTIME_MEDIA_TEMP_STORAGE_BUCKET=gaia-realtime-media
REALTIME_MEDIA_VISION_ENABLED=false
```

Keep provider and staging secrets in the deployment secret store. Self-hosted production media
services run on dedicated media infrastructure, not inside the GAIA App Service process. See
[Realtime media](../using-gaia/realtime-media.mdx) for the complete schema, ports, local Compose
profile, recording, vision, and security requirements.

### Task continuation encryption

Before starting any API or Run worker, provision
`TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` with a stable 64-character
hexadecimal secret. This applies to every model provider and ordinary chats as well as
delegated tasks. Generate a value once with `gaia utils generate-continuation-key`, save it
in your private environment file or deployment secret store, and provide the same value
to all API and Run worker replicas. Preserve an existing value when upgrading; lost or
replaced keys cannot decrypt saved continuations. The separate voice media worker does
not require this secret. See [upgrade and first-time setup](../core-concepts/long-running-runs.md#upgrade-and-first-time-setup).

### Anthropic And Azure Claude

Enable direct Anthropic with the provider flag and secret already used by GAIA:

```env
ANTHROPIC_LLM_PROVIDER_ENABLED=true
ANTHROPIC_API_KEY=<secret>
TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY=<64-character-hex-secret>
```

This key is also mandatory when an application registers an approval-aware external LLM provider
factory. It encrypts provider-only continuation needed to resume a paused Run. Use one stable value
on every API and Run worker, and resolve or cancel pending Anthropic/external approvals before key
rotation. Generate 32 random bytes and hex-encode them; never commit the result.

GAIA exposes its direct Claude catalog when the provider is enabled; provider account access still
determines which entries can execute. Claude tool requests are built from the selected canonical
GAIA tool schemas and include Anthropic's required `input_schema`.

Azure Claude entries are deployment-driven. Add an Azure model deployment using one of the Claude
templates in the [Azure deployment configuration](../core-concepts/llms.md#azure-foundry-deployments). Set `connection` when using multiple Foundry resources and `deploymentName` to the exact
Foundry deployment name. Templates for Claude Sonnet 5, Opus 5, and Fable 5 describe capability
limits only; they do not provision a model or imply subscription access.

Direct Anthropic and Azure Foundry both support native Messages streaming. A Run with
`providerStreamingEnabled: false` uses the non-streaming request and emits completed reasoning,
tool, and Message lifecycle events without token deltas. `true` or an omitted value uses the native
stream and emits ordered text and visible-reasoning deltas. This is a Run setting rather than a new
environment variable. Provider thinking signatures remain transient and never enter Conversation
history, so changing models between turns remains supported.

When tool approvals are enabled, the continuation encryption key is required if direct Anthropic
or any Azure Claude Messages deployment is enabled. Generate 32 cryptographically random bytes and
encode them as exactly 64 hexadecimal characters. Store the value in the same secret manager used
for provider credentials; do not commit it to configuration files.

```powershell
[Convert]::ToHexString(
  [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
).ToLowerInvariant()
```

```bash
openssl rand -hex 32
```

All API and worker processes that can resume Runs must receive the same stable key. Before rotating
it, approve, reject, or cancel every pending Claude approval. A missing, changed, or incorrect key
causes those checkpoints to fail closed before a gated tool executes.

### Speech Transcription

OpenAI is the default speech-to-text provider. Uploaded recordings are limited to 25 MiB by default:

```env
SPEECH_TO_TEXT_MAX_UPLOAD_BYTES=26214400
```

  Azure Fast Transcription is disabled unless explicitly selected and fully configured:

```env
AZURE_SPEECH_TO_TEXT_ENABLED=true
AZURE_SPEECH_KEY=<secret>
AZURE_SPEECH_REGION=eastus
AZURE_SPEECH_TO_TEXT_REQUEST_TIMEOUT_MS=120000
```

`AZURE_SPEECH_PROVIDER_ENABLED` remains the separate Azure text-to-speech switch. Azure STT uses
the base `default` model for uploaded files; use Realtime providers for live voice and translation.
See [Speech Models](../using-gaia/speech.mdx) for requests, discovery, cancellation, and errors.

### Workspace Executor And Artifact Publication

Workspace execution is disabled by default. A standalone installation may use Docker; distributed
deployments must use a durable enrolled-machine default or Kubernetes pool default. For Task Runs,
enable retained workspace storage. The HTTP callback includes the configured API base path:

```env
WORKSPACE_EXECUTOR_ENABLED=true
WORKSPACE_EXECUTOR_DURABLE_ENABLED=true
WORKSPACE_EXECUTOR_PROVIDER=docker
WORKSPACE_EXECUTOR_JWT_SECRET=<stable-random-secret>
WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL=http://host.docker.internal:3001/api/v1
WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL=ws://host.docker.internal:3001/runner
WORKSPACE_EXECUTOR_TOKEN_GRACE_SECONDS=300

WORKSPACE_ARTIFACT_MAX_FILES=20
WORKSPACE_ARTIFACT_MAX_FILE_BYTES=104857600
WORKSPACE_ARTIFACT_MAX_TOTAL_BYTES=262144000
WORKSPACE_ARTIFACT_UPLOAD_TIMEOUT_MS=120000
WORKSPACE_ARTIFACT_STAGING_RETENTION_MS=86400000
```

Artifact publication also requires durable filesystem or Azure Blob object storage. The
executor works in `/workspace`. For ephemeral workspaces, only files explicitly published from
relative `artifacts/...` paths survive cleanup. Opt-in [durable workspaces](../core-concepts/durable-workspaces.md)
retain unpublished files separately from compute. Python's `/mnt/data` directory is unrelated. See
[Workspace Execution](../core-concepts/workflow-runs.md) for formats, quotas, and recovery behavior.

### One-Shot Runtime Executor

The separate `execute_runtime` tool runs one Node, Python, or Ubuntu script. Docker is intended for
standalone deployments. Distributed deployments that enable this tool use on-demand ACI.
Docker disables runtime networking. On ACI, the operator restricts egress at the subnet.

```env
RUNTIME_EXECUTOR_ENABLED=true
RUNTIME_EXECUTOR_MODE=docker
RUNTIME_EXECUTOR_TIMEOUT_MS=120000
RUNTIME_EXECUTOR_MAX_INPUT_BYTES=1048576
RUNTIME_EXECUTOR_MAX_STDOUT_BYTES=1048576
RUNTIME_EXECUTOR_MAX_STDERR_BYTES=262144
RUNTIME_EXECUTOR_MAX_OUTPUT_FILES=20
RUNTIME_EXECUTOR_MAX_OUTPUT_FILE_BYTES=26214400
RUNTIME_EXECUTOR_MAX_OUTPUT_BYTES=104857600
RUNTIME_EXECUTOR_DOCKER_NETWORK_MODE=none
RUNTIME_EXECUTOR_DOCKER_MEMORY_MB=1024
RUNTIME_EXECUTOR_DOCKER_CPUS=1
RUNTIME_EXECUTOR_DOCKER_PIDS_LIMIT=256
RUNTIME_EXECUTOR_DOCKER_TMPFS_MB=256
RUNTIME_EXECUTOR_DOCKER_NODE_IMAGE=node-runtime:latest
RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE=jupyter-runtime:latest
RUNTIME_EXECUTOR_DOCKER_UBUNTU_IMAGE=ubuntu-runtime:latest
```

For ACI, switch to `RUNTIME_EXECUTOR_MODE=aci`, set `RUNTIME_EXECUTOR_ACI_REGION`,
`RUNTIME_EXECUTOR_ACI_SUBNET_RESOURCE_ID` and all three
`RUNTIME_EXECUTOR_ACI_*_IMAGE` values. The subnet must deny arbitrary outbound internet access while
allowing the required ACR and Storage infrastructure traffic. One-shot Runtimes use `/mnt/data` as
their explicit Media publication boundary. Workspaces do not: they use `/workspace` and explicitly
publish relative `artifacts/...` paths. See [One-Shot Runtimes](../core-concepts/runtimes.md).

### In-memory Run Startup Cleanup

The in-memory run orchestrator keeps active execution state inside the backend process. If that process exits while a run is `queued` or `running`, Gaia cannot safely redispatch the run because tool calls may not be idempotent. By default, startup cleanup marks stale interrupted in-memory runs as `failed` and emits a terminal `run.failed` event for clients.

```yaml
runs:
  inMemory:
    failInterruptedRunsOnStartup:
      enabled: ${RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_ENABLED:-true}
      staleAfterMs: ${RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_STALE_AFTER_MS:-60000}
      batchSize: ${RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_BATCH_SIZE:-100}
```

`staleAfterMs` is the startup grace period. Runs are eligible only when their `updatedAt` is older than `now - staleAfterMs`. Runs paused for tool approval are skipped. This cleanup is disabled automatically when Redis and BullMQ durable run recovery are enabled.

### Sending Emails with Nodemailer

Set `EMAIL_ENABLED=true` and configure the SMTP server’s `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER` and `EMAIL_PASSWORD`. For example, local Mailpit listens on port 1025 without TLS. Use your mail provider’s host, TLS settings and credentials for outbound mail. Keep login and signing secrets in the backend environment.

Email verification requires the backend’s `EMAIL_CONFIRMATION_TOKEN_HMAC_KEY`. Generate and retain a separate key for password resets.

#### HMAC Key for Password Reset

- Generate a HMAC-SHA256 key and set the value in `PASSWORD_RESET_TOKEN_HMAC_KEY`
  - For ex., use `node -e "console.log(require('crypto').randomBytes(64).toString('base64'))"` to generate a key

#### Local Development with Emails

- Run the Mailpit service in `docker-compose.yml`, and access the UI from http://localhost:8025/

### Account Security Hardening

Configure step-up verification for destructive self-service actions and abuse controls for account recovery.

Add the following optional settings under `auth` in `apps/backend/config.yaml` or your environment-specific override:

```yaml
auth:
  selfServiceVerification:
    challengeTtlMinutes: ${SELF_SERVICE_VERIFICATION_CHALLENGE_TTL_MINUTES:-10}
    tokenTtlMinutes: ${SELF_SERVICE_VERIFICATION_TOKEN_TTL_MINUTES:-10}
  accountRecovery:
    recoverRateLimitWindowMinutes: ${ACCOUNT_RECOVERY_RATE_LIMIT_WINDOW_MINUTES:-15}
    recoverRateLimitMaxRequests: ${ACCOUNT_RECOVERY_RATE_LIMIT_MAX_REQUESTS:-10}
    issueRateLimitWindowMinutes: ${ACCOUNT_RECOVERY_ISSUE_RATE_LIMIT_WINDOW_MINUTES:-60}
    issueRateLimitMaxRequests: ${ACCOUNT_RECOVERY_ISSUE_RATE_LIMIT_MAX_REQUESTS:-5}
    resendCooldownMinutes: ${ACCOUNT_RECOVERY_RESEND_COOLDOWN_MINUTES:-15}
    suspiciousFailuresWindowMinutes: ${ACCOUNT_RECOVERY_SUSPICIOUS_FAILURES_WINDOW_MINUTES:-30}
    suspiciousFailuresThreshold: ${ACCOUNT_RECOVERY_SUSPICIOUS_FAILURES_THRESHOLD:-3}
    suspiciousAlertCooldownMinutes: ${ACCOUNT_RECOVERY_SUSPICIOUS_ALERT_COOLDOWN_MINUTES:-240}
```

What these settings do:

- `auth.selfServiceVerification.*` controls the short-lived step-up verification flow for federated-only users before destructive self-service actions.
- `auth.accountRecovery.recoverRateLimit*` throttles repeated recovery attempts.
- `auth.accountRecovery.issueRateLimit*` throttles repeated deletion or recovery-email issuance attempts.
- `auth.accountRecovery.resendCooldownMinutes` prevents repeated recovery-email resends for the same pending-deletion account even when the endpoint is reachable.
- `auth.accountRecovery.suspiciousFailures*` controls when repeated failed recovery attempts become suspicious enough to alert on.

These settings do not change ordinary login behavior. They affect sensitive self-service flows and recovery hardening.

### Admin Credential Assurance

GAIA checks the administrator's session when creating an API key, creating a Bot Service, rotating
its key, or revoking a key. The Create Bot Service dialog previews the installation's requirement
before submission. Removing a Bot Service uses the separate admin user deletion policy.

| Backend environment variable | Default in the shipped configuration | Effect |
| --- | --- | --- |
| `AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL` | `phishing_resistant` | Accepts `phishing_resistant` or `elevated`. The default accepts passkey-grade sign-in or an action-specific passkey verification. With `elevated`, a recent interactive admin sign-in qualifies, including password or Microsoft sign-in. An already sufficiently verified session can proceed. |
| `AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_ALLOW_TOTP` | `false` | Set to `true` to allow session evidence based solely on an authenticator-app code or a backup code to count toward the configured level. The session must still meet that level. Codes cannot satisfy `phishing_resistant`. This setting does not enable TOTP enrollment or add a code prompt to the dialog. |
| `AUTH_ASSURANCE_RECENT_AUTH_MAX_AGE_MINUTES` | `15` | Shared freshness window, in minutes, for treating an interactive session as elevated on the strength of recent sign-in. Choose a positive value for this path. Once it expires, an administrator relying on recent sign-in must verify again. |
| `AUTH_ASSURANCE_ENABLED` | `true` | Enables assurance checks across protected actions. Setting it to `false` removes those checks across the installation. Admin role checks and the prohibition on using an API key to manage credentials still apply. |

**To allow a recent sign-in without enrolling a passkey**, set this in the backend environment and
restart the backend processes with the new configuration. The other variables can keep their defaults.

```dotenv
AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL=elevated
```

For installations that manage the backend YAML directly, the equivalent override is:

```yaml
auth:
  assurance:
    actions:
      adminCredentialManagement:
        requiredLevel: elevated
```

The other YAML keys are `auth.assurance.actions.adminCredentialManagement.allowTotp`,
`auth.assurance.recentAuthMaxAgeMinutes`, and `auth.assurance.enabled`. To restore the passkey
default, set the level to `phishing_resistant` and restart. The credential action accepts no
`baseline` level or API-key exemption. Ordinary Microsoft sign-in supplies interactive sign-in
evidence. GAIA does not treat it as passkey-grade proof.

An admin passkey stays with the administrator. The bot uses its own scoped key, shown once at
creation. See [Bot Service provisioning](../using-gaia/clients/admin-dashboard.md#bot-service-provisioning).

### Discord Connected Account Linking

Discord connected accounts are separate from the Discord bot token. The bot token lets the bot connect to Discord; the OAuth settings below let Account Access complete the Discord authorization callback and create a `user_identities` row for the signed-in GAIA user.

For production, configure these backend environment variables:

```env
DISCORD_CLIENT_ID=your-discord-oauth-application-client-id
DISCORD_CLIENT_SECRET=your-discord-oauth-application-client-secret
DISCORD_CALLBACK_URL=https://api.example.com/v1/auth/discord/callback
API_BASE_URL=https://api.example.com
API_BASE_PATH=/v1
```

The same callback URL must be registered as a redirect URI in the Discord Developer Portal. If `DISCORD_CALLBACK_URL` is omitted, GAIA derives it from `API_BASE_URL`, `API_BASE_PATH`, and `/auth/discord/callback`.

The linked account is considered connected only after the Discord callback succeeds and the backend writes the Discord identity into `user_identities`. The Account Access UI reads connected accounts from `GET /users/me`; bots use a scoped service key with `POST /auth/external-session-exchanges` to resolve the identity and obtain a short-lived delegated user token.

### Optional Cloudflare Turnstile for Public Email-Issuance Routes

GAIA can optionally require Cloudflare Turnstile on the public email-issuance endpoints after repeated requests from the same IP:

- `POST /auth/forgot-password`
- `POST /users/recover/resend`

This feature is optional. The secure baseline still includes generic responses, IP throttling, and per-account resend cooldowns even when Turnstile is disabled.

#### What You Need from Cloudflare

1. Create or use an existing Cloudflare account.
2. Create a Turnstile widget in the Cloudflare dashboard.
3. Copy the widget `site key` and `secret key`.
4. If you want strict hostname validation, note the frontend hostname you registered with the widget.

Cloudflare references:

- https://developers.cloudflare.com/turnstile/get-started/
- https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

#### Backend Configuration

Add the following optional block under `auth` in `apps/backend/config.yaml` or your environment-specific override:

```yaml
auth:
  turnstile:
    enabled: ${TURNSTILE_ENABLED:-false}
    siteKey: ${TURNSTILE_SITE_KEY:-""}
    secretKey: ${TURNSTILE_SECRET_KEY:-""}
    expectedHostname: ${TURNSTILE_EXPECTED_HOSTNAME:-""}
    verifyRemoteIp: ${TURNSTILE_VERIFY_REMOTE_IP:-true}
    timeoutMs: ${TURNSTILE_TIMEOUT_MS:-5000}
    abuseWindowMinutes: ${TURNSTILE_ABUSE_WINDOW_MINUTES:-30}
    forgotPasswordMaxRequestsBeforeChallenge: ${TURNSTILE_FORGOT_PASSWORD_MAX_REQUESTS_BEFORE_CHALLENGE:-3}
    recoveryResendMaxRequestsBeforeChallenge: ${TURNSTILE_RECOVERY_RESEND_MAX_REQUESTS_BEFORE_CHALLENGE:-3}
```

What these settings do:

- `enabled` turns the feature on. When `true`, `siteKey` and `secretKey` are required.
- `expectedHostname` optionally enforces that Cloudflare reports the hostname you expect.
- `verifyRemoteIp` sends the caller IP to Cloudflare during Siteverify.
- `timeoutMs` bounds the backend verification request.
- `abuseWindowMinutes` defines how far back GAIA looks when counting recent public reset or resend attempts from the same IP.
- `forgotPasswordMaxRequestsBeforeChallenge` controls when forgot-password starts requiring Turnstile.
- `recoveryResendMaxRequestsBeforeChallenge` controls when public recovery resend starts requiring Turnstile.

#### Runtime Flow

1. The first few public requests stay frictionless.
2. Once the request count from the same IP crosses the configured threshold, the backend returns `403` with code `turnstile_required`.
3. The frontend renders the Turnstile widget using the `siteKey` returned by the backend.
4. The frontend resubmits the request with the widget token.
5. The backend validates that token server-side against Cloudflare Siteverify before sending any additional email.

The secret key never leaves the backend. The site key is public and safe to send to the browser.

#### Testing Notes

- Cloudflare provides test keys for local and CI validation.
- Production secrets will reject dummy tokens, so use Cloudflare test keys for non-production environments.
- If you enable `expectedHostname`, make sure it matches the hostname configured on the widget for that environment.

### Configure Azure Blob Storage

Azure Blob Storage holds published Media, including files returned by ACI. Enable
it with `BLOB_STORAGE_ENABLED=true` and `BLOB_STORAGE_PROVIDER=azure`. Set
`BLOB_STORAGE_BUCKET_NAME` to the private container name, and supply
`AZURE_STORAGE_CONNECTION_STRING` or the storage account name and key. ACI also
requires the account name and key to mount its separate per-run Azure Files share.
