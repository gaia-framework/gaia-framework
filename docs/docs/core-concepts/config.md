# Gaia Framework Configuration

The backend loads layered YAML files, substitutes environment variables and validates the result at startup. Use local overlays for development and deployment-owned configuration for containers.

## Configuration reference

Search the [backend configuration reference](./configuration-reference.mdx) for every built-in schema path, its core default, conditional requirements and the value supplied by the stock backend.

- Browse the [stock backend configuration](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/backend/config.yaml) for a full working example, including environment variable bindings. For a released installation, select the tag matching your backend version.
- Check the [backend configuration schema](https://github.com/gaia-framework/gaia-framework/blob/HEAD/packages/backend-core/src/config/schema.ts) for accepted settings, defaults and validation. Applications can also define their own settings.
- A custom application loads its own YAML. To offer OpenAI chat, the provider portion can be as small as the fragment below. Omit other built-in LLMs to leave them disabled. An application can also register its own provider and omit all built-in LLMs. Image generation, embeddings and speech have separate capability settings. Uploading an image to a chat uses object storage and a model that accepts images.

```yaml
defaultModel: openai/gpt-6.2-sol
ai:
  llm:
    providers:
      openai:
        enabled: true
        apiKey: ${OPENAI_API_KEY}
```

## Overview

Configuration supports environment-variable interpolation, local overlays and runtime overrides. Startup validation checks known fields and coerces supported scalar types. The root schema and many nested schemas preserve unknown keys, so a misspelled setting may pass validation while the intended setting keeps its default. Check key names against the schema and the consuming app's YAML.

`@gaia-framework/config` provides file loading, interpolation, directives, merging,
readers and service caching. `@gaia-framework/backend-core` supplies GAIA's schema,
legacy runtime-executor normalization and environment-variable conventions. The
consuming backend app owns its YAML files; this repository keeps them under
`apps/backend/`.

GAIA continues to use YAML, `GAIA_FRAMEWORK_CONFIG_DIR`, `GAIA_ENV`, `GAIA_CONFIG`
and `GAIA_CONFIG_*`. The library's neutral `CONFIG_*` settings do not select or
override GAIA configuration. Startup still loads dotenv explicitly before reading
configuration. Raw layers used by the voice-media worker remain unvalidated until
the worker selects its settings and applies GAIA's schema and hosting checks.

The framework workspace install includes its pinned configuration package.

File-backed services reuse their identity for the same selection and environment.
Changing environment overrides or variables used by placeholders selects a new
service. Configuration files are not watched; restart the process to reload edits.

The config package does not depend on a DI container. GAIA owns its Inversify
setup, metadata initialization and injection tokens, and registers the
factory-created service instance with `toConstantValue`. Custom containers should
also use an instance binding or an explicit factory; the package class has no
constructor metadata for automatic `.toSelf()` construction.

---

## Configuration Files

### Supported YAML Files

Configuration files are loaded in the following order. Later files override earlier files:

1. `config.yaml`  
   _Base configuration for all environments._
2. `config.<env>.yaml`  
   _Environment-specific overrides (e.g., `config.production.yaml`, `config.test.yaml`)._
3. `config.local.yaml`  
   _Local developer overrides._
4. `config.<env>.local.yaml`  
   _Local environment-specific overrides (e.g., `config.production.local.yaml`)._

**Note:**  
- The `<env>` is determined by `GAIA_ENV` or `NODE_ENV` (defaults to `development`).
- All files must be in the directory specified by `GAIA_FRAMEWORK_CONFIG_DIR` (defaults to the current working directory).

### Example Directory Structure

```
apps/backend/
  config.yaml
  config.local.yaml
  config.production.yaml
  config.production.local.yaml
  config.test.yaml
  config.test.local.yaml
```

---

## Environment Variable Interpolation

YAML config values can reference environment variables using the following syntax:

- `${VAR}` — Required, throws if missing.
- `${VAR:-default}` — Uses `default` if `VAR` is missing or empty.
- `$${VAR}` — Escapes to literal `${VAR}`.

**Example:**

```yaml
port: ${PORT:-3001}
useHttps: ${USE_HTTPS:-false}
database:
  type: ${DATABASE_TYPE:-sqlite}
```

---

## Environment Variable Overrides

### Highest Priority

At runtime, environment variables can override any config value using:

- **Direct env vars:** Referenced in YAML as above.
- **Object override:**  
  `GAIA_CONFIG` — Set to a JSON object, merged into config at runtime.
- **Key override:**  
  `GAIA_CONFIG_<path>` — Set individual keys using dot notation (see below).

#### Key Override Syntax

- `_` → `.`
- `__` → `_`
- `___` → `-`

**Example:**

```sh
export GAIA_CONFIG_ai_llm_providers_openai_enabled=true
export GAIA_CONFIG_tools_capabilities_github_enabled=true
```

---

## Mounting and Overriding Config in Docker

When running in Docker, you can override the consuming app's config files by mounting them as volumes:

```sh
docker run \
  -v /path/to/config.production.local.yaml:/app/apps/backend/config.production.local.yaml \
  gaiaframework-backend
```

Or with Docker Compose:

```yaml
services:
  backend:
    volumes:
      - ./config.production.local.yaml:/app/apps/backend/config.production.local.yaml
```

You can also mount other supported config files into `/app/apps/backend/`.
Keep secrets in environment variables or a secret store rather than YAML.

---

## Setting the Config Directory

The config loader uses the directory specified by `GAIA_FRAMEWORK_CONFIG_DIR`:

- Set `GAIA_FRAMEWORK_CONFIG_DIR` to the directory containing the consuming app's config files.
- Default is the current working directory (`./`).

**Example:**

```sh
export GAIA_FRAMEWORK_CONFIG_DIR=/app/config
```

---

## Setting the Environment

The environment determines which config files are loaded:

- `GAIA_ENV` or `NODE_ENV` (e.g., `development`, `production`, `test`)
- Default is `development`.

**Example:**

```sh
export GAIA_ENV=production
```

---

## Using .env Files

For local development and testing, `.env` files can be used to set environment variables:

- `.env` — Default for development.
- `.env.test` — Used for tests.

**Make sure to load `.env` before starting the backend (e.g., using `dotenv/config` or your process manager).**

**Note:** Production systems should use environment variables alongside the config YAML, `.env` isn't supported in production.

## Email Authentication And Delivery

GAIA configures sign-in and outbound mail independently:

```env
GAIA_AUTH_EMAIL_ENABLED=false
EMAIL_ENABLED=true
```

`GAIA_AUTH_EMAIL_ENABLED` enables the email/password authentication method. `EMAIL_ENABLED` enables
the SMTP delivery adapter used for confirmation, recovery, and account-email changes. The public
`GET /auth/capabilities` response reports login methods separately from delivery-dependent features;
it never exposes SMTP settings.

| Email authentication | Delivery | Behavior |
|---|---|---|
| Enabled | Enabled | Password login, registration confirmation, recovery, notifications, and email changes |
| Disabled | Enabled | SSO/passkey deployment with verified contact email and account-email changes |
| Disabled | Disabled | Supported degraded SSO/passkey mode; no self-service email changes or email recovery |
| Enabled | Disabled | Existing password login may work, but registration, recovery, and email changes are unavailable; startup warns |

For an SSO-first production deployment, prefer `GAIA_AUTH_EMAIL_ENABLED=false` with
`EMAIL_ENABLED=true`. If delivery is intentionally disabled, every human user still has a stable
GAIA user ID, at least one sign-in identity, and a canonical email, but that address cannot be
changed or used for email recovery until delivery is enabled.

---

## Configuration Validation

At startup, the backend validates declared settings and their cross-field requirements. The root and many nested sections also accept additional application keys.

- Types are coerced (e.g., `"false"` → `false`, `"3001"` → `3001`).
- Missing required values throw errors.
- Invalid types throw errors.

**Common types:**

- Boolean: `true`, `false`
- Number: `3001`, `"3001"`
- String array: `"a,b,c"`, `["a","b","c"]`

### Optional Tavily Search

Tavily has an independent tool enablement switch and does not share the Bing News capability:

```yaml
integrations:
  tavily:
    apiKey: ${TAVILY_AI_API_KEY:-""}
    requestTimeoutMs: ${TAVILY_REQUEST_TIMEOUT_MS:-30000}
tools:
  capabilities:
    tavily:
      enabled: ${TAVILY_TOOL_ENABLED:-false}
```

Leaving the tool disabled requires no credential and omits `tavily_search` from tool discovery.
Setting `TAVILY_TOOL_ENABLED=true` without a nonblank key is a startup configuration error. Valid
timeouts range from `1000` through `120000` milliseconds.

---

## Accessing Configuration in Code

Application-owned bootstrap code can load and validate configuration through the public factory. Pass the selected configuration directory when it differs from the process working directory:

```typescript
import { createConfigServiceFromFiles } from "@gaia-framework/backend-core";

const configService = createConfigServiceFromFiles();

// Get a string
const apiBaseUrl = configService.getString("apiBaseUrl");

// Get a number
const port = configService.getNumber("port");

// Get a boolean
const useHttps = configService.getBoolean("useHttps");

// Get an array
const allowedOrigins = configService.getStringArray("frontendAllowedUrls");

// Optional values
const optionalValue = configService.getOptionalString("ai.llm.providers.openai.apiKey");
```

## Auth Hardening Configuration Reference

### Initial Owner Bootstrap

`INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` are one-time API bootstrap inputs, not durable
runtime configuration. Remove them after the first successful start. A completed installation
ignores stale values and never recreates an owner. See
[Initial Owner Bootstrap](../deployment/owner-bootstrap.md).

Recent account-security hardening adds two auth config blocks.

### `auth.selfServiceVerification`

Use this block to control short-lived step-up verification for federated-only destructive self-service actions.

- `challengeTtlMinutes`: lifetime of the temporary challenge token that survives a federated Microsoft, Apple, or Google verification ceremony
- `tokenTtlMinutes`: lifetime of the one-time verification token returned after successful provider verification

This block does not affect ordinary sign-in. It only affects destructive self-service flows that explicitly require fresh verification.

### `auth.accountRecovery`

Use this block to control recovery abuse protection.

- `recoverRateLimitWindowMinutes`
- `recoverRateLimitMaxRequests`
- `issueRateLimitWindowMinutes`
- `issueRateLimitMaxRequests`
- `suspiciousFailuresWindowMinutes`
- `suspiciousFailuresThreshold`
- `suspiciousAlertCooldownMinutes`

These settings control recovery throttling, suspicious-failure detection, and user alert cooldowns.

---

## Advanced Features

### Includes and Directives

YAML config supports advanced directives:

- `$env`: Reference an env var.
- `$file`: Include contents of a file.
- `$include`: Include and merge another YAML/JSON file or fragment.

**Example:**

```yaml
someSecret: { $env: "MY_SECRET" }
otherConfig: { $file: "./other.yaml" }
fragment: { $include: "./fragment.yaml#path.to.section" }
```

---

## Best Practices

- **Layer configs:** Use base, environment, and local files for clean overrides.
- **Use env vars for secrets:** Reference sensitive values via env vars, not directly in YAML.
- **Validate config:** Always check for validation errors at startup.
- **Mount config in Docker:** Use volumes to override config files in containers.
- **Use `.env.test` and `config.test.yaml` for tests:** Keep test values separate from development and production configuration.
- **Keep `GAIA_FRAMEWORK_CONFIG_DIR` consistent:** Set it to the directory containing your config files.
- **Keep runtime config app-owned:** `backend-core` should parse and validate config, but deploy-time YAML files should live with the consuming backend app.

---

## Operator Trust Model

Configuration files (including those referenced with `$include`, `$file`, or environment variables) are considered trusted input.  
We expect access to these files and secrets to be controlled at the infrastructure level (for example, with Kubernetes RBAC, secret mounting, or container permissions).  
Do not allow untrusted users to modify configuration files or mounted secrets.

---

## Troubleshooting

### Azure Speech to Text does not appear in the model catalog

Azure STT is intentionally absent unless `AZURE_SPEECH_TO_TEXT_ENABLED=true` and both
`AZURE_SPEECH_KEY` and a lowercase Azure region such as `eastus` are configured. Enabling STT with
missing or invalid values fails startup. `AZURE_SPEECH_PROVIDER_ENABLED` controls Azure TTS only.

Timeout, provider outage, rate limit, invalid audio, no-match, and malformed-response failures use
stable sanitized speech error codes. A `413 speech_input_too_large` response means the upload
exceeded `SPEECH_TO_TEXT_MAX_UPLOAD_BYTES`; the default is 25 MiB. Live voice should use a Realtime
provider, not the uploaded-file Azure adapter.

### Tavily does not appear in available tools

Confirm `TAVILY_TOOL_ENABLED=true` and provide `TAVILY_AI_API_KEY` to the backend process. Tavily is
intentionally absent when disabled or unconfigured. If startup fails with a Tavily credential
validation error, either provide the key through a secret store or set the tool back to `false`.
Provider rejection, authentication, rate-limit, timeout, outage, transport, and malformed-response
failures are returned as sanitized tool failures; GAIA does not include Tavily response bodies or
credentials in logs or model context.

### Runtime Executor is unavailable

When enabled in Docker mode, confirm that the backend can reach the Docker daemon, all three
configured images exist, and the non-root bind-mount write probe succeeds. `/health/ready` reports
this dependency without exposing Docker errors. Host networking is rejected; the supported default
is `RUNTIME_EXECUTOR_DOCKER_NETWORK_MODE=none`.

When enabled in ACI mode, configure all three ACI images and a protected subnet. ACI cannot be used
with filesystem object storage. Runtime output files require durable object storage, while a
text-only execution can still succeed when storage is disabled. See
[One-Shot Runtimes](./runtimes.md) for limits and stable failure categories.

- **Config validation errors:** Check types and required values. Remove quotes for booleans/numbers in `.env`.
- **Missing config files:** Check the selected config directory and the required YAML files.
- **Env var interpolation issues:** Make sure `.env` is loaded before config is parsed.
- **Docker config not overridden:** Check volume mounts and paths.

---

## Example: Local Development Setup

1. Place your config files in `apps/backend`.
2. Set environment variables in `.env`.
3. Start the backend:

```sh
GAIA_FRAMEWORK_CONFIG_DIR=./apps/backend GAIA_ENV=development yarn start:backend
```

---

## Example: Running Tests

1. Use `.env.test` and `config.test.yaml` for test-specific values.
2. Run tests:

```sh
GAIA_FRAMEWORK_CONFIG_DIR=./apps/backend GAIA_ENV=test DOTENV_CONFIG_PATH=.env.test mocha --require dotenv/config
```

---

## Example: Docker Compose

```yaml
services:
  backend:
    image: gaiaframework-backend
    environment:
      - GAIA_FRAMEWORK_CONFIG_DIR=/app/apps/backend
      - GAIA_ENV=production
    volumes:
      - ./config.production.local.yaml:/app/apps/backend/config.production.local.yaml
```

---

## Helm Runtime Configuration

The GAIA Helm chart can mount a deployment-owned, non-secret overlay from an
existing ConfigMap:

```yaml
runtimeConfig:
  enabled: true
  existingConfigMap: gaia-runtime-config
  key: config.production.local.yaml
  mountPath: /app/apps/backend/config.production.local.yaml
```

The same file is mounted into API, worker, and migration containers. The chart
does not create or populate the ConfigMap because deployment policy belongs to
the operator. Continue supplying credentials through `envSecretName`, External
Secrets, or Secrets Store CSI.
