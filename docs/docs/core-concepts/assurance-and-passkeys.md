---
sidebar_position: 2
---

# Assurance and Passkeys

GAIA evaluates assurance policy for sensitive actions and supports passkey enrollment, sign-in and action-scoped verification. This guide covers backend policy and client integration.

## Current Model

GAIA treats authentication as four separate concepts:

- `identity source`: how GAIA reaches the canonical account, such as email/password, Microsoft Entra, Apple, Google, or passkey-backed login
- `factor`: the concrete proof used in a ceremony, such as password or passkey
- `session assurance`: the current strength of the GAIA session after login or step-up
- `policy`: the required level for a protected action

The backend owns policy decisions. Frontend state can initiate a flow, but it cannot decide whether the action is allowed.

Two different configuration layers participate in that decision:

- `auth.totp.*` controls whether TOTP exists as a feature and how it behaves operationally
- `auth.assurance.actions.<action>.*` controls whether a given protected action trusts the current session or a presented proof

Those layers are related, but they do different jobs.

- `auth.totp.enabled = true` means GAIA may allow enrollment, login MFA, and step-up flows that use authenticator-app verification
- `auth.assurance.actions.totpDisable.allowTotp = false` means the specific `totp_disable` action will not accept TOTP or backup-code evidence as sufficient proof for that action

So the normal `auth.totp` section is capability and behavior configuration. The `totpDisable` assurance section is action policy.

## Current Coverage

GAIA currently uses the shared assurance services for:

- action-scoped policy evaluation driven by `auth.assurance.*`
- passkey enrollment, listing, revocation, login, and step-up verification
- self-service destructive actions such as account deletion and duplicate-account cleanup
- protected operations such as API-key creation, sign-in-method linking, admin role changes, and privileged user creation

The implementation is intentionally fail-closed. Protected routes only succeed when the shared assurance evaluator says the active session or presented step-up proof satisfies the configured requirement for that action.

Successful passkey enrollment, passkey revocation, password change, and TOTP disable also emit security notifications through the shared notification service. Those notifications are user-facing signals layered on top of the existing audit and assurance model; they are not the policy mechanism itself.

## Passkey Login Flow

The current WebAuthn sign-in flow is:

1. The client calls `POST /auth/passkeys/login/start`.
2. GAIA generates usernameless WebAuthn request options and stores the challenge as a short-lived anonymous auth-token record.
3. The browser completes `navigator.credentials.get(...)` using a discoverable credential.
4. GAIA resolves the enrolled authenticator by `credentialId` from `user_authenticators`.
5. GAIA verifies the assertion, updates the authenticator sign counter, and records passkey login success or failure as a security event.
6. GAIA checks the resolved user state and allowed-user policy.
7. GAIA issues a normal GAIA bearer token and refresh token, but stamps the session as `phishing_resistant` and `amr = ['passkey']`.

Important security properties:

- no client email is trusted during passkey login
- GAIA does not auto-link a passkey to a user during login
- failed passkey login falls back only to existing supported login methods; it does not invent a weaker recovery shortcut
- replayed or expired challenges fail server-side
- API-key derived bearer tokens are stamped as baseline `apiKey` sessions, so they cannot masquerade as fresh interactive bearer sessions during policy evaluation

## Passkey Metadata

Passkey information is stored in two layers:

- per-user credential records in `user_authenticators`
- a shared AAGUID catalog in `passkey_aaguid_catalog`

The per-user authenticator record stores the WebAuthn data returned during registration, including:

- `nickname`
- `deviceType`
- `backedUp`
- `transports`
- `signCount`
- `aaguid`

A nickname belongs to the user's authenticator record. It remains attached to that credential independently of shared authenticator metadata.

GAIA also stores the raw WebAuthn `transports` list, but the account-settings UI renders user-facing labels instead of the protocol terms.

- `internal` becomes `Built into a device`
- `hybrid` becomes `Nearby device`

That translation is deliberate.

- `internal` means the authenticator is built into some device platform, not necessarily the device currently rendering the settings screen
- `hybrid` means the passkey can participate in a nearby-device or cross-device approval flow, such as using a phone to approve sign-in on another machine

The shared AAGUID catalog stores friendly metadata that can be reused across many users and credentials, including:

- curated fallback names for common authenticators such as Windows Hello and 1Password
- FIDO MDS-backed metadata statements
- FIDO Convenience Metadata friendly names and provider logos when available

Those curated fallback entries are intentionally kept as a small built-in layer. They do not replace the database catalog, and they do not interfere with synced rows. They exist so GAIA can still produce stable labels before the first successful sync, during upstream outages, or when metadata ingestion is disabled.

This means examples like these are both expected and valid:

- a Windows platform passkey recorded as `singleDevice`
- a 1Password or similar synced passkey recorded as `multiDevice`

GAIA does not require separate logic for those two device classes today. They are both valid authenticators for enrollment, step-up, and login. The metadata is kept for audit, UX, and future policy decisions.

GAIA does not call FIDO metadata services during user-facing requests. Instead it syncs metadata into the local catalog and serves account-settings labels from the local database. That keeps passkey UX stable even if an upstream metadata service is slow or temporarily unavailable.

## Session Assurance Behavior

Current session behavior is:

- password login yields a normal GAIA session with password as the recorded auth method
- federated login yields a normal GAIA session with federated auth as the recorded method
- password or federated login can require a second TOTP step when authenticator-app verification is enabled, allowed for login, and configured as required for enrolled users
- successful TOTP login completion yields an `elevated` GAIA session with `amr` showing the primary login method plus `totp` or `backup_code`
- passkey login yields a `phishing_resistant` GAIA session with passkey as the recorded auth method
- API-key derived bearer token exchange yields a `baseline` GAIA session with `amr = ['apiKey']`, which means it is authenticated but not treated as a fresh interactive user login for step-up policy
- refresh-token rotation preserves the stronger passkey session context instead of silently downgrading it

That lets policy checks distinguish a passkey-authenticated session from a normal bearer session later.

### Stored Session Level Versus Effective Action Level

GAIA uses assurance in two related but different ways on each request:

- `session level stored in token`: the durable assurance context stamped into the GAIA bearer or refresh token when the session is issued
- `effective level for the current action`: the level the assurance evaluator treats as satisfied for this specific request after considering token claims, auth methods, and recent-auth freshness

This distinction matters because a normal interactive sign-in and a passkey-backed sign-in are not the same kind of session.

- a normal password or federated login is usually stored as a `baseline` session
- a TOTP-completed login is stored as an `elevated` session
- a passkey login is stored as a `phishing_resistant` session

But for some protected actions, the evaluator can treat a fresh normal bearer session as effectively `elevated` for that request even though the stored session level is still `baseline`.

That means:

- GAIA is not rewriting the user's token into a permanently stronger session just because they signed in a minute ago
- GAIA is allowing recent-auth protected actions to succeed while the login is still inside the freshness window
- once that freshness window expires, the same `baseline` session falls back to baseline behavior for future `elevated` checks

This is why a first-time passkey enrollment can be allowed immediately after a fresh password or federated login without pretending that the session is already passkey-grade.

### Where Each Level Is Used

In the current implementation, `baseline`, `elevated`, and `phishing_resistant` are used in two different ways:

- as the caller's current session or proof strength
- as the required level configured for a protected action

Current practical use of each level is:

- `baseline`
	This is the floor. It is what GAIA falls back to when the caller is authenticated but does not have fresh enough interactive proof for an `elevated` action. API-key-derived bearer sessions are also treated as baseline for assurance purposes.
- `elevated`
	This is the current default threshold for sensitive self-service actions. It is used for account deletion, duplicate resolution, API-key creation, identity linking, TOTP disable, and TOTP recovery-code regeneration unless overridden in config.
- `phishing_resistant`
	This is the current default threshold for the strongest admin mutations. It is used for admin role changes, admin API-key creation, admin user deletion, and admin allowlist writes unless overridden in config.

One important nuance is that `baseline` is not currently the default required level for protected actions in the shipped config. It is mainly the evaluator's current-state result when a caller is authenticated but has not met a stronger threshold.

### Freshness

For recent-auth based `elevated` checks, GAIA treats a bearer session as fresh when the bearer token `iat` claim is still within `auth.assurance.recentAuthMaxAgeMinutes`.

The current request path is:

1. auth middleware validates the GAIA bearer token
2. middleware copies the token `iat` into `req.authIssuedAt`
3. `AssuranceEvaluationService` compares `Date.now()` against that timestamp
4. if the age exceeds the configured window, the session is no longer considered fresh enough for recent-auth elevation

There is no separate freshness table or new persistence model for this. It is derived from the active GAIA bearer token that the request is carrying.

With the default config, that means:

- a bearer session issued 5 minutes ago is still fresh enough for an `elevated` recent-auth action
- a bearer session issued 20 minutes ago is stale for an `elevated` recent-auth action
- a fresh password or federated login can satisfy an `elevated` action without changing the stored token session level from `baseline`
- a passkey-authenticated session can still satisfy actions that require `phishing_resistant`
- an API-key-derived session does not become fresh just because it is new; it is still treated as a non-interactive baseline context

Protected settings must present proof options that the account actually owns. A GAIA password field
is valid only for an account with a verified local email/password identity. Federated-only accounts
do not have a GAIA password, and GAIA never collects a Google, Microsoft, or Apple password. If their
GAIA session is stale, they use passkey step-up or return through the hosted GAIA sign-in flow; the
identity provider performs its own authentication and GAIA receives only the resulting proof.

So the practical rule is:

- `baseline` stored in the token means “authenticated session exists`
- `elevated` for the current action can mean “recent interactive login is still fresh enough`
- `phishing_resistant` means stronger proof such as passkey-backed authentication or step-up

That is intentional and is not a downgrade in security. It is the mechanism that lets GAIA support secure first-time enrollment and other sensitive self-service actions without requiring a user to already have an extra factor enrolled before they are allowed to add one.

Current assurance config knobs are:

- `auth.assurance.enabled`
- `auth.assurance.recentAuthMaxAgeMinutes`
- `auth.assurance.actions.<action>.requiredLevel`
- `auth.assurance.actions.<action>.allowApiKey`

An action requirement can also narrow API-key callers further with:

- `auth.assurance.actions.<action>.apiKeyAllowedPrincipalClasses`
- `auth.assurance.actions.<action>.apiKeyAllowedRoles`

TOTP-management actions use dedicated assurance policies:

- `auth.assurance.actions.totpDisable.*`
- `auth.assurance.actions.totpRecoveryCodesRegeneration.*`

Use the shared `auth.assurance` settings for recent-authentication policy. The removed `auth.accountDeletion.reauthMaxAgeMinutes` setting is not evaluated.

### Principal Classes Versus Levels

`requiredLevel` and `apiKeyAllowedPrincipalClasses` are not alternatives. They answer different questions.

- `requiredLevel` asks: how strong must the proof be?
- `principalClass` asks: what kind of actor is calling this action?

Current assurance levels are:

- `baseline`: authenticated, but not strong enough for sensitive recent-auth actions
- `elevated`: recent interactive sign-in or equivalent strong enough proof for high-risk self-service actions
- `phishing_resistant`: passkey-grade proof suitable for the strongest actions

Current principal classes are:

- `end_user`: normal user account
- `admin_user`: admin or owner account
- `service_account`: service-type principal

GAIA derives principal class from the authenticated subject shape:

- if `type === 'service'`, the caller is a `service_account`
- else if `role === 'admin'` or `role === 'owner'`, the caller is an `admin_user`
- else if `role === 'user'`, the caller is an `end_user`

In request evaluation, principal classes matter only for API-key policy gates today. The evaluator first checks whether API keys are allowed at all. If they are, it can then restrict which classes or roles may use API-key-backed access for that action.

That means a rule like this:

- `allowApiKey: true`
- `apiKeyAllowedPrincipalClasses: [admin_user]`

does not mean admins bypass assurance entirely. It means only admin-class API-key callers are even eligible to try that route. They still must satisfy the action's required level semantics as implemented by the assurance evaluator.

For the new TOTP-management actions, the defaults are stricter:

- `allowApiKey: false`
- `allowTotp: false`
- `requiredLevel: elevated`

So principal classes do not usually come into play there, because API-key sessions are rejected before class filtering matters.

## Current Protected Actions

The current built-in action defaults are:

- `admin_credential_management`: `phishing_resistant` by default; used by Admin frontend and
  `gaia-admin` credential and Bot Service mutations

- `account_deletion`: `elevated`
- `duplicate_resolution`: `elevated`
- `api_key_creation`: `elevated`
- `identity_linking`: `elevated`
- `totp_disable`: `elevated`
- `totp_recovery_codes_regeneration`: `elevated`
- `admin_account_access_recovery_approval`: `phishing_resistant`
- `admin_role_change`: `phishing_resistant`
- `admin_credential_management`: `phishing_resistant`
- `admin_user_deletion`: `phishing_resistant`
- `admin_allowlist_write`: `phishing_resistant`

These defaults come from the assurance policy configuration and service mapping, not from frontend code.

`admin_credential_management` is intentionally narrower than the generic action schema. Its
`requiredLevel` accepts only `elevated` or `phishing_resistant`, and API-key principals are always
rejected. The SDK exposes typed `AssuranceChallengeDetails`, allowing Admin clients to distinguish
recent-login reauthentication from passkey verification without guessing from error text.

## Recovery And Break-Glass Approval

Locked-out account recovery has a separate flow from authenticated self-service actions.

Current behavior:

- public recovery requests are email-based and delayed
- recovery links do not immediately restore access; they expose status until the delay finishes
- privileged recoveries for `admin` and `owner` accounts require a separate operator approval step
- that approval is mapped to `admin_account_access_recovery_approval`
- the default policy for that action is `phishing_resistant`, so a passkey-grade admin session is required to approve or reject the request

This gives GAIA a break-glass path without making admin recovery equivalent to ordinary inbox possession.

Initial-owner recovery is a separate deployment-authority procedure. It is available only when
bootstrap is permanently sealed and no active owner can sign in, and it runs through the offline
backend `owner:recover` command. It does not use account-access recovery approval and does not make
passkey enrollment mandatory unless the configured management assurance policy requires it. See
[Initial Owner Bootstrap](../deployment/owner-bootstrap.md#offline-owner-recovery).

## Frontend Integration Contract

Browser and native clients must handle the backend's assurance response before retrying a protected action.

The important rule is:

- the client does not set `baseline`, `elevated`, or `phishing_resistant`
- the backend sets those values when it issues or validates the GAIA session
- the client only presents credentials and responds to API results

### What The Client Must Send

For normal authenticated API calls, a frontend sends one of these:

- a GAIA bearer token in `Authorization: Bearer <accessToken>`
- or the GAIA session cookies for same-origin browser flows

Sensitive actions may require an action-scoped one-time verification token. Send it in the location defined by the endpoint contract. TOTP removal, identity unlinking and admin allowlist mutations accept `X-Passkey-Verification-Token`. Other operations use JSON properties such as:

- `passkeyVerificationToken`
- `totpVerificationToken`
- other action-specific verification tokens where applicable

Those step-up tokens are not general session replacements. They are short-lived proof artifacts tied to one action family.

### How Assurance Gets Set

The backend sets assurance during login or step-up completion.

Examples:

1. Password login succeeds.
2. GAIA issues a normal bearer session and records password in `amr`.
3. If login also requires TOTP and the user completes it, GAIA upgrades the issued session to `elevated`.
4. If the user signs in with a passkey, GAIA issues a `phishing_resistant` session.
5. If a service exchanges an API key for a bearer token, GAIA issues a `baseline` session with `amr = ['apiKey']`.

The client does not choose the assurance level in any of those cases.

### How Protected API Calls Work

The normal client pattern is:

1. Call the protected API with the current bearer token or cookie-backed session.
2. If the request succeeds, nothing special is needed.
3. If the request fails with `403` and `code = assurance_required`, inspect whether the frontend supports an inline step-up path for that action.
4. If it does, complete the step-up flow and retry the original request with the returned verification token.
5. If it does not, tell the user to sign in again and retry.

The backend remains the source of truth. The client is only handling the ceremony.

### Example: Identity Linking From A Custom Frontend

The practical flow for another frontend is:

1. Call `POST /auth/link-tokens` with the GAIA session.
2. If GAIA accepts the request, continue to the provider redirect flow.
3. If GAIA returns `403` with `code = assurance_required`, decide whether to offer inline passkey verification.
4. If the user has a passkey and the frontend supports WebAuthn step-up:
5. Call `POST /auth/passkeys/step-up/start` with `action = identity_linking`.
6. Complete the browser WebAuthn assertion ceremony.
7. Call `POST /auth/passkeys/step-up/complete` with the assertion response.
8. Receive `verificationToken` from GAIA.
9. Retry `POST /auth/link-tokens` and include `passkeyVerificationToken` in the body.

If the frontend does not support inline passkey step-up, ask the user to sign in again and retry later.

### What Another Frontend Does Not Need To Do

Another client does not need to:

- calculate current assurance level locally
- parse JWT claims to make authorization decisions locally
- mirror assurance policy logic from the backend config
- guess whether a session is still fresh enough based on its own timers

Those decisions belong to the backend evaluator.

The client can read token claims for display or debugging if it wants, but it should not treat them as a substitute for the API result.

### Client guidance {#jarvis-guidance}

A client must:

1. Store and send the GAIA access token or rely on GAIA cookies.
2. Handle `assurance_required` explicitly.
3. Offer inline passkey step-up for supported actions when a passkey is available.
4. Fall back to “sign in again and retry” for protected actions that do not yet have inline step-up implemented.

A client may require a fresh sign-in instead of implementing inline step-up. In either case, the backend evaluates the proof when the action is retried.

## Client Implementation Playbook

Use the following request and error-handling flow when implementing a GAIA client.

The pattern is the same whether the client is:

- a web frontend
- a desktop app that calls the GAIA API directly
- a mobile app that uses the same backend

What changes is the login ceremony and how the app stores or forwards the GAIA session.

### Core Rule

Every client should treat GAIA as the source of truth for:

- who the user is
- what the current session assurance level is
- whether a protected action is allowed right now

The client should not try to locally decide that a session is `elevated` or `phishing_resistant` just because it remembers how the user signed in.

### Minimum Capabilities Every Client Needs

Every client should be able to:

1. sign the user in through one supported GAIA login path
2. store or forward the resulting GAIA session
3. call GAIA APIs with that session
4. handle `401` by re-authenticating
5. handle `403` with `code = assurance_required` by either:
6. doing an inline step-up flow for the requested action
7. or telling the user to sign in again and retry

That is the entire high-level contract.

### Standard Login Flow For Any Client

The simplest safe login sequence is:

1. Start one of the supported login methods:
	- email and password
	- Microsoft Entra
	- Apple
	- passkey where supported
2. Let GAIA complete the login ceremony.
3. Receive the GAIA session:
	- bearer token and refresh token
	- or cookie-backed browser session for same-origin web clients
4. Use that GAIA session for future API calls.

The client does not need to ask what assurance level it got before making normal API calls. It can just call the API and let the backend enforce policy.

### Calling Normal APIs

For ordinary authenticated API calls:

1. Send `Authorization: Bearer <accessToken>` if the client is token-based.
2. Or send same-origin browser requests with GAIA cookies if the app uses cookie-backed auth.
3. If GAIA returns `401`, refresh the session or send the user through login again.
4. If GAIA returns success, continue normally.

No extra assurance logic is needed client-side for normal reads and writes.

### Calling Protected APIs

For protected actions such as identity linking, TOTP disable, or destructive self-service:

1. Call the protected endpoint with the current GAIA session.
2. If the request succeeds, continue normally.
3. If the request returns `403` and `code = assurance_required`, decide whether the client supports an inline step-up UX for that action.
4. If the client supports inline step-up, run the action-specific proof flow and retry the same request with the returned verification token.
5. If the client does not support inline step-up, tell the user to sign in again and retry.

This means a client can be correct before it becomes fancy.

### Typical Step-Up Retry Pattern

The normal passkey-based retry loop is:

1. Call the protected API.
2. Receive `403` with `code = assurance_required`.
3. Call `POST /auth/passkeys/step-up/start` with the relevant action.
4. Run the browser or platform passkey ceremony.
5. Call `POST /auth/passkeys/step-up/complete`.
6. Receive a short-lived `verificationToken`.
7. Retry the original protected request with the proof. For TOTP removal and identity unlinking, send `X-Passkey-Verification-Token` without a request body. For operations such as identity linking or recovery-code regeneration, retain the documented `passkeyVerificationToken` JSON property. Admin allowlist mutations also use the verification header.

See the [account DELETE migration](../guides/account-delete-migration.md) when updating existing clients.

Examples of actions that use this pattern today include:

- `identity_linking`
- `totp_disable`
- `totp_recovery_codes_regeneration`
- some destructive self-service flows

### What Different Client Types Usually Do

#### Browser SPA

Typical approach:

1. Use bearer tokens or same-origin cookies.
2. Use WebAuthn directly for passkey login and passkey step-up.
3. Handle `assurance_required` inline where the UX matters.

This is the easiest client type because the browser can directly run WebAuthn.

#### Desktop App

Typical approach:

1. Either embed a browser-based auth surface or use a system browser login flow.
2. Receive the GAIA tokens or session after the login callback completes.
3. Call the same GAIA APIs as the web frontend.
4. If the desktop shell can run WebAuthn or delegate to a browser-capable surface, it can support inline passkey step-up.
5. Otherwise, it should fall back to “sign in again and retry” for protected actions.

The important part is that the desktop app still follows the same API contract. The login surface may differ, but the protected-action handling does not.

#### Mobile App

Typical approach:

1. Use a supported in-app or system-browser login path.
2. Store the resulting GAIA session securely using the platform’s secure storage primitives.
3. Call the same GAIA APIs as other clients.
4. If the mobile platform supports passkey ceremonies for the app’s auth surface, it can implement inline passkey step-up.
5. If not, it should use the safe fallback of re-authentication.

Again, the backend contract is the same. Only the client ceremony differs.

### Recommended First Version For A New Client

If you are building a new client and want the lowest-risk implementation order, do this:

1. Implement login.
2. Implement authenticated API calls.
3. Handle `401` by returning to the configured sign-in flow.
4. Handle `403` with `code = assurance_required` by showing “sign in again and retry.”
5. Ship that first if needed.
6. Later, add inline passkey step-up for the actions where smoother UX matters.

That sequencing is usually the best engineering tradeoff. It keeps the first client correct without requiring every advanced assurance UX on day one.

### Example End-To-End Client Story

Here is the simplest full client story:

1. The user signs in with password, Microsoft, Apple, Google, or passkey.
2. The client stores the resulting GAIA session.
3. The client calls normal GAIA APIs using that session.
4. The user later attempts a protected action such as linking another identity.
5. GAIA either accepts the request immediately or returns `assurance_required`.
6. The client either:
	- performs inline step-up and retries
	- or asks the user to sign in again and retry
7. GAIA makes the final policy decision.

That is the core pattern every client should follow.

## Example Flows

### Example: Baseline Session

1. A service exchanges an API key for a bearer token.
2. GAIA marks the session as baseline with `amr = ['apiKey']`.
3. The caller invokes a protected self-service action like `totp_disable`.
4. The assurance evaluator rejects the request because API-key sessions are not allowed for that action.

This is a baseline authenticated session, but it is not an acceptable interactive proof for the action.

### Example: Elevated Session From Recent Sign-In

1. A user signs in with password or federated login.
2. The backend issues a bearer token.
3. The user opens settings and immediately starts an identity-linking or account-deletion flow.
4. If the bearer token `iat` is still within `auth.assurance.recentAuthMaxAgeMinutes`, the evaluator treats that bearer session as elevated for recent-auth checks.
5. The action can proceed if its policy requires only `elevated`.

This is why the freshness window matters. The same bearer session may satisfy the action at minute 5 and fail it at minute 20.

### Example: Elevated Session From TOTP Login

1. A user signs in with password or federated login.
2. GAIA requires authenticator-app verification for login.
3. The user completes the TOTP challenge.
4. GAIA issues a session stamped as `elevated` with `amr` including `totp` or `backup_code`.

That session can satisfy actions that allow TOTP-derived elevated assurance. It cannot satisfy an action whose policy sets `allowTotp: false`.

### Example: Phishing-Resistant Session

1. A user signs in with a passkey.
2. GAIA issues a session stamped as `phishing_resistant` with `amr = ['passkey']`.
3. The user performs an admin action such as role change or admin API-key creation.
4. The assurance evaluator allows the action if the policy requires `phishing_resistant`.

This is the strongest current path because the session itself already carries passkey-grade assurance.

### Example: Stale Session Recovered With Passkey Step-Up

1. A user signed in with password earlier in the day.
2. The bearer session is now older than `auth.assurance.recentAuthMaxAgeMinutes`.
3. The user tries to disable TOTP or regenerate recovery codes.
4. The request fails the fresh-session check for `elevated`.
5. If the user has a passkey, GAIA starts an action-scoped passkey step-up.
6. The passkey verification succeeds.
7. GAIA mints a one-time verification token scoped to that exact action.
8. The UI retries the protected action with that token.
9. The backend accepts the action and consumes the token.

This is the new Phase 5.5 path for stale-session TOTP management.

### Example: Stale Identity Linking Recovered With Passkey Step-Up

1. A user signed in earlier with password, Microsoft, Apple, or Google.
2. The session is now too old to satisfy the `identity_linking` fresh-session requirement.
3. The user tries to link another sign-in method or unlink an existing linked identity.
4. The backend rejects the first attempt with `code = assurance_required`.
5. If the user has an enrolled passkey, the UI offers inline passkey verification for the same action.
6. GAIA verifies the WebAuthn assertion and issues a one-time `passkey_step_up_verification` token scoped to `identity_linking`.
7. The UI retries the original link or unlink request with that token.
8. The backend validates that the token belongs to the same user and that its requested action is exactly `identity_linking`.
9. The backend marks the token used and then allows the original operation.

If the user has no enrolled passkey, GAIA does not offer inline recovery for this path and instead requires a fresh sign-in before retry.

## TOTP management policy {#what-changed-in-phase-55}

Disabling TOTP and regenerating recovery codes use the `totp_disable` and
`totp_recovery_codes_regeneration` assurance actions. Both default to:

- `requiredLevel = elevated`
- `allowTotp = false`
- `allowApiKey = false`

Stale sessions are rejected until the caller provides acceptable fresh proof.
The web and admin clients offer inline passkey verification when available;
otherwise, the user must sign in again before retrying.

## Step-Up for Sensitive Actions

GAIA intentionally does not let a raw WebAuthn assertion directly delete an account or perform another destructive action.

The current step-up pattern is:

1. Start a passkey challenge for a specific action.
2. Verify the passkey assertion server-side.
3. Mint a short-lived, one-time verification token scoped to that action.
4. Require the actual destructive endpoint to consume that token.

This prevents a valid step-up for one action from being replayed against another action.

For `identity_linking`, this means a passkey step-up that was minted to link or unlink identities cannot be replayed against account deletion, duplicate resolution, or TOTP-management actions.

## Authenticator App Verification

GAIA supports authenticator-app TOTP as an optional fallback factor.

Current TOTP behavior is:

- enrollment is available only to already-authenticated GAIA users; GAIA does not treat email OTP as the same thing as authenticator-app TOTP
- the enrollment flow issues a short-lived challenge, returns both an `otpauth://` URI and the raw secret, and requires a successful code verification before the factor is persisted
- the account-settings UI renders both a QR code and a manual secret so setup still works when scanning is unavailable; no special vendor registration is required because standard authenticator apps already understand the `otpauth://` URI format
- recovery codes are generated server-side, stored only as hashes, and shown only at enrollment or regeneration time
- previously generated recovery codes cannot be retrieved later; generating a new set replaces the old one and requires fresh assurance
- TOTP can be used for login MFA and action step-up only when the relevant config and action policy allow it
- if an action sets `allowTotp: false`, the shared assurance evaluator rejects TOTP or backup-code proofs even if the code itself is valid
- repeated invalid authenticator-app or backup-code submissions are counted per user within `auth.totp.lockoutWindowMinutes`; once `auth.totp.maxFailedAttempts` is reached, GAIA blocks further TOTP verification attempts until that window expires and records the block as a security event

### TOTP Management Protection

Authenticator lifecycle changes require their configured assurance action before a mutation is applied.

Current behavior is:

- disabling authenticator-app verification requires fresh assurance
- regenerating recovery codes requires fresh assurance
- both actions default to `requiredLevel = elevated`
- both actions default to `allowTotp: false`

That last rule is intentional. A factor cannot be trusted to manage its own removal or to approve replacement recovery material for itself. In practice that means a user cannot satisfy these actions by entering a TOTP code or backup code tied to the same authenticator they are changing.

There is one important nuance. `allowTotp: false` is meant to block TOTP-only approval evidence, such as a standalone TOTP or backup-code step-up being used to authorize the change. It does not invalidate a fresh normal sign-in session that included a primary factor such as password or federated login and also happened to include TOTP during login.

The least-annoying secure flow is:

1. if the current browser session is still fresh enough, GAIA allows the action immediately
2. if the session is stale and the user has a passkey, the UI offers inline passkey verification and retries the action automatically after the step-up succeeds
3. if the session is stale and no passkey is available, the UI tells the user to sign in again and retry

Passkeys are therefore optional for TOTP management. A user does not need to enroll a passkey to disable TOTP or regenerate recovery codes. They only need acceptable fresh assurance for the action. A passkey is just the smoothest inline way to re-establish that assurance when one is already available.

The passkey step-up is action-scoped. GAIA mints a one-time verification token for either `totp_disable` or `totp_recovery_codes_regeneration`, and the protected endpoint consumes only a token that matches that exact action.

Relevant config knobs are:

- `auth.totp.enabled`
- `auth.totp.secretEncryptionKey`
- `auth.totp.allowForLogin`
- `auth.totp.allowForStepUp`
- `auth.totp.requireForLocalLoginWhenEnrolled`
- `auth.totp.requireForFederatedLoginWhenEnrolled`
- `auth.totp.backupCodesEnabled`
- `auth.totp.backupCodeCount`
- `auth.totp.maxFailedAttempts`
- `auth.totp.lockoutWindowMinutes`
- `auth.assurance.actions.<action>.allowTotp`
- `auth.clients.<client>.totpEnabled`

## Password Change

GAIA supports an authenticated password-change flow for local email/password accounts.

Current behavior is:

- only accounts with a GAIA-managed email identity and stored password can use this flow
- federated-only accounts do not get a GAIA password-change path because Microsoft, Apple, and Google credentials remain managed by those providers
- the caller must be in an interactive user session; API-key-backed sessions are rejected
- the caller must provide the current password
- the new password must differ from the current password
- successful password change revokes all authorization sessions and advances the account-wide
  session version so every client must sign in again
- forgotten-password cases still use the existing reset-by-email flow instead of this authenticated settings action

This is intentionally different from TOTP management.

- TOTP disable and recovery-code regeneration can use inline passkey verification because the goal is to re-establish recent assurance for a settings mutation
- password change already requires the current password itself, so the local password acts as the fresh proof for the action

The practical rule is:

1. if you know the current password, use authenticated password change from Account Access
2. if you do not know the current password, use the standard password reset flow from sign-in

The default policy for this action is `requiredLevel = elevated` with `allowTotp = false`.

That means GAIA does not treat a standalone TOTP-only proof as sufficient for local password rotation, but a normal recent interactive session plus current-password verification remains valid.

`auth.totp.secretEncryptionKey` is used to encrypt TOTP shared secrets before they are stored. When `auth.totp.enabled` is true, this key must be set explicitly. GAIA no longer falls back to `auth.jwtSecret` for TOTP secret storage.

Easy ways to generate a suitable key are:

- PowerShell: `[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Minimum 0 -Maximum 256 }))`
- Node.js: `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`
- OpenSSL: `openssl rand -base64 32`

Operational notes:

- keep the key stable across backend restarts and deployments
- do not rotate it casually, because existing enrolled TOTP secrets will no longer decrypt after a key change
- store it as `AUTH_TOTP_SECRET_ENCRYPTION_KEY` in the deployment environment rather than committing a literal key to config files

## Admin Enforcement

Admin role changes and other privileged admin mutations use the same assurance policy service.

With the default config:

- `auth.assurance.actions.adminRoleChange.requiredLevel = phishing_resistant`
- `auth.assurance.actions.adminCredentialManagement.requiredLevel = phishing_resistant`
- `auth.assurance.actions.adminUserDeletion.requiredLevel = phishing_resistant`
- `auth.assurance.actions.adminAllowlistWrite.requiredLevel = phishing_resistant`

The Admin credential-management policy can be selected explicitly:

```env
# Recommended internet-facing default
AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL=phishing_resistant

# Simpler trusted/self-hosted installation
AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL=elevated
AUTH_ASSURANCE_RECENT_AUTH_MAX_AGE_MINUTES=15
```

That means the clean current admin step-up path is:

1. the admin starts a protected operation
2. GAIA returns typed challenge details when the current session is insufficient
3. `phishing_resistant` uses one-time action-scoped passkey verification
4. `elevated` accepts a fresh interactive session or sends a stale session through reauthentication
5. the admin confirms the operation again after redirected reauthentication

This reuses the shared assurance model instead of adding a one-off admin-only MFA system.

Admin credential management never permits API-key principals. This is enforced independently of
configuration so a long-lived credential cannot mint, rotate, or revoke another long-lived
credential. Future Entra authentication-context validation may provide phishing-resistant
federated evidence, but ordinary Microsoft login is not inferred to provide it today.

## Unsupported Clients

Clients that do not support WebAuthn are not forced into passkeys.

Today:

- passkey UI is behind explicit feature flags
- the web client checks `PublicKeyCredential` support before starting a passkey ceremony
- password and federated login flows remain available when enabled
- mobile and desktop passkey flags remain separate from web passkey flags

That keeps current non-WebAuthn clients working while passkeys roll out incrementally.
