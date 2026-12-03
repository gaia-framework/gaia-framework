# GAIA Framework - Admin Dashboard

The Admin Dashboard manages GAIA users, credentials and operational settings. Access requires the `owner` or `admin` role.

The dashboard is an optional management client, not a required GAIA runtime service. In production,
prefer a stable HTTPS management origin protected by a private network, VPN, IP policy, or
identity-aware gateway. It can also be run on demand, provided its visible browser origin is
explicitly configured in backend CORS, web-client, and, when using passkeys, WebAuthn origin
allowlists. Backend role and assurance checks remain authoritative in every arrangement.

See the [Admin Dashboard documentation](../../docs/docs/using-gaia/clients/admin-dashboard.md) for
the supported production operating models, Bot Service provisioning, and management CLI direction.

## First sign-in and team access

See [First sign-in and login methods](../../docs/docs/getting-started/first-sign-in.md) for the password location in each deployment, public runtime settings, and how to configure each identity provider.

On a fresh database the backend creates one owner from `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` with email sign-in enabled. Sign in to this console with that identity, verify access, then remove both bootstrap settings from the deployment. [Owner setup and recovery](../../docs/docs/deployment/owner-bootstrap.md).

In the default restricted mode, use **Allowed Users → Add User** to admit a person's sign-in address, then share the user-facing site URL. GAIA does not send an invitation email from this form. In open mode the email allowlist is optional. The Admin site always requires the owner or admin role. To promote an existing account after sign-in, use `gaia-admin users set-role <userId> admin` and complete the verification prompt. [Manage users and roles](../../docs/docs/using-gaia/clients/admin-dashboard.md#grant-access-and-manage-roles) · [Register Microsoft sign-in](../../docs/docs/deployment/azure/azure-ms-entra.md).

## Running the project

1. Copy `apps/admin-frontend/.env.example` to `.env` in the same directory. Set the API origin and the client settings for your enabled sign-in methods.
2. Open a new terminal in project root.
3. Run `corepack enable` and `yarn install --immutable`.
4. Start the admin app in the mode you need:

```bash
yarn workspace @gaia-framework/admin-frontend dev:root
```

Runs the admin app at the site root, such as `http://localhost:3002/`.

For direct local use, set `VITE_API_BASE_URL=http://localhost:3001` and open
`http://localhost:3002/`. When Microsoft sign-in is enabled, register `http://localhost:3002/auth/callback`
and `http://localhost:3002/auth/logout` in its browser app registration.
Remove saved redirect overrides that point to a tunnel or another port, or set
them to these local URLs. The default redirects follow the visible origin.

The backend must include `http://localhost:3002` in `allowedOrigins`,
`frontendAllowedUrls`, and `auth.clients.web.allowedOrigins`. CORS permission
alone does not authorize browser sign-in requests. Restart the backend after
changing its local configuration. Passkeys also require a compatible WebAuthn
relying party and origin; existing domain-bound passkeys remain scoped to that
domain.

```bash
yarn workspace @gaia-framework/admin-frontend dev:admin
```

Runs the admin app with a `/admin/` base so it can sit behind an outer reverse proxy route like `https://your-host/admin/`.

```bash
yarn workspace @gaia-framework/admin-frontend start:proxy:admin
```

Runs the admin app in the same `/admin/` mode, but binds the Vite dev server to `127.0.0.1` so it is meant to be reached through an outer local reverse proxy such as Nginx instead of being the direct public entry point.

For `/admin/` mode behind a public host, also register and provide matching auth callback/logout URLs if you need explicit overrides. If `VITE_REDIRECT_URI` and `VITE_LOGOUT_REDIRECT_URI` are omitted, the app derives them from the current origin and active base path.

### Microsoft authority configuration

Copy `.env.example` and use `VITE_*` keys. Set `VITE_CLIENT_ID` to the browser app
registration and `VITE_SCOPES` to comma-separated scopes including the GAIA API's
delegated access scope. Leave `VITE_AUTHORITY` empty to use the authority advertised
by the backend, or set it to that same authority. For a tenant-restricted backend,
`https://login.microsoftonline.com/common` is a conflicting configuration.

If the main client can sign in but Admin immediately rejects Continue with Microsoft,
compare their authority settings with `GET /api/v1/auth/capabilities` (using your
configured API base path). A shared browser session can let Admin open without
exercising its own Microsoft redirect configuration. Correct the Admin environment
and restart its frontend process when needed; keep the backend tenant restrictions.
In containers, check `env-config.js` too, since runtime values override build values.

## Local Nginx + ngrok workflow

Use `start:proxy:admin` with a local tunnel when you need:

- the main frontend served at `/`
- the admin frontend served at `/admin/`
- one public host, usually through `ngrok http 80`

Recommended local arrangement:

1. Run the backend normally.
2. Run the main frontend on port `3000`.
3. Run the admin frontend with `start:proxy:admin` on port `3002`.
4. Use a local Nginx server on port `80` to proxy `/` to `3000` and `/admin/` to the admin frontend.
5. Tunnel port `80` through ngrok.

That arrangement keeps the browser on a single public origin while still letting the two Vite apps run independently in development.

### Required env for tunneled `/admin/` mode

- `VITE_API_BASE_URL`
    Set this to your public host when you want browser requests to hit the tunneled backend origin instead of falling back to local defaults.
- `VITE_ALLOWED_HOSTS`
    Include your ngrok hostname so Vite accepts requests forwarded through Nginx.
- `VITE_REDIRECT_URI` and `VITE_LOGOUT_REDIRECT_URI`
    Optional overrides. If omitted, the admin app derives `/admin/auth/callback` and `/admin/auth/logout` from the active origin and base path.

### Why use this mode

This mode is mainly for local validation of:

- `/admin` route hosting
- production-style callback paths
- Microsoft or Apple login redirects under a shared public host
- WebAuthn and passkey behavior that depends on the visible browser origin

If you do not need subpath hosting locally, use `dev:root` instead.

## Logging in to the Dashboard

On a fresh GAIA installation, configure `INITIAL_OWNER_EMAIL` and
`INITIAL_OWNER_PASSWORD` before the first API start. The API atomically creates
the initial owner, permits that identity in restricted-access mode, and
permanently seals owner bootstrap. The owner can then sign in to this dashboard
and manage administrators and credentials.

Remove both bootstrap variables after the first successful start. They are
ignored after sealing and must not be used as recurring owner credentials. See
the [initial owner bootstrap guide](../../docs/docs/deployment/owner-bootstrap.md)
for deployment and offline recovery procedures.


## System status and environment identification

Open **System status** to inspect the responding backend process. The protected
`/api/v1/admin/operations/status` endpoint supplies readiness, registered dependency
checks, runtime mode, process role, migration mode, build metadata and server observation
time. Refresh is manual. Failed refreshes retain the last snapshot with a stale warning;
unregistered dependencies and other replicas are not inferred healthy.

Set the public browser setting `VITE_GAIA_ENVIRONMENT` to `development`, `staging`, or
`production` in the Vite environment or the container runtime environment. The runtime
`env-config.template.js` includes this key. A missing label for a loopback API defaults to
Development; remote deployments show Unknown until explicitly labelled. This is an
operator-supplied label, not an authorization boundary. The tooltip and status page show
only the API host and port, excluding URL credentials, paths, queries and fragments.

Backend version comes from `GAIA_VERSION` (or the package version); commit comes from
`GAIA_GIT_COMMIT`. Deployments that do not provide them show Unavailable. The Admin
frontend build mode is not used to identify the backend environment.

## User details and privacy boundaries

Select a user's name or **View details** to open a read-only drawer. Role, status,
linked-provider filters and search combine locally; **Refresh users** reloads the list.
Linked providers come from a single distinct user/provider query. They describe linked
identities, not a complete inventory of authentication factors such as passkeys or TOTP.

The drawer shows existing Admin account fields and API-key metadata belonging to the
selected user ID. Key secrets, hashes, provider identity IDs, authenticator material,
conversations, files and personal content are not included. Credential changes remain in
the existing credential-management flow with its existing assurance checks.

Backend authentication and the existing admin/owner role checks remain authoritative.
Admin responses carry `Cache-Control: no-store`; new screen data and filter values are not
persisted in browser storage or URLs. The System status route does not request users or
credential lists. Collection failures log a generic message rather than a server error
body. UI evidence must use synthetic accounts and credentials only.

Names, emails and account identifiers are still personal data. These technical controls
support minimisation and access control; they do not establish the deployment's legal
basis, operator policies, retention obligations or compliance with every applicable law.
See the [ICO security outcomes guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/security/a-guide-to-data-security/security-outcomes/)
for the distinction between technical controls and broader organisational obligations.
