---
sidebar_position: 2
---

# Initial Owner Bootstrap

GAIA creates its first owner through a one-time, database-authoritative bootstrap. The bootstrap is
not an ordinary user-registration path and cannot be reopened by deleting every owner or by
leaving credentials in deployment configuration.

```text
fresh database
  -> owner_bootstrap is incomplete
  -> create and allowlist one active owner
  -> seal owner_bootstrap permanently
  -> use GAIA Admin or gaia-admin for later management
```

## First Start

Apply the current migrations, then provide both values to the API process:

```env
INITIAL_OWNER_EMAIL=owner@example.com
INITIAL_OWNER_PASSWORD=<strong-unique-password>
GAIA_AUTH_EMAIL_ENABLED=true
```

Initial bootstrap and offline recovery create a verified email/password identity, so email
authentication must be enabled for either operation. GAIA fails before hashing or mutating the
database when `GAIA_AUTH_EMAIL_ENABLED=false`; enable it for recovery and keep it enabled until the
new owner has enrolled another primary sign-in method that is enabled by deployment policy.

On first API startup, GAIA validates the credentials and atomically creates:

- one active human user with the `owner` role;
- one verified email/password sign-in identity;
- an `allowed_users` entry, so the owner can sign in under the default `restricted` access mode;
- a critical security event;
- the permanent completion marker in `owner_bootstrap`.

The owner creation and marker update commit together. PostgreSQL serializes concurrent API starts
with a row lock. SQLite uses its write transaction and bounded lock retry. Dedicated worker
processes never run owner bootstrap.

An upgraded installation that already has owners seals the marker against the deterministic oldest
owner by `createdAt` and then ID. It does not create a replacement owner.

## Permanent Seal

`owner_bootstrap` contains one singleton row:

```text
id                    primary
initialOwnerUserId    nullable reference to users
completedAt           permanent completion timestamp
createdAt
updatedAt
```

Deleting the original owner sets `initialOwnerUserId` to null but preserves `completedAt`. Once
completed, later starts ignore `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD`, even when no
owner remains. Each API process emits one warning when either stale variable is still configured.

After the first successful start, remove both values from every place that can inject them:

- local `.env` files and Docker environment files;
- Azure App Service application settings and Key Vault references;
- Kubernetes Secrets, External Secrets, and Secrets Store CSI sources;
- Helm values, deployment manifests, and CI/CD secret stores.

## Owner Authority

GAIA always requires at least one active human owner with an independently usable primary sign-in
method that the deployment currently enables. A usable primary method is one of:

- verified email plus password;
- a usable verified Microsoft Entra, Google or Apple identity;
- an active WebAuthn credential accepted by the configured authenticator policy when passkey login
  is enabled.

TOTP and API keys do not count as primary sign-in methods by themselves. Owner demotion, deletion,
deactivation, maintenance purge, identity unlinking, and final passkey revocation serialize through
the bootstrap authority and return `409 last_owner_required` when the projected result would leave
no usable owner. Removing one owner remains valid when another usable owner exists.

Passkey enrollment is optional. With `adminCredentialManagement: elevated`, a recent password,
federated sign-in, or passkey authentication can authorize protected management. With
`phishing_resistant`, the owner signs in normally and enrolls a passkey before completing protected
management operations.

## Choosing A Recovery Path

Use the narrowest recovery mechanism that still applies:

| Situation | Recovery path |
| --- | --- |
| The owner can access the verified email inbox | Use the normal forgot-password flow. |
| An existing active owner has a verified local password identity, but inbox recovery is unavailable | Stop GAIA and run `owner:reset-password`. |
| No active, sign-in-capable owner remains | Stop GAIA and run `owner:recover` to create a new owner. |

Neither offline command accepts a GAIA URL, bearer token, API key, bootstrap password, or password
argument. Knowing the command or installing the source grants no authority: the operator still
needs host access, database credentials, database network access, current migrations, and the
explicit confirmation phrase.

Owner passwords must contain at least 12 Unicode characters, use at most 72 UTF-8 bytes, and
contain no control characters. Whitespace is preserved. Prefer a randomly generated password kept
in a password manager.

## Offline Password Reset

Use password reset only for an existing active human owner that already has a verified GAIA email
identity and password. It never creates an owner, adds a sign-in method, changes a role, or resets
Microsoft, Apple, or passkey credentials.

1. Stop every API and worker process.
2. Confirm the running image and database use the same complete migration graph.
3. Run the backend command from a trusted operator terminal:

```bash
yarn workspace @gaia-framework/backend owner:reset-password
```

Interactive mode prompts for the existing owner email, hides and confirms the new password, and
requires the literal phrase `RESET_OWNER_PASSWORD`.

For controlled automation, pipe the secret over standard input:

```bash
secret-provider read gaia/owner-password | yarn workspace @gaia-framework/backend owner:reset-password \
  --email owner@example.com \
  --password-stdin \
  --confirm RESET_OWNER_PASSWORD
```

Here, `secret-provider read gaia/owner-password` represents the deployment's actual secret-manager
command. It must emit only the password on standard output; do not first copy the password into an
environment or shell-history value.

The command atomically changes the password, advances the owner's authentication-session version,
revokes active bearer/refresh and authorization tokens, cancels incomplete account-access recovery
requests, and records a critical security event. Existing browser, CLI, Admin CLI, delegated bot,
and local-agent sessions immediately become invalid after the API restarts.

The reset preserves the owner role, account content, bootstrap marker, allowlist entry, passkeys,
Microsoft and Apple identities, API keys, device credentials, and integrations. Those independent
credentials can authenticate again, so review and revoke them separately when compromise is
suspected.

The command refuses Admins, ordinary users, service users, inactive owners, unverified identities,
SSO-only owners, and ambiguous email ownership.

## Offline Owner Recovery

If operational or out-of-band database work removes every usable owner, GAIA refuses API startup.
Recovery is deliberately offline and does not reopen bootstrap.

1. Stop every API process. Workers should also be stopped while the database authority is repaired.
2. Confirm that the current image and database have the same complete migration graph.
3. Run the backend recovery command from a trusted operator terminal:

```bash
yarn workspace @gaia-framework/backend owner:recover
```

Interactive mode prompts for a unique email, hides and confirms the password, and requires the
literal phrase `RECOVER_OWNER_AUTHORITY`.

For controlled automation, pass the password only over standard input:

```bash
secret-provider read gaia/recovery-owner-password | yarn workspace @gaia-framework/backend owner:recover \
  --email owner@example.com \
  --password-stdin \
  --confirm RECOVER_OWNER_AUTHORITY
```

Never place the password in command arguments or logs. Recovery requires a sealed bootstrap, zero
active sign-in-capable owners, current migrations, and an email unused by any account or identity.
It atomically creates one new owner, allowlists the email, and records a critical audit event. It
does not alter `owner_bootstrap.completedAt`.

The recovery and reset commands are not exposed through HTTP, SDKs, frontends, `gaia`, or
`gaia-admin`. Database and deployment authority are the break-glass boundary.

## Deployment Procedures

Always use the same immutable backend image that matches the migrated database.

### Docker Or Compose

Stop API and worker containers, then run the exact backend image as a one-off interactive container
with the existing configuration and database connectivity. Do not place the password in Compose
files or environment variables. Remove the one-off container and restart the normal services.

### Kubernetes And Argo CD

Scale API and worker Deployments to zero. Run an ephemeral Job or interactive pod from the exact
immutable backend image with the existing non-secret configuration and database Secret mounts.
Provide the password interactively or through a secret-manager-to-stdin pipeline, delete the Job
or pod, then restore the workloads. Do not commit the password to Helm values, manifests, GitOps,
or Kubernetes Secrets created solely for the reset.

### Azure App Service

Stop every API and worker App Service. Run the exact immutable backend image in a controlled
one-off container that has production database connectivity and receives the password over
interactive input or stdin. Remove that environment, restart App Service, and verify readiness.
Do not rely on Kudu or SSH remaining available after the App Service is stopped.

After either offline operation, verify `/health/live`, `/health/ready`, and owner login. Then review
API keys, linked identities, passkeys, active owners, and security events. Two human owners with
independent sign-in methods are recommended for production.

## Startup Failures

The API fails closed when:

- a fresh installation is missing either initial-owner value;
- email authentication is disabled during password bootstrap or offline recovery;
- the configured email already belongs to another account;
- the bootstrap row or current migrations are missing;
- bootstrap state is inconsistent;
- a sealed installation has no active sign-in-capable owner.

Do not bypass these failures by editing the completion marker. Correct first-run configuration, or
use offline recovery only for a previously sealed installation.
