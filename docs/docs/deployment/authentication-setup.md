---
sidebar_position: 1
---

# Authentication Setup

This runbook configures GAIA's human authorization system for a new deployment. It covers the
ES256 access-token key ring, opaque rotating refresh tokens, browser cookies and CSRF, native and
CLI OAuth clients, sign-in providers, database initialization, and the initial owner.

Google Identity Services setup is covered separately in [Google Sign-In](./google-sign-in.md).

GAIA uses separate credential classes for separate authorities:

```text
Human login
  -> durable authorization session
  -> short-lived ES256 access JWT
  -> opaque rotating refresh token

API key, Bot Service, Workspace, Realtime, and local-agent authority
  -> separate route-specific credentials
```

Do not configure a human access token as a substitute for a specialized credential, or expose a
specialized token to ordinary human-session routes.

## Before You Start

Choose the canonical public URLs before generating client configuration:

| Setting | Example | Purpose |
| --- | --- | --- |
| `API_BASE_URL` | `https://api.example.com` | Public API origin and OAuth issuer origin |
| `API_BASE_PATH` | `/api/v1` | Path under which API and OAuth routes are mounted |
| `JWT_ISSUER` | `https://api.example.com` | Exact issuer placed in and required from access JWTs |
| `FRONTEND_BASE_URL` | `https://chat.example.com` | Hosted sign-in and authorization UI |
| `ALLOWED_ORIGINS` | `https://chat.example.com` | Browser origin allowed to call the API |

`JWT_ISSUER` should equal `API_BASE_URL` without a trailing slash. OAuth discovery uses
`API_BASE_URL` plus the configured `API_BASE_PATH`. A public frontend must never redirect a native
client to a `localhost` API origin. Use either loopback URLs for the complete local stack or one
externally reachable HTTPS route for the complete browser flow.

Production requires HTTPS. Cookies use the `__Host-` prefix and are `Secure`, `HttpOnly`,
host-only, `SameSite=Lax`, and `Path=/`. If the frontend and API use different origins, configure
the reverse proxy, CORS allowlist, and Browser SDK consistently; do not weaken the cookie policy.

## 1. Build The Key Generator

Install dependencies and build the backend with Yarn:

```bash
yarn install
yarn build:backend
```

The generator is part of the backend build. Run it on a trusted operator machine, not in CI logs
or an interactive shell shared with untrusted users.

## 2. Generate Authorization Secrets

Choose a new empty directory outside the repository:

```bash
yarn workspace @gaia-framework/backend auth:keys generate --output-dir <private-path>
```

The command refuses to overwrite existing files and creates:

| File | Sensitivity | Use |
| --- | --- | --- |
| `access-token-private.pem` | Secret | ES256 private key used only by API token issuers |
| `access-token-public.pem` | Public | Matching key used to verify access JWTs |
| `access-token-jwks.json` | Public | Offline standards-shaped reference for the generated public key |
| `auth-runtime-secrets.json` | Secret | Deployment-ready environment values, including both HMAC keys |

The generated key is P-256/ES256. The key ID (`kid`) is derived from the public-key thumbprint.
`auth-runtime-secrets.json` contains:

```text
AUTH_ACCESS_TOKEN_ACTIVE_KID
AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64
AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON
AUTH_REFRESH_TOKEN_HMAC_KEY
AUTH_CSRF_HMAC_KEY
```

The refresh-token HMAC key hashes opaque refresh-token secrets before persistence. It is not an
access-token signing key. The CSRF HMAC key signs the memory-only browser CSRF value and binds it to
the authorization session. These keys must be independent.

Email reservations also require an independent `EMAIL_CONFIRMATION_TOKEN_HMAC_KEY`. It hashes
purpose-bound registration, add-email, and canonical-email-change confirmation tokens. Generate at
least 32 random bytes, store the encoded secret in the same deployment secret manager, and provide
the same value to every API instance. Do not reuse the refresh-token or CSRF HMAC key.

Import the values directly into the deployment's secret manager. Do not print the JSON, paste the
values into tickets or chat, pass them as command arguments, or commit any generated file. After
the secret manager and deployment have been verified, securely remove the private staging
directory. The public PEM and JWKS are safe to distribute, but retaining one controlled copy with
the deployment record is useful for rotation and incident response.

The public ring is installed in every backend API or worker process that validates human access
tokens. It is never a frontend, WinUI, iOS, or CLI setting. Those clients trust the HTTPS API and
OAuth metadata; they do not validate GAIA access JWTs themselves. `access-token-jwks.json` is an
offline reference artifact containing the same public verification material in standard JWK form.
It is useful for inspection, but it is not a runtime input. GAIA reads the base64-encoded public PEM
ring from `AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON`, converts those keys to JWKs, and serves
`/.well-known/jwks.json` itself. Operators do not mount, upload, or separately host the generated
file. The endpoint therefore stays synchronized with the ring accepted by the running API and never
exposes the private key, refresh/CSRF HMAC keys, or tokens.

## 3. Configure API And Worker Processes

Configure every process with the same issuer, audience, and public verification ring:

```env
NODE_ENV=production
USE_HTTPS=true
API_BASE_URL=https://api.example.com
API_BASE_PATH=/api/v1
JWT_ISSUER=https://api.example.com
AUTH_ACCESS_TOKEN_AUDIENCE=gaia-api
AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON=<from-auth-runtime-secrets.json>
AUTH_ACCESS_TOKEN_LIFETIME_SECONDS=900
AUTH_ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS=30
```

API or combined processes issue tokens and additionally require:

```env
AUTH_ACCESS_TOKEN_ACTIVE_KID=<from-auth-runtime-secrets.json>
AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64=<from-auth-runtime-secrets.json>
AUTH_REFRESH_TOKEN_HMAC_KEY=<from-auth-runtime-secrets.json>
AUTH_CSRF_HMAC_KEY=<from-auth-runtime-secrets.json>
AUTH_REFRESH_TOKEN_IDLE_LIFETIME_DAYS=30
AUTH_REFRESH_TOKEN_ABSOLUTE_LIFETIME_DAYS=90
EMAIL_CONFIRMATION_TOKEN_HMAC_KEY=<independent-high-entropy-secret>
ACCOUNT_EMAIL_CHANGE_CONFIRMATION_TTL_MINUTES=30
ACCOUNT_EMAIL_CHANGE_RESEND_COOLDOWN_SECONDS=60
ACCOUNT_EMAIL_CHANGE_MAX_RESENDS=5
ACCOUNT_EMAIL_CHANGE_RATE_LIMIT_WINDOW_MINUTES=60
ACCOUNT_EMAIL_CHANGE_RATE_LIMIT_MAX_REQUESTS=5
```

`auth.assurance.actions.accountEmailChange` defaults to elevated recent authentication with a
15-minute window. Security-sensitive deployments may require phishing-resistant assurance instead.
Changing this policy affects who may request a change; possession of the new mailbox confirmation
token is still mandatory.

Dedicated worker processes verify human access authority but do not mint sessions. Give them
`AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON`; do not give them the private key, active signing key ID, or
refresh/CSRF HMAC keys unless that process role is intentionally changed into an API issuer.

For local development, put secrets only in the ignored `apps/backend/.env`. For production, use
Azure Key Vault references, Kubernetes Secret references, or an equivalent secret manager. Do not
put secret values in Helm values, Dockerfiles, container images, frontend build variables, or
source-controlled environment files.

### Local Clone Example

For a new local clone using the combined API/worker process:

1. Run `yarn install` and `yarn build:backend`.
2. Generate into a new protected directory outside the repository, such as a directory under the
   current Windows user's local application-data directory.
3. Copy the five values from `auth-runtime-secrets.json` into the ignored
   `apps/backend/.env`. Keep `AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON` as one JSON value; do not copy the
   public PEM text directly into that setting.
4. For a fully local browser flow, use one consistent set of URLs:

   ```env
   NODE_ENV=development
   USE_HTTPS=false
   API_BASE_URL=http://localhost:3001
   API_BASE_PATH=/api/v1
   JWT_ISSUER=http://localhost:3001
   FRONTEND_BASE_URL=http://localhost:3000
   FRONTEND_ALLOWED_URLS=http://localhost:3000
   ALLOWED_ORIGINS=http://localhost:3000
   AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY=http://localhost:3000
   ```

5. Configure the database and initial owner, run migrations, then start the backend and frontend.
6. Verify login and refresh before deleting the generated staging directory. The ignored `.env`
   remains the local runtime secret source.

When using [a local NGINX and ngrok tunnel](../core-concepts/nginx.md) instead, use the same externally reachable HTTPS origin consistently for
the public API, issuer, frontend continuation, CORS, and WebAuthn settings. Do not combine a public
frontend with a `localhost` issuer or authorize URL.

### Azure App Service Example

For Azure App Service:

1. Generate the bundle offline on a trusted operator machine.
2. Import the private key, public-key JSON, active `kid`, refresh HMAC, and CSRF HMAC as separate
   Azure Key Vault secrets without placing their values in shell history.
3. Enable a managed identity on each App Service and grant it only Key Vault secret-read authority.
4. Configure the five `AUTH_*` App Service settings as Key Vault references. Keep URL, audience,
   lifetime, process-role, and client settings as ordinary non-secret application settings.
5. API or combined App Services receive all five values. Dedicated worker App Services receive
   only `AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON` plus the shared issuer and audience.
6. Restart the services, verify that every Key Vault reference resolves, and require
   `/health/ready` before routing traffic.
7. Verify OAuth metadata, JWKS, login, refresh, logout, and WebSocket authentication, then remove
   the local generated secret bundle.

Use the same immutable backend image for migration, API, and worker roles. A second API instance
must not start with a different private key, active `kid`, refresh HMAC, or CSRF HMAC.

### Kubernetes And Argo CD Example

For a fresh cluster or namespace:

1. Generate the auth bundle offline as described in step 2. Keep the generated directory outside
   the repository.
2. Create the target namespace and a common Secret containing database, queue, storage, provider,
   and integration settings. Do not place auth signing material in the common Secret.
3. Import the issuer values into `gaia-backend-auth-issuer`:

   ```text
   JWT_ISSUER
   AUTH_ACCESS_TOKEN_ACTIVE_KID
   AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64
   AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON
   AUTH_REFRESH_TOKEN_HMAC_KEY
   AUTH_CSRF_HMAC_KEY
   ```

4. Import only these values into `gaia-backend-auth-verifier`:

   ```text
   JWT_ISSUER
   AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON
   ```

   For a local smoke, create private env files from `auth-runtime-secrets.json`, import them with
   `kubectl create secret generic --from-env-file`, and remove the staging files after verification.
   Do not place literal secret values in command arguments or a checked-in manifest.
5. Configure the Helm values:

   ```yaml
   envSecretName: gaia-backend-common
   componentEnvSecretNames:
     api: gaia-backend-auth-issuer
     worker: gaia-backend-auth-verifier
     migration: gaia-backend-auth-verifier
   ```

6. In production, have External Secrets Operator or Secrets Store CSI create those Secrets from a
   cloud secret manager using workload identity. Start from
   `charts/gaia-backend/examples/external-secrets-auth.yaml`; it contains remote references only.
7. Verify the Secret objects exist before installing or syncing GAIA:

   ```bash
   kubectl -n gaia get secret gaia-backend-common gaia-backend-auth-issuer gaia-backend-auth-verifier
   helm lint charts/gaia-backend
   helm template gaia-backend charts/gaia-backend \
     --namespace gaia \
     --values charts/gaia-backend/values-distributed.yaml \
     --values charts/gaia-backend/examples/values-distributed.yaml
   ```

8. Apply the immutable-revision Argo CD Application, sync it, and wait for both sync and health:

   ```bash
   kubectl apply -f charts/gaia-backend/examples/argocd-application.yaml
   argocd app sync gaia-backend
   argocd app wait gaia-backend --sync --health --timeout 900
   ```

9. Confirm API pods reference the common and issuer Secrets, while worker and migration pods
   reference the common and verifier Secrets. Verify readiness, OAuth metadata, JWKS, login,
   refresh, logout, and session revocation before removing the local bundle.
10. Remove one-time owner bootstrap values after the owner is sealed. During signing-key rotation,
    update the verifier ring first, then the issuer, wait one access-token lifetime plus clock
    tolerance, and finally remove the old public key.

The complete chart and Argo CD operating model, including migration ordering and external-secret
ownership, is documented in [Argo CD Deployment](./argocd.md).

## 4. Configure Browser And Public Clients

The client IDs are public identifiers, not secrets:

| Client ID | Delivery | Redirect policy |
| --- | --- | --- |
| `gaia-web` | Secure HttpOnly cookies | Configured web origin |
| `gaia-admin-web` | Secure HttpOnly cookies | Configured Admin origin |
| `gaia-winui` | OAuth Authorization Code + PKCE | Dynamic `http://127.0.0.1:<port>/callback` |
| `gaia-android` | OAuth Authorization Code + PKCE | Verified HTTPS App Link supported by the installed build |
| `gaia-ios` | OAuth Authorization Code + PKCE | Registered app scheme or app-claimed HTTPS URL supported by the installed build |
| `gaia-cli` | OAuth Authorization Code + PKCE | Dynamic `http://127.0.0.1:<port>/callback` |
| `gaia-admin-cli` | OAuth Authorization Code + PKCE | Dynamic `http://127.0.0.1:<port>/callback` |

Configure the browser authority:

```env
FRONTEND_BASE_URL=https://chat.example.com
FRONTEND_ALLOWED_URLS=https://chat.example.com
ALLOWED_ORIGINS=https://chat.example.com
AUTH_CLIENT_WEB_ENABLED=true
AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY=https://chat.example.com
```

Set `AUTH_CLIENT_ENABLED_NATIVE_APPS` once to the complete comma-separated list of native apps the installation accepts. Leave it empty for web-only. Users enter the GAIA chat website on first launch. See [Native app server discovery](native-server-discovery.md) for Android App Link registration and split-host setup.

For a Windows-only native deployment:

```env
AUTH_CLIENT_ENABLED_NATIVE_APPS=windows
AUTH_CLIENT_DESKTOP_ENABLED=true
AUTH_CLIENT_DESKTOP_SYSTEM_BROWSER_ONLY=true
```

WinUI and both CLIs open the hosted GAIA authorization UI in the system browser. The loopback
listener exists only for the one-time code and state callback; it does not expose a public service.
The clients exchange the code with their PKCE verifier and keep access tokens in memory. WinUI
uses DPAPI for its refresh token, and the CLIs use the operating-system keyring when available.

For an installation that accepts Windows and iOS, use `AUTH_CLIENT_ENABLED_NATIVE_APPS=windows,ios`. The standard Apple app verifies the website and returns through the signed build’s registered HTTPS callback. Configure its identifiers and callbacks:

```env
AUTH_CLIENT_MOBILE_ENABLED=true
AUTH_CLIENT_MOBILE_IOS_BUNDLE_IDS=com.example.gaia
AUTH_CLIENT_MOBILE_IOS_REDIRECT_URIS=https://app.example.org/oauth/native/ios/callback
AUTH_CLIENT_MOBILE_REQUIRE_BROKERED_BROWSER_AUTH=true
```

For those HTTPS returns, publish an Apple App Site Association file for the same domain and add the matching `applinks:`
entitlement to the iOS app. GAIA's generated AASA document allows exactly the primary
`/oauth/native/ios/callback` path and the identity-linking
`/account-access/native/ios/callback` path. The primary callback may contain only the one-time code
and state; the Account Access callback may contain only bounded link status. Keep access, refresh and provider tokens out of callback URLs.

## 5. Enable Sign-In Methods

At least one primary sign-in method must remain usable for every owner.

See [First sign-in and login methods](../getting-started/first-sign-in.md) for the setup-specific credential locations, browser flags and how to check what chat and Admin will offer.

### Email And Password

Enable GAIA email authentication for local password login and owner bootstrap:

```env
GAIA_AUTH_EMAIL_ENABLED=true
```

For confirmation, forgot-password, and recovery email, also configure the deployment's mail
adapter (`EMAIL_ENABLED`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASSWORD`, and TLS
policy) and the existing password-reset/email-confirmation HMAC settings. Those feature secrets
are separate from the access-token key ring.

Email authentication and email delivery are intentionally independent. Recommended production
combinations are:

| `GAIA_AUTH_EMAIL_ENABLED` | `EMAIL_ENABLED` | Result |
|---|---|---|
| `true` | `true` | Full password authentication and delivery-dependent self-service flows |
| `false` | `true` | Recommended SSO/passkey-first mode with confirmation and recovery delivery |
| `false` | `false` | Supported degraded mode; login works, but email change and recovery are unavailable |
| `true` | `false` | Existing password login only; startup warns and new confirmation/recovery flows are unavailable |

In degraded mode, `GET /auth/capabilities` disables account-email change, registration
confirmation, and password recovery. Request/resend APIs return `503 delivery_unavailable` before
persisting a token. Existing pending email-change requests remain cancellable, and a valid link
delivered before mail was disabled can still be confirmed. Enabling a passkey or SSO provider does
not substitute for confirmation from the selected new mailbox.

For local SMTP acceptance, use a disposable SMTP capture service and set `EMAIL_ENABLED=true` with
its host and port. Docker, Azure App Service, and Helm deployments should provide SMTP credentials
through their secret mechanism, not committed YAML. Readiness does not fail merely because delivery
is intentionally disabled; GAIA emits one sanitized startup warning when password authentication is
enabled without delivery.

### Microsoft Entra

Register the API and clients with Microsoft, expose a delegated user scope, and select GAIA's
explicit `single`, `allowlist`, or `any_organization` tenant policy. The default remains `single`.
GAIA derives Microsoft metadata and issuers, rejects app-only credentials, tenant-qualifies
organizational identities, and revalidates active sessions when policy changes. See
[Microsoft Entra Authentication And Multitenancy](azure/azure-ms-entra.md) for registration,
configuration, migration commands, administrator consent, rollout, and rollback.

### Google

Set `GAIA_AUTH_GOOGLE_ENABLED=true` and configure the public Web OAuth client, allowed origins and hosted redirect flow. The chat and Admin login pages obtain the Web client ID from the backend. Mail, Drive and Calendar require their own integration grant. [Configure Sign in with Google](./google-sign-in.md).

### Sign In With Apple

Register the Services ID, key, callback, Team ID, and bundle ID with Apple, then configure the
`APPLE_*` settings. The callback registered at Apple must exactly match `APPLE_CALLBACK_URL`.
Apple's private key is a secret-manager value and is unrelated to GAIA's ES256 access-token key.
Set `APPLE_ALLOWED_AUDIENCES` to include both the web Services ID and every native bundle ID whose
Apple identity tokens GAIA accepts, for example:

```env
APPLE_ALLOWED_AUDIENCES=["com.example.gaia.web","com.example.gaia"]
```

Native iOS Account Access linking creates a fresh cryptographic nonce, passes its SHA-256 digest to
Apple, and sends the raw nonce with the signed identity token to GAIA. The backend verifies the
signature, issuer, expiration, audience allowlist, and nonce before consuming the one-time link
token. Primary Apple sign-in remains on the hosted GAIA login portal.

### Passkeys And TOTP

For passkeys, set `WEBAUTHN_RP_ID` to the registrable authentication host and
`WEBAUTHN_ORIGIN_PRIMARY` to its exact HTTPS origin. Enable only the client surfaces that can
complete the configured authenticator policy. TOTP requires its own encryption key and policy;
it is a second factor or step-up mechanism, not an owner-capable primary method by itself.

## 6. Initialize The Database And Owner

Configure the selected SQLite or PostgreSQL database, then run the complete migration graph:

```bash
yarn workspace @gaia-framework/backend migrate
```

This command loads the backend configuration, connects to the configured database, and runs the
pending Knex migrations owned by backend-core and every backend module. On a fresh database it
creates the complete GAIA schema, including `users`, `user_identities`, `auth_sessions`,
`auth_refresh_tokens`, `oauth_authorization_codes`, owner bootstrap state, and Knex's migration
history. On an existing compatible database it applies only migrations not already recorded.

It does not generate keys, copy data between databases, create a database server, or migrate a
different database than the one selected by the current environment. In production, run it as a
controlled release step with the exact backend image before starting replicas in validation-only
or migration-disabled modes.

For the first API start against a fresh database, provide:

```env
INITIAL_OWNER_EMAIL=owner@example.com
INITIAL_OWNER_PASSWORD=<strong-unique-password>
GAIA_AUTH_EMAIL_ENABLED=true
```

Start the API. It creates the owner, verified email identity, restricted-mode allowlist entry,
security event, and permanent `owner_bootstrap` marker atomically. After readiness succeeds and
the owner can sign in, remove both initial-owner settings and their secret-manager values. They
are bootstrap credentials, not permanent runtime configuration.

See [Initial Owner Bootstrap](./owner-bootstrap.md) before deploying more than one API instance or
performing owner recovery.

## 7. Verify The Deployment

Verify public metadata before testing a client:

```text
GET /health/live
GET /health/ready
GET /.well-known/oauth-authorization-server
GET /.well-known/jwks.json
```

Confirm that:

- metadata `issuer` exactly equals `JWT_ISSUER` and the public API origin;
- authorization, token, and revocation endpoints include the configured `API_BASE_PATH`;
- JWKS contains the active public `kid` and no private key material;
- readiness succeeds for API and worker roles;
- browser login returns only safe session metadata to JavaScript and sets HttpOnly cookies;
- `GET /auth/session` and `GET /users/me` succeed after login;
- browser refresh rotates through `POST /auth/session/refresh`;
- native/CLI refresh uses form-encoded `POST /oauth/token` with the original client ID;
- logout or session revocation invalidates HTTP and authenticated WebSocket use;
- no access token, refresh token, code, verifier, cookie, or private key appears in URLs or logs.

Test at least two concurrent browser tabs and one native or CLI client. A healthy client refreshes
without asking the user to sign in again. Temporary network failure retains the local refresh
credential; `invalid_grant`, replay detection, explicit logout, or absolute expiry requires login.

## Session Lifetimes

The default human session policy is:

| Boundary | Default | Effect |
| --- | --- | --- |
| Access JWT | 15 minutes | Refreshed automatically; normally invisible to the user |
| Refresh idle lifetime | 30 days | Successful refresh moves this deadline forward |
| Session absolute lifetime | 90 days | Hard deadline measured from the original login |

The sliding idle deadline never moves beyond the 90-day absolute deadline. Therefore an active
user normally signs in once and remains signed in for at most 90 days; a user who does not use the
session for 30 days must sign in again sooner. These values are configurable, but shortening the
access-token lifetime is preferable to removing durable session checks.

Restarting a computer, browser, frontend, API, or worker does not by itself invalidate a session.
Login is required after explicit logout or revocation, refresh-token replay, password/recovery
invalidation, account deactivation, idle or absolute expiry, a reset/cleared authorization-session
database, an intentional refresh-HMAC rotation, loss of the browser cookie, or changing to a
different cookie host such as a new tunnel domain.

## Runtime Flow

### Browser

```text
Login method succeeds
  -> GAIA creates auth_sessions row
  -> access and refresh credentials enter HttpOnly cookies
  -> frontend receives session metadata plus memory-only CSRF token
  -> access expires after 15 minutes
  -> Browser SDK performs one coordinated refresh
  -> backend consumes old refresh token and creates one successor
```

State-changing browser requests require the session cookie, an allowed Origin, Fetch Metadata, and
the signed CSRF header. Browser JavaScript never reads either GAIA token.

### Native And CLI

```text
Client creates state, PKCE verifier, and challenge
  -> system browser opens /oauth/authorize
  -> hosted GAIA login completes the selected method
  -> one-time code returns to loopback or iOS Universal Link
  -> client exchanges code + verifier at /oauth/token
  -> access token stays in memory
  -> refresh token stays in OS-protected storage
```

Each refresh token is bound to its authorization session and client ID. A consumed token cannot be
used again. Reuse indicates theft or a broken concurrent client and revokes the whole session
family.

### Authorization Checks

Access JWT verification checks ES256, `kid`, issuer, audience, token use, expiry, client, session,
and user session version. GAIA then authoritatively checks that the user and authorization session
are still active. This allows individual-device revocation before the JWT's 15-minute
cryptographic expiry and account-wide invalidation after password recovery or security changes.

## Rotation And Recovery

### ES256 Signing-Key Rotation

1. Generate a new key set in a new empty private directory.
2. Add the new public key to `AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON` everywhere while retaining the old
   public key.
3. Deploy the matching private key to API issuers and switch `AUTH_ACCESS_TOKEN_ACTIVE_KID`.
4. Wait at least the access-token lifetime plus clock tolerance.
5. Remove the old public key and old private material.

Never replace the public ring and private key in an order that makes currently issued tokens or the
new issuer unverifiable.

### HMAC-Key Rotation

The refresh and CSRF HMAC keys are not key rings in this release:

- changing `AUTH_REFRESH_TOKEN_HMAC_KEY` makes existing refresh tokens unverifiable, so plan an
  intentional sign-in reset and revoke/clear existing authorization sessions;
- changing `AUTH_CSRF_HMAC_KEY` invalidates outstanding browser CSRF values, so clients must obtain
  fresh browser-session state;
- never reuse either HMAC key for the other purpose.

Coordinate HMAC rotation across all API instances. Do not stagger instances with different HMAC
keys while they are serving the same session database.

### Compromise

If the access private key may be compromised, add a replacement public key, switch issuers, revoke
affected sessions, and remove the compromised key as soon as the incident policy permits. If a
refresh HMAC key or refresh-token store may be compromised, revoke all authorization sessions and
require login. Use the offline owner procedures only when normal owner authority is unavailable.

## Common Failure Modes

| Symptom | Check |
| --- | --- |
| Startup rejects auth configuration | Issuer, public ring, and API-only private/HMAC settings are present and correctly encoded |
| OAuth discovery points at the wrong path | `API_BASE_URL` and `API_BASE_PATH` match the externally mounted API |
| Native login loops through `/login` | Frontend and authorize URL reference the same public API origin; cookies and CORS are not split across localhost/public origins |
| iOS sign-in closes immediately | The selected issuer advertises the return supported by the installed build. For older HTTPS builds, also check its registered redirect, AASA and signed entitlement. |
| Browser receives CSRF errors | Allowed origin, frontend URL, cookie host, and fresh in-memory CSRF state agree |
| Refresh returns `invalid_grant` | Client ID matches, session is active, token was not already consumed, and idle/absolute lifetime remains |
| Worker cannot validate access tokens | Worker has the complete current public key ring and matching issuer/audience |
| JWKS exposes unexpected data | Publish only `access-token-jwks.json`; never expose the PEM private key or runtime secret bundle |

For protocol behavior and endpoint details, see [Authentication](../core-concepts/auth.md) and
[API](../core-concepts/api.md).

## Authentication traffic in proxy logs

The shipped web, admin web and distributed API nginx proxies record the client address, time, HTTP method and protocol, response status, byte count and duration in their access logs. They omit URLs and request headers throughout the site. Even an asset request can carry a referring URL with an Account Access transaction in its query string.

Apply the same policy at each operator-managed ingress, tunnel, CDN or telemetry service. Check error logs and request inspection separately. Each has its own settings. Upstream failures or verbose diagnostics can capture a full request. Filter sensitive data before persistence or forwarding. To verify a deployment, send a harmless marker in the query and Referer of a test request and check the stored logs on each hop, including an ordinary error response. Use a synthetic value for this check.

## Apple app sign-in {#self-hosted-apple-clients}

The GAIA Apple app asks for the HTTPS address of the GAIA chat website on first launch. To offer this connection, include `ios` in `AUTH_CLIENT_ENABLED_NATIVE_APPS` and configure `FRONTEND_BASE_URL` and `API_BASE_URL` as canonical HTTPS origins. The API prefix comes from `apiBasePath`. Explicit HTTPS ports are supported. Forward `/.well-known/oauth-authorization-server` from the frontend origin to the same GAIA API that serves it at the issuer origin. Users confirm the advertised deployment before the app requests a session.

The public client is `gaia-ios`. Apple builds using the app scheme return directly to the initiating authentication session for both sign-in and Account Access. See [iOS callback registration](native-server-discovery.md#ios-callback-registration) for enabling them alongside installed HTTPS builds. Removing `ios` from the list blocks new GAIA iOS authorizations. Revoke existing sessions separately when required.

Configure Google and Microsoft identity registrations for your installation's website. The hosted Apple flow uses the provider web settings. Connecting mail, drive or calendar uses separate integration registrations and provider callbacks on your API. Keep client secrets and credential encryption keys in the deployment's secret store. The app's login scheme belongs to the GAIA authorization server. Google and Microsoft receive their own registered web callbacks. For Google web identity, the current GIS redirect implementation also requires compatible frontend and API cookie domains. See [Google sign-in](google-sign-in.md), [Google Workspace](google-workspace.md), and [Microsoft Workspace](microsoft-workspace.md).

For Microsoft sign-in, leave the frontend’s optional `VITE_AUTHORITY` unset to use the tenant policy advertised by the API, or set it to that same authority. A frontend configured for an organization-only tenant will reject a backend configured to accept personal accounts.

### Hosted passkey client compatibility

The action creation and completion responses echo the action the client requested. Existing clients that request `passkey_enrollment` or `identity_linking` continue to receive those values. The self-hosted Apple app also requests `account_email_change`, `totp_disable`, and `totp_recovery_codes_regeneration`. Update clients with exhaustive response enums before using these actions. Deploy the backend and frontend together before enabling the self-hosted Apple client. On rollback, remove `ios` from the enabled list and restart any interrupted hosted action from a supported client.
