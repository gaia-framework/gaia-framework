# Admin Dashboard

Use GAIA Admin to admit users, manage credentials and roles, and inspect the installation. Sign in with an `owner` or `admin` account. The API checks role, assurance and account state on each protected operation.

On a fresh database, the API creates the [initial owner](../../deployment/owner-bootstrap.md). Deploy the Admin frontend on a protected management origin or start it when you need it. Chat, workers and bots can continue running while the console is stopped.

## Grant access and manage roles

1. Sign in using the owner email and password configured during [first startup](../../deployment/owner-bootstrap.md). After confirming sign-in, remove the two bootstrap values from the deployment. The owner can continue using this account for administration.
2. For `GAIA_ACCESS_MODE=restricted` (the default), open **Allowed Users → Add User**, enter the user's sign-in email and confirm. Share the user-facing GAIA URL with them. This action records an admission rule. It does not create login credentials, send an invitation email or grant an administrative role. With `open`, people can use the enabled sign-in methods without an allowlist entry. Provider and account policies still apply.
3. After the person signs in, find them under **Users** and open **View details** to confirm their identity. To promote an existing person, authenticate the [Admin CLI](#administrator-cli) to this installation and run `gaia-admin users set-role <userId> admin`. Complete the requested verification, then have the new administrator sign in to the Admin frontend. The HTTP equivalent is `PUT /api/v1/admin/users/{id}` with `{"role":"admin"}` for the default API prefix.
4. To change that person back to a regular user, run `gaia-admin users set-role <userId> user`. Preserve an active owner who can sign in. For Microsoft tenant selection and browser registration, see [Microsoft Entra sign-in](../../deployment/azure/azure-ms-entra.md).

The **Users → Create User** dialog can assign the User or Admin role during creation. Use the sign-in flow above for someone who will authenticate with their own provider identity. Use **API Keys → Create Bot Service** for service credentials.

## Production Operating Models

Choose one of these management-plane arrangements.

### Private Admin Deployment

Deploy GAIA Admin on a stable HTTPS management origin and restrict access with a VPN, private
network, IP allowlist, or identity-aware gateway. This is the recommended production arrangement:

- operators have a predictable place for user, credential, and recovery administration;
- WebAuthn uses a stable, registered origin and relying-party ID;
- the management surface can be monitored and restricted separately from the user frontend;
- the backend still enforces Admin role and action assurance after the outer access check.

An outer gateway is defense in depth. It must not replace GAIA authentication, authorization, or
assurance checks.

### On-Demand Admin Console

Run the Admin frontend only when management work is needed and configure it to call the production
API. The browser origin must be explicitly allowed by the backend's CORS and web-client policy.
Configure `VITE_API_BASE_URL` and `VITE_API_BASE_PATH` for the Admin build or container, and add the
visible Admin origin to:

- `allowedOrigins` (`ALLOWED_ORIGINS` for a single environment-provided origin);
- `auth.clients.web.allowedOrigins`;
- `auth.webauthn.origins` when that origin performs passkey enrollment or verification.

Passkeys are scoped to a WebAuthn relying party and approved origins. A passkey enrolled for a
production domain cannot generally be asserted from an arbitrary `localhost` origin. For the
default `phishing_resistant` credential policy, expose the on-demand console through a stable HTTPS
management origin compatible with the configured `WEBAUTHN_RP_ID`. A trusted installation that
intentionally uses the `elevated` policy may instead use a fresh interactive login without a
passkey.

Remove temporary CORS and WebAuthn origins when they are no longer needed. Never derive allowed
origins from an incoming request host.

### Trusted Self-Hosted Elevated Policy

Operators who want to use Microsoft or password sign-in without enrolling an admin passkey can set
`AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL=elevated` in the backend environment
and restart the backend. The shipped default is `phishing_resistant`. See
[Admin credential assurance](../../getting-started/configuration.md#admin-credential-assurance)
for both policies, the freshness window, TOTP behavior and the YAML equivalent.

## Bot Service Provisioning

Open **API Keys → Create Bot Service**. The dialog checks the current session before you submit
a name. With the default policy, **Set up a passkey** opens the enrollment form in **Security**
when you still need a passkey. After enrollment, return to **API Keys** to create the service.
With the elevated policy, the dialog shows the installation's recent sign-in window. If your
session needs verification, sign in again and confirm creation. Opening the form, checking the
requirement and setting up a passkey do not issue a bot key.

When you confirm creation, GAIA atomically creates a dedicated service
identity and a fixed-capability key, then displays the raw key once. Store that key in the bot
deployment as `GAIA_FRAMEWORK_API_KEY`.

The bot does not call GAIA Admin and does not need the Admin frontend to remain available. Its
scoped service key can exchange linked platform identities, create link or unlink tokens, and
receive acknowledged scheduled deliveries through the route-specific `/bot` socket. It cannot
access normal user APIs, Runs directly, general WebSockets, or Admin routes. Rotate or revoke it
through the same protected management operation. New and rotated Bot Service keys receive the
complete capability preset. Replace an older key that lacks scheduled-delivery authority through the protected rotation flow.

Do not put an owner key, personal Admin key, Admin bearer token, passkey result, or one-time
assurance token in the bot environment.

## Administrator CLI

`@gaia-framework/admin-cli` is the optional command-line management client. Installing it grants
no authority: the server still verifies the authenticated principal's current role, account state,
session freshness, required assurance, operation scope, and one-time token consumption.

For example:

```bash
gaia-admin bot-services create "Production bots"
```

The secure portable flow is browser-assisted Authorization Code with PKCE:

1. The CLI generates a PKCE verifier and opens the system browser.
2. The operator signs in to GAIA on an approved HTTPS origin.
3. When policy requires `phishing_resistant`, the browser performs WebAuthn on the configured GAIA
   relying-party origin.
4. GAIA returns a short-lived authorization code bound to the CLI's PKCE challenge and loopback
   callback.
5. The CLI exchanges the code, calls the same protected Bot Service operation, and displays the
   one-time key once.
6. The CLI displays the raw credential only to an interactive terminal or writes it once to a new
   protected file.

The CLI never accepts an Admin API key as a shortcut, embeds privileged credentials, weakens the
configured assurance policy, or implements authorization locally. Refresh credentials use the OS
credential vault; when no supported vault is available, `gaia-admin` is session-only.

Use the [Administrator CLI](../admin-cli.mdx) for protected management commands. The user-facing `gaia` CLI handles chat and Runs. The two clients share transport and credential-storage code in `@gaia-framework/cli-core`.

## Security Boundary

GAIA follows a separate-management-plane model:

```text
Admin frontend or gaia-admin CLI
  -> interactive operator authentication and assurance
  -> backend-enforced management operation

Bot process
  -> scoped Bot Service key
  -> linked-identity exchange
  -> short-lived delegated user token
```

The management client is replaceable. Backend policy, persistence, audit, and revocation remain
authoritative. This permits simple self-hosting without making a publicly reachable Admin frontend
a permanent runtime dependency.
