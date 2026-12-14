---
sidebar_position: 0
---

# Authentication

## Initial Owner Authority

A fresh GAIA installation creates its first `owner` through the one-time, database-authoritative
bootstrap. The API creates the owner, verified email identity, restricted-mode allowlist entry,
security event, and permanent `owner_bootstrap` marker atomically. Later management uses GAIA
Admin or `gaia-admin`; neither client can reopen bootstrap or create an owner without existing
authority.

Once sealed, losing every usable owner causes API startup to fail closed. Recovery is an offline
backend operation and never an HTTP or CLI-management endpoint. See
[Initial Owner Bootstrap](../deployment/owner-bootstrap.md) for first-start, final-owner, passkey,
and recovery procedures.

## Let people sign in

`gaiaAccessMode` controls admission to the deployment. In the reference backend, set it with `GAIA_ACCESS_MODE`. The default is `restricted`.

| Mode | Who can sign in |
| --- | --- |
| `restricted` | Users must meet the configured sign-in requirements and have an authorized email address. The initial owner receives an allowlist entry during bootstrap. |
| `open` | Users can register or sign in through an enabled provider without a GAIA email allowlist entry. Provider policies and GAIA role checks still apply. |

1. Sign in to GAIA Admin using the initial owner's verified email and password. Enroll a passkey in **Security** when using the default policy for sensitive admin actions.
2. In restricted mode, choose **Allowed Users → Add User** and enter the person's sign-in email. This authorizes the address. Share your deployment's sign-in URL with the person yourself. Adding an address does not send an invitation or create an account.
3. The person registers or signs in through an enabled method. An allowlist entry grants ordinary access. To give an existing user admin access, sign in with the [admin CLI](../using-gaia/admin-cli.mdx) and run `gaia-admin users set-role <userId> admin`. The operation requires the configured role-change verification. **Users** in GAIA Admin also lets you select the role when creating an account.

See [GAIA Admin](../using-gaia/clients/admin-dashboard.md) for account management and [Microsoft Entra](../deployment/azure/azure-ms-entra.md) for tenant restrictions and app registrations.

## Account identity

Each person has one canonical GAIA `User`. Linked `UserIdentity` records have a provider and an immutable provider-side ID. Optional `providerUsername` and `providerDisplayName` store handles and display names. Email, Microsoft, Google, Apple and enrolled passkeys can sign a user in. External messaging identities connect activity on platforms such as Discord and Slack to that same user.

See [Linked identities](./linked-identities.md) for account claims and linking. For key generation, client redirects and rotation, see [Authentication setup](../deployment/authentication-setup.md).

## First-Party Authentication Flow

The normal first-party authentication flow is:

1. The client authenticates with a supported first-party method.
2. GAIA resolves the canonical `User` by `provider + providerUserId`.
3. If that first-party identity has never been linked before, GAIA either creates a new canonical user or rejects the sign-in when it collides with an existing GAIA account.
4. First-party identities are only attached to an existing GAIA account through an explicit authenticated link flow.
5. GAIA creates an authorization session containing the client, scopes, assurance, authentication methods, and absolute/idle lifetime.
6. GAIA issues a 15-minute ES256 access JWT and an opaque rotating refresh token bound to that session.
7. Browser clients receive the credentials only in secure HttpOnly cookies. Native and CLI clients exchange an authorization code with PKCE at `POST /oauth/token`.
8. Healthy clients rotate the refresh token automatically; users sign in again only after expiry, revocation, replay detection, or an account-wide security invalidation.

### Authentication Session Version

Human-user bearer and refresh tokens carry the user's current `gaiaSessionVersion`. HTTP,
WebSocket, refresh rotation, delegated bot sessions, CLI OAuth, and local-agent authorization compare
that claim with the authoritative `users.authSessionVersion`. Password changes, forgot-password
completion, account-access recovery completion, and offline owner password reset advance the
version, invalidating previously issued sessions immediately.

Human access tokens additionally carry an authorization-session ID. HTTP and WebSocket
authentication validates both the user version and the live session. Missing, revoked, expired, or
wrong-client sessions fail closed. API keys and linked identities remain independent credentials;
specialized bot, Workspace, Realtime, and local-agent tokens use separate audiences and token-use
claims and are never accepted as ordinary human sessions.

## Supported First-Party Sign-In Methods

### Email and Password

This is the standard local GAIA account flow.

1. The user signs up in a GAIA client.
2. GAIA creates a canonical `User`.
3. GAIA creates an `email` identity and stores the password hash on that identity.
4. The user confirms the email address.
5. The user signs in through `POST /auth/login`.
6. GAIA creates a browser authorization session and sets secure HttpOnly cookies. Access and refresh
   credentials are not exposed to browser JavaScript.

Use this when your app wants a direct GAIA-native sign-in experience.

### Microsoft Entra ID

Microsoft Entra is a first-party GAIA login method, not a transport identity.

1. The client enters GAIA's centralized browser authorization flow.
2. The GAIA login page completes Microsoft authentication.
3. GAIA validates the Microsoft identity and authorization request.
4. GAIA either:
  - finds the existing `msentra` identity by Microsoft subject, or
  - creates a new canonical user and links `msentra` when no conflicting GAIA account exists.
5. GAIA creates the same authorization session used by every other human sign-in method.

If the email already belongs to a different canonical GAIA account, sign-in is blocked. The user must sign in with an existing method first and then explicitly link Microsoft from settings.

### Sign in with Apple

Apple is handled the same way conceptually as Microsoft Entra.

1. The client authenticates with Apple.
2. GAIA verifies the Apple identity.
3. GAIA resolves the canonical user by Apple subject or creates a new one when safe.
4. If the Apple email collides with an existing GAIA account, sign-in is blocked until the user explicitly links Apple from an authenticated GAIA session.
5. GAIA creates the same authorization session and client-specific delivery used by the other
   first-party methods.

Apple is a first-party authentication provider. It is not treated like a Discord-style external transport identity.

### Sign in with Google

Google Identity Services is another first-party GAIA login method. The hosted login portal renders
Google's official button, obtains an identity-only ID token, and immediately exchanges it with GAIA
using a durable one-time challenge and nonce. GAIA verifies signature, issuer, audience, expiry,
nonce, stable subject, verified email, and any configured hosted-domain restriction.

GAIA resolves Google identities by the signed `sub`, never by email, and never auto-merges an
existing account because its email matches. A user with an existing account signs in through an
existing method and explicitly links Google under Account Access. Authentication-only Google login
does not grant Gmail, Drive, Calendar, or other Google API access.

Native and CLI clients do not embed Google credentials. They enter the same GAIA browser
authorization flow and automatically gain every provider enabled by the hosted portal.

## Canonical Account Email

`users.email` is GAIA's independently verified contact and recovery authority. It is not recalculated
from the provider used for the latest login. Google, Microsoft, and Apple identities remain stable
sign-in methods keyed by provider subject even when their provider email differs from the canonical
account email.

Canonical email changes are restricted to distinct verified email addresses already present on the
same user's `email`, `google`, `msentra`, or `apple` identities. Clients receive the authoritative
eligible list from the status endpoint; the request and confirmation transaction independently
revalidate it. An arbitrary address must first complete the existing sign-in identity linking and
verification flow.

The change uses a purpose-bound, HMAC-hashed reservation and a one-time mailbox token.
The old email remains authoritative until confirmation. Confirmation runs without a browser session
and atomically updates the user, an exactly matching verified email/password identity, security
notification outbox rows, refresh-token revocation, and all authorization sessions except the
initiating session. The surviving session keeps its original `auth_time`, authentication methods,
and assurance level. No provider identity is selected automatically after linking or unlinking.

Registration, adding email/password sign-in, and canonical email changes share the same reservation
authority, so two accounts cannot concurrently claim the same normalized address. Raw tokens are
never stored; audit events use a keyed digest rather than a full address.

Authentication and outbound delivery are separate capabilities. `GAIA_AUTH_EMAIL_ENABLED` controls
whether email/password is a sign-in method; `EMAIL_ENABLED` controls whether GAIA can deliver
confirmation and recovery messages. Passkeys and federated providers may authorize a protected
email-change request, but they never replace proof that the selected new mailbox received GAIA's
one-time confirmation.

When delivery is disabled, GAIA remains healthy for SSO/passkey deployments. Account-email status
is still readable and an existing pending request can be cancelled or confirmed with a link that was
already delivered. New requests and resends fail with `delivery_unavailable` before any token or
reservation is created. Registration confirmation, password recovery, and other required-email
flows are unavailable rather than reporting a success that cannot be delivered.

## Managing Sign-In Methods vs Linked Accounts

GAIA intentionally separates foundational sign-in methods from optional external linked accounts.

- First-party identities such as `email`, `apple`, `google`, and `msentra` are sign-in and recovery methods.
- External identities such as `discord`, `slack`, and `telegram` are linked messaging or transport identities.
- The canonical GAIA `User.name` is an editable display name, not an authentication identifier.
- GAIA does not currently use a public username/handle for sign-in or account ownership.

In the Linked Accounts settings UI:

- sign-in methods are shown separately from external connected accounts
- Microsoft, Apple, and Google can be linked more than once when each linked provider account has a distinct provider-side user ID
- Microsoft, Apple, and Google identities can be unlinked individually as long as another usable sign-in method remains
- email/password can be added explicitly from the authenticated account-access screen
- GAIA requires email confirmation before a newly added email/password sign-in method becomes usable
- users can edit their GAIA display name separately from any provider-supplied profile data

GAIA also protects against removing the last usable first-party sign-in method from an account.

A user can link separate work and personal Microsoft accounts as sign-in methods for the same GAIA account.

## Token Model

GAIA issues its own backend tokens after the user has been authenticated.

- Access tokens are ES256 JWT bearer tokens with a 15-minute default lifetime, a required `kid`,
  `aud=gaia-api`, `token_use=access`, client (`azp`), session (`sid`), scope, assurance, and
  authentication-method claims.
- Refresh tokens are opaque `grt_<selector>.<secret>` values. Only a selector and dedicated-key HMAC
  of the secret are stored. Every successful refresh consumes the old token and creates one successor.
- Reusing a consumed refresh token revokes the entire authorization-session family. GAIA does not use
  JWT refresh tokens and does not add a replay grace window.
- Browser credentials live only in `Secure`, `HttpOnly`, host-only, `SameSite=Lax` cookies. Browser
  state changes additionally require an allowed Origin, Fetch Metadata checks, and a signed memory-only
  CSRF token bound to the session.
- Full personal API keys may mint only a baseline token for their own owner. Scoped bot service keys cannot use the generic token endpoint; they exchange a linked external identity for a 15-minute delegated user token carrying the service and issuing key in the actor claim. Delegated requests revalidate that authority, so key revocation and service deletion take effect immediately.

Authorization-session records also retain a nullable authentication-provider label (`email`,
`passkey`, `google`, `msentra`, or `apple`). This is display and audit provenance only. Authorization
continues to use the session, user state, scopes, assurance, and token claims rather than a provider
label inferred from a linked identity.

### CLI Public Clients

GAIA registers two fixed public clients:

| Client | Scope | Eligible principals |
| --- | --- | --- |
| `gaia-cli` | `cli` | active users |
| `gaia-admin-cli` | `admin_cli` | active administrators and owners |

Both use Authorization Code with PKCE S256, cryptographic state, a five-minute one-time code, and
an HTTP callback bound to `127.0.0.1`. The backend rejects unknown clients, alternate scopes,
non-loopback redirects, callback paths other than `/callback`, malformed verifiers, expired codes,
and replay. Refresh tokens are bound to the original client and retain the original authentication
time. A CLI client identifier is audit context, never authorization by itself.

Protected `gaia-admin` mutations use a second browser-assisted operation authorization. The durable
request binds the administrator, action, client, redirect, state, and PKCE challenge. The browser
satisfies the backend-selected elevated or phishing-resistant policy, and the CLI receives an
action-scoped one-time proof. Neither CLI accepts passkey assertions through its loopback callback.

Bot Service provisioning, key creation, rotation, and revocation use the `admin_credential_management` assurance action. Its secure default is `phishing_resistant`: a baseline password or federated Admin session completes an action-scoped passkey step-up, and the API Keys screen links to **Security** when no passkey is enrolled. Portable self-hosted installations may configure the action as `elevated`; then a recent interactive login is sufficient and a stale session must sign in again before confirming the operation. Ordinary Microsoft login is not treated as phishing-resistant without separate Entra authentication-context validation. API-key principals are always rejected for credential management.

After assurance succeeds, GAIA creates an active `type=service`, `servicePurpose=bot`, `role=user` identity and one fixed-capability scoped key. The raw key is shown once and is the only GAIA credential placed in the bots environment. The passkey, Admin bearer, and action verification token never leave the Admin browser. Ordinary user keys, general service keys, delegated bot-user tokens, and Admin API keys cannot invoke the exchange or provision bot credentials.

The fixed capabilities are checked independently: external-user exchange, link-token creation,
unlink-token creation, and `bot:receive-deliveries`. The delivery capability is valid only for the
header-authenticated `/bot` socket and does not make the key a general WebSocket or user API
credential. Delegated user tokens include the linked provider and Bot Service actor so bot-origin
Conversations can be bound without trusting client-supplied routing authority.

Two terms matter when reading assurance behavior:

- `amr` means Authentication Methods Reference. It records which method established the current GAIA session, such as `['password']`, `['msentra']`, `['passkey']`, or `['apiKey']`.
- `baseline` means an ordinary authenticated session. It is valid for normal API use, but it is not the same as a recent interactive step-up and it is not phishing-resistant.

Native and CLI clients refresh with an `application/x-www-form-urlencoded` request to
`POST /oauth/token` containing `grant_type=refresh_token`, the opaque refresh token, and the original
public `client_id`. Browser clients call `POST /auth/session/refresh`; the refresh credential remains
inside its HttpOnly cookie. Both routes perform the same atomic rotation.

Browser startup calls `GET /auth/session` for the current sign-in. Account Access calls
`GET /auth/sessions` to list this account's eligible sign-ins across browsers and devices.
A fresh login creates a session. Refreshing extends the same session within its absolute lifetime.

For browser automation, use a dedicated test account and a fresh cookie jar or browser context
for each independent run. Reuse that session throughout the run. In teardown, call
`POST /auth/logout` with the run's own cookies, trusted origin, and current CSRF header before
discarding the context. Closing a browser alone leaves its session eligible until expiry or
revocation. If a run is interrupted, the account owner can revoke just that session in Account Access.

### Access-Key Rotation

Human access tokens use an ES256 key ring. Every token carries the active `kid`; JWKS publishes only
the corresponding public keys. Rotate without invalidating healthy sessions:

1. Add the new public key to every API and worker while the old public key remains trusted.
2. Deploy the matching new private key to issuers and switch `AUTH_ACCESS_TOKEN_ACTIVE_KID`.
3. Wait at least the configured access-token lifetime plus clock tolerance.
4. Remove the old public key and private signing material.

Generate new key material offline with
`yarn workspace @gaia-framework/backend auth:keys generate --output-dir <private-path>`, then import
the protected values into the deployment secret manager. Never print, commit, or publish the private
key or refresh/CSRF HMAC keys.

### Native Client Sessions

Android, iOS and WinUI first [discover the server from the GAIA website](../deployment/native-server-discovery.md). They use Authorization Code with PKCE, as do the CLI and Admin CLI. A sign-in callback carries a one-time code and state. Android uses a verified HTTPS App Link, standard iOS uses a verified HTTPS Universal Link (the independent SelfHosted target uses a private scheme), and WinUI and the CLIs bind temporary loopback listeners on `127.0.0.1`.

Native sign-in opens the deployment's external authorization UI. That UI may be the normal GAIA
frontend or a dedicated authentication portal; native clients do not depend on the chat experience.
The authorization UI is responsible for presenting the enabled email, passkey, Microsoft, Apple, Google, and
step-up methods. Native clients discover the authorization and token endpoints from OAuth metadata
instead of duplicating those provider protocols locally.

WinUI presents one **Sign in to GAIA** action and never receives an email password, Microsoft token, or
Apple assertion. Each explicit desktop sign-in sends a one-time `prompt=login` request so a browser-owned
GAIA Web session cannot silently select the desktop account after the desktop session was revoked. The
backend consumes that prompt before code completion and shows the hosted account chooser, where the user
can select email, passkey, Microsoft, Apple, Google, or another enabled method. The prompt does not recur on the
return authorization request, so it cannot create a redirect loop. Ordinary web navigation continues to
reuse its own healthy browser session.

The portal owns provider redirects and security policy; the native client does not duplicate Microsoft,
Apple, or Google protocol handling. Microsoft requests account selection, Apple controls its own
account-selection UI, and Google renders its official account-chooser button. Passwords and provider credentials remain entirely within the hosted
authorization surface.
After authentication, the
authorization portal posts the pending request through the Browser SDK's cookie and CSRF boundary,
then redirects the one-time code to the original `127.0.0.1` callback. A successful native sign-in
therefore returns to the app instead of navigating into the chat frontend. The loopback listener is the
desktop callback mechanism, not a public server: it validates state, exchanges the code with the PKCE
verifier, removes the query from the local completion page, and returns focus to WinUI. The system
browser may show the public GAIA provider callback briefly before the loopback callback; that is the
expected handoff. Browsers do not reliably permit a tab opened by an operating-system launcher to close
itself, so the completion page tells the user to return to GAIA and close the tab manually.

WinUI keeps only one pending interactive authorization attempt. Closing the browser cannot notify the
desktop process, so the native page provides an explicit cancel action. Choosing a different provider
also cancels the prior loopback listener and PKCE state before opening the replacement flow; a stale
callback from the abandoned browser tab cannot complete the new attempt.

Starting a new successful browser authentication replaces the previous browser authorization session
represented by that browser's refresh cookie. This prevents repeated native sign-ins from
leaving a growing set of active `gaia-web` sessions. Sessions created by other browsers or devices remain
independent and visible under Account Access until they expire or the user revokes them.

`API_BASE_URL` must identify the externally reachable canonical API and OAuth issuer whenever a native
client launches the system browser. `FRONTEND_BASE_URL` identifies the external authorization UI. A
public authorization UI must never receive a continuation whose API origin is `localhost`; mixing those
origins separates the browser cookie from the authorization endpoint and creates a login redirect loop.
Local development may use loopback for both values, or the same external HTTPS proxy for both.

Native clients keep access tokens in memory and store only refresh tokens in platform-protected
storage. Temporary network failure retains the refresh credential. An invalid grant, replay-revoked
session, explicit logout, or absolute expiry clears it. Client-side single-flight coordination reduces
normal refresh races; the backend's atomic rotation and replay detection remain authoritative.

Human WebSocket authentication follows the same credential boundary as HTTP: browser clients use
cookies and native clients send the access token in the `Authorization` header. Human access tokens are
never placed in WebSocket query strings, browser history, proxy URLs, or server access logs.

One-time authentication authority is database-backed. Authentication challenges, recovery
codes, refresh tokens, and other single-use artifacts are consumed with conditional updates. A
concurrent request that loses the consume race is treated as a replay and cannot create a second
session or credential. Refresh-token rotation revokes the old token and inserts its replacement
in one transaction.

Passkey usage is also monotonic: concurrent sign-ins cannot reduce the stored signature counter,
and an update cannot revive a revoked authenticator.

Account-access recovery uses optimistic state versions and short-lived operation claims. Email
verification, administrator decisions, cancellation, expiry, and completion are conditional
transitions. Completion updates the credential, revokes sessions and recovery authority, and
terminalizes the request in one application-owned transaction. Post-commit security events,
notifications, and email are durable effects with deterministic identifiers. An uncertain email
acknowledgement is retained as `outcome_unknown` instead of being sent again automatically.

`POST /oauth/token` supports only `authorization_code` and `refresh_token`. It never accepts passwords
or API keys. `/auth/login` remains the interactive first-party email/password route, while API keys
authenticate directly and capability-bound service delegation retains its dedicated endpoints.

## Auth Endpoints

The auth router currently exposes these primary routes:

- `POST /auth/login`
- `GET /auth/verify` (browser Microsoft callback compatibility)
- `GET /auth/apple/authorize`
- `POST /auth/apple/callback`
- `POST /auth/self-service-verification/start`
- `POST /auth/self-service-verification/msentra/complete`
- `POST /auth/logout`
- `GET /auth/session`
- `POST /auth/session/refresh`
- `GET /auth/sessions`
- `DELETE /auth/sessions/:sessionId`
- `POST /auth/sessions/revoke-others`
- `POST /auth/sessions/revoke-all`
- `GET /oauth/authorize`
- `POST /oauth/token`
- `POST /oauth/revoke`
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/jwks.json`
- `GET /auth/confirm`
- `POST /auth/forgot-password`
- `POST /auth/reset-password`

The auth router also exposes linked-identity routes:

- `POST /auth/link-tokens`
- `POST /auth/external-link-tokens`
- `POST /auth/external-links/complete`
- `GET /auth/discord/callback`
- `GET /auth/slack/callback`
- `GET /auth/telegram/callback`

Those linked-identity routes are documented in [Linked Identities](./linked-identities.md).

## Step-Up Verification for Sensitive Self-Service Actions

Destructive self-service actions require fresh proof of account control through step-up verification.

- It is **not** part of the normal login flow.
- It does **not** change how access tokens or refresh tokens are issued.
- It does **not** change ordinary authenticated API usage.

Instead, it is used only when a currently signed-in user needs fresh proof of control before a destructive action.

Current behavior:

- local email/password users re-enter their current password
- federated-only users complete a fresh Microsoft, Apple, or Google verification challenge

The federated step-up flow works like this:

1. The already-authenticated client starts a self-service verification challenge.
2. GAIA issues a short-lived challenge token.
3. The user completes a Microsoft, Apple, or Google verification ceremony.
4. GAIA validates that the provider identity matches one of the first-party identities currently linked to the signed-in GAIA account.
5. GAIA returns a short-lived one-time verification token bound to that specific linked provider account.
6. The client includes that token in the subsequent destructive action request.

If the verified Microsoft, Apple, or Google identity is unlinked before the destructive action is submitted, the verification token is no longer accepted.

At the moment, this flow is used for account deletion and duplicate-account cleanup. It is not required for ordinary sign-in.

## Assurance Foundation

Assurance policy separates account identity, authentication factors and the proof required for an action:

- `identity source`: how the canonical account is reached today, such as email/password or Microsoft Entra
- `factor`: a concrete proof mechanism such as password, passkey, TOTP, or API key
- `session assurance`: the current strength of the authenticated session
- `policy`: the required assurance level for a specific action

Configure assurance through:

- `auth.assurance.*` for action-to-assurance policy
- `auth.webauthn.*` for shared WebAuthn relying-party settings
- `auth.clients.web`, `auth.clients.mobile`, and `auth.clients.desktop` for cross-platform trust and capability flags

The `user_authenticators` registry stores each user's enrolled authenticators. Protected actions evaluate backend assurance policy using the authenticated session and any action-scoped proof. A frontend MFA flag does not authorize an action.

See [Assurance and Passkeys](./assurance-and-passkeys.md) for supported factors, action policies and client error handling.

## Passkey Step-Up

WebAuthn passkey ceremonies provide action-scoped proof for sensitive self-service operations.

Current behavior:

- authenticated users can enroll one or more passkeys from Account Access settings
- each passkey can optionally receive a GAIA-local nickname that is stored on the credential record itself
- passkey enrollment and sign-in method changes require a recent interactive session through the shared assurance policy, so API keys and stale bearer sessions cannot silently change factor state
- enrolled passkeys are stored in the shared `user_authenticators` registry
- operators can optionally restrict permitted passkey authenticators by AAGUID policy while keeping the default behavior as allow-all
- GAIA resolves friendly authenticator labels from a local AAGUID catalog that is synced from FIDO metadata sources instead of performing live lookups during requests
- passkeys approve destructive account actions through action-scoped verification tokens
- passkeys can also be used for primary sign-in when the web rollout flags are enabled
- the backend issues short-lived, action-scoped passkey verification tokens so a proof for duplicate cleanup cannot be replayed for account deletion
- both `singleDevice` and `multiDevice` passkeys are accepted; the stored device type and backup status are metadata for policy, UX, and audit visibility rather than separate login paths
- stored WebAuthn transport hints are rendered in product language in the UI, for example `internal` as `Built into a device` and `hybrid` as `Nearby device`, so the settings screen does not expose protocol jargon directly

The passkey step-up flow is:

1. The signed-in client starts a passkey step-up challenge for a specific action.
2. GAIA generates WebAuthn request options and stores the expected challenge server-side.
3. The browser completes the passkey assertion.
4. GAIA verifies the assertion against the enrolled authenticator and updates the signature counter.
5. GAIA issues a short-lived passkey verification token scoped to the requested action.
6. The client sends that token with the destructive action request.

This keeps passkey approvals server-enforced and one-time, rather than trusting the frontend to remember that a user already passed a stronger check.

## Passkey Sign-In

Users can sign in with an enrolled passkey.

Current behavior:

- the web client can start a usernameless WebAuthn authentication flow from the login page
- GAIA stores the login challenge server-side and resolves the target user from the returned credential ID after assertion verification
- successful passkey sign-in ends in the same authorization-session flow used by email/password and Microsoft sign-in
- successful passkey sign-in stamps the resulting GAIA session as `phishing_resistant`, and refresh-token rotation preserves that stronger session context
- restricted-access deployments still enforce the allowed-user policy before tokens are issued, even when the login starts from a passkey instead of an email form
- the backend never trusts any client-supplied email during passkey login; account resolution happens only through the stored credential registration in `user_authenticators`
- if the browser does not support WebAuthn, the passkey button stays gated by client capability checks and the existing email or federated login flows continue unchanged

The passkey sign-in flow is:

1. The unauthenticated client starts a passkey login challenge.
2. GAIA creates a short-lived anonymous challenge record and returns WebAuthn request options.
3. The browser completes the passkey assertion with a discoverable credential.
4. GAIA resolves the authenticator, verifies the assertion, and updates the signature counter.
5. GAIA checks the resolved user's account state and access policy.
6. GAIA creates the normal phishing-resistant authorization session.

Supported patterns today:

- local users can keep using password login, enroll passkeys later, and then choose either login path
- federated users can keep using Microsoft Entra, Apple, or Google as primary sign-in and may also add passkeys for step-up and sign-in when policy allows
- passkey login only works for accounts that already own an enrolled authenticator for this relying party; GAIA never auto-links a passkey to a user based on client input

Session outcomes today:

- password login produces a normal GAIA browser session and remains eligible for recent-auth based `elevated` checks
- federated login produces the same normal GAIA browser session model unless a stronger factor is added later
- passkey login produces a `phishing_resistant` GAIA session that downstream policy checks can use directly

Rollout flags:

- backend: `auth.webauthn.enabled`
- backend: `auth.clients.web.passkeyLoginEnabled`
- frontend: `VITE_GAIA_AUTH_PASSKEY_ENABLED`

## Assurance Enforcement

Protected request paths evaluate the configured assurance policy before applying a mutation.

Current enforced actions:

- self-service account deletion and duplicate-account resolution consume backend-validated proof according to the configured assurance level
- self-service API key creation checks assurance through the shared `AssuranceEvaluationService`
- identity-link token creation checks assurance through the same policy engine
- admin role changes and privileged user creation require the `admin_role_change` policy, which defaults to phishing-resistant assurance

An admin can use a passkey-authenticated GAIA session to satisfy the role-change policy. The backend evaluates assurance; frontend state does not authorize the mutation.

The important rule remains the same: controllers do not decide policy. They pass request context into the shared assurance services, and the backend either allows the action or fails closed with an explicit reason.

For a deeper implementation walkthrough, see [Assurance and Passkeys](./assurance-and-passkeys.md).

## Sign in with Microsoft

Use Microsoft Entra when your web, desktop, or mobile client wants to sign a real GAIA account owner into the platform.

The expected pattern is:

1. Start the centralized GAIA authorization flow for the registered client.
2. Complete Microsoft authentication on GAIA's login page.
3. Let GAIA finish the authorization-code or browser-cookie session flow.
4. Keep native refresh credentials in platform secure storage; browser credentials remain HttpOnly.

If the user is already signed into GAIA and wants to add Microsoft as another sign-in method, use the linked-identity flow described in [Linked Identities](./linked-identities.md).

## Sign in with Apple

### Prerequisites

- Create Apple Developer account
- Create a service identifier with the "Sign in with Apple" capability
- Create a key and note the key name, save the .p8 private key to a file

### Local setup

Choose a public HTTPS origin you control and follow [Test GAIA over HTTPS with NGINX and ngrok](./nginx.md). In Apple Developer, configure the Services ID with that hostname and the exact backend callback, for example `https://gaia.example.org/api/v1/auth/apple/callback`. Use the same URL for `APPLE_CALLBACK_URL`. If you change the origin or API prefix, update the registered return URL as well.

### Production Setup

Web and native clients use GAIA's centralized authorization page. Apple authentication completes on
that page and establishes the same GAIA authorization session as email, Microsoft, passkey, and TOTP.
The iOS app does not exchange an Apple identity token directly or maintain a separate Apple-backed
session. It receives only the one-time GAIA authorization code through its registered app callback
and exchanges that code with PKCE at `/oauth/token`.

For iOS distributions using Universal Links, register each HTTPS callback through
`AUTH_CLIENT_MOBILE_IOS_REDIRECT_URIS`. Release builds should use the stable production application
domain. A Debug build may use a stable development tunnel only when the same host is present in the
signed `applinks` entitlement and serves the matching AASA document. GAIA requires HTTPS, the exact
`/oauth/native/ios/callback` path, and no credentials, custom port, query, or fragment.

Serve `/.well-known/apple-app-site-association` from the public application domain with both the
`webcredentials` application ID and the path-restricted `applinks` callback. Add
`applinks:app.example.test` and the deployment's WebAuthn `webcredentials:` domain to the iOS
Associated Domains entitlement. Reverse proxies must route this exact well-known path before any
general hidden-file denial; GAIA's frontend nginx template includes that exception while continuing
to deny every other dot-prefixed path.

### Environment Variables

Add the following environment variables to your `.env` file or deployment environment.

- APPLE_TEAM_ID
  - Your membership team ID
- APPLE_KEY_ID
  - Key id from Apple Developer
- APPLE_CLIENT_ID
  - Service client ID
- APPLE_PRIVATE_KEY
  - Stringified version of the secret key from the Apple Developer `.p8` file
- APPLE_CALLBACK_URL
  - The registered public HTTPS return URL, ending with `/api/v1/auth/apple/callback`
- FRONTEND_SUCCESS_URL
  - URL to navigate to on successful auth
- ALLOWED_ORIGINS
  - Add `https://appleid.apple.com` and `http://localhost:3000`

## Forgot Password / Reset Password Setup

- Generate a HMAC-SHA256 key and set the value in `PASSWORD_RESET_TOKEN_HMAC_KEY`
  - For ex., use `node -e "console.log(require('crypto').randomBytes(64).toString('base64'))"` to generate a key

## Optional Turnstile Protection for Forgot Password

GAIA can optionally require Cloudflare Turnstile for `POST /auth/forgot-password` after repeated requests from the same IP.

- The endpoint still returns a generic response for unknown or ineligible accounts.
- Turnstile is not required on the first few requests.
- When the configured threshold is exceeded, the backend returns `403` with `code: turnstile_required` and frontend challenge details.
- The client then renders a Turnstile widget and resubmits the request with the challenge token.
- The backend validates the token server-side using Cloudflare Siteverify before sending another password-reset email.

This is additive hardening. It does not replace generic responses, route throttling, or normal email-delivery protections.


## Account DELETE requests

Account-management consumers upgrading their HTTP clients should follow the
[account DELETE request migration](../guides/account-delete-migration.md).

## Renewable human WebSocket authorization

GAIA enables `auth.websocketRenewal.enabled` by default. Supported clients automatically request renewal with the non-secret `authRenewal=1` socket parameter on human Live control, user-session and legacy Realtime connections. The selected model and the companion setting have no effect on renewal. Clients without this capability continue to reconnect with fresh credentials. Runner, bot and local-agent credentials retain their existing authorization flows.

To roll back new connections to authenticated reconnect, set `AUTH_WEBSOCKET_RENEWAL_ENABLED=false` in the bundled backend or set the following in a custom configuration and restart the backend. If an older configuration explicitly sets `false`, remove that override or set it to `true` to enable renewal.

```yaml
auth:
  websocketRenewal:
    enabled: false
```

The server sends `connection.auth.challenge` with connection ID, authority revision, authorization deadline and a signed challenge. After its normal credential refresh, the client exchanges that challenge at `POST /api/v1/auth/websocket/renewal` using the existing authenticated HTTP path. Browser cookie requests retain CSRF protection; native bearer authentication retains its existing validation. The response is non-cacheable and contains a short-lived purpose-specific grant, not a reusable API credential. The renewal flag gates new socket offers. Turning it off does not invalidate an existing signed challenge: its authenticated exchange remains available until expiry, subject to binding, session authority and revocation checks.

The client sends `connection.auth.renew` with a command ID and grant over the same socket. The server validates purpose, expiry, connection, route, nonce, user, authentication session, client and session revision, then checks current session authority before advancing the socket revision. `connection.auth.renewed` acknowledges that command and supplies the next challenge/deadline. Duplicate delivery of an accepted command returns the recorded acknowledgment without extending authority again. Concurrent obsolete authorization checks cannot close a successfully renewed connection.

The shared TypeScript `WebSocketRenewalClient` serializes renewal, bounds retries of the same uncertain command and disposes timers/grants when the connection ends. Browser refresh notifications feed that client. Challenges and grants stay in memory: never put them in URLs, logs or persistent client storage. Successful renewal preserves the logical call and media; logout, revocation, account/session changes, expiry or failed renewal still terminate unauthorized access. LiveKit participant-token recovery is a separate media mechanism.

See the [operations guide](../using-gaia/live/live-voice-operations.md) for startup, recovery and rollback, and the [qualification checklist](../using-gaia/live/live-voice-operations.md#qualification-checklist) for deployment-specific checks and limitations.
