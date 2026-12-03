---
sidebar_position: 1
---

# Account Access

The Account Access area in Settings is where a user manages the identities and authenticators tied to one canonical GAIA account.

This page is the operational view of the identity model described in the core concepts docs.

## Current Account Identity

GAIA clients show the current account's canonical display name and email in their settings or
`auth status` surface. This identity comes from GAIA's authenticated `/users/me` resource. It is
not inferred from access-token claims, a Microsoft, Apple, or Google account used to sign in, or a linked
integration account.

The displayed identity is kept only in client session state. It is refreshed after sign-in and
profile changes, and cleared immediately on logout or session invalidation. A temporary network
failure may make identity verification unavailable, but it does not revoke an otherwise valid
local session or erase native and CLI credentials.

The canonical account email is independent from linked sign-in identities. Signing in with, linking,
or unlinking Google, Microsoft, or Apple never silently replaces it. Session lists separately show
the provider that authenticated each session, such as **Authenticated with Google**, without treating
that provider address as the account's contact and recovery authority.

## Changing The Canonical Account Email

In the React client, open **Settings → Profile → Account email → Change email**. The workflow uses the sign-in identities linked to this GAIA account.

1. Choose a different verified email from the account's existing email, Google, Microsoft, or Apple
   sign-in identities and complete recent authentication. A fresh interactive session, current
   password, passkey step-up, TOTP, backup code, or linked-provider reauthentication may satisfy the
   deployment's `account_email_change` assurance policy.
2. GAIA reserves the normalized target address and emails a one-time confirmation link. The current
   canonical email and login remain unchanged while confirmation is pending.
3. Opening the link proves control of the new mailbox. It does not sign the browser in or restore a
   session.
4. GAIA atomically changes `users.email`, moves a verified email/password identity only when it
   exactly matched the former canonical email, consumes the reservation, queues old/new security
   notices, and revokes every authorization session except the initiating session.
5. If the initiating session has expired or was revoked, every remaining session is revoked instead.

An arbitrary mailbox cannot be entered directly. Link and verify it as a sign-in method first; this
keeps canonical recovery authority anchored to an identity the account already controls. The server
rechecks that the selected identity still belongs to the user when the confirmation link is opened,
so unlinking it cancels its eligibility. Target addresses already owned by another canonical account, verified first-party identity, or
active reservation are rejected with the same generic unavailable response. Provider identities
owned by the same GAIA user do not bypass mailbox confirmation. Resending rotates the token, so only
the newest email link remains valid; cancellation and expiry release the reservation immediately.

The password option is shown only when the account has a verified GAIA email/password sign-in
identity. It means the password managed by GAIA for that identity. Federated-only accounts have no
GAIA password, and users must never enter a Google, Microsoft, or Apple password into GAIA. Those
accounts use a still-recent GAIA session, passkey step-up, or the hosted **Sign in to GAIA again**
flow. Reauthentication proves control of an existing sign-in method; mailbox confirmation separately
proves control of the selected new account email.

The confirmation page removes the token from browser history before submitting it. Clients continue
showing the old address until confirmation succeeds, then refresh `/users/me`. Notification delivery
is retried durably and cannot roll back a completed identity change.

### Deployments Without Outbound Email

Account email changes require delivery even when Google, Microsoft, Apple, a passkey, TOTP, or a
GAIA password recently authorized the request. Those methods prove control of the current account;
only the emailed link proves control of the selected new mailbox.

When the deployment disables outbound email, clients show the canonical address but disable the
change and resend actions with a deployment explanation. A pending request remains visible and can
still be cancelled. A confirmation link that was delivered before mail was disabled remains valid
until it expires. Linking and unlinking federated identities continues to work, but GAIA never
silently promotes one of their email claims into canonical recovery authority.

## What Users Manage Here

In the React client, open **Settings → Account Access** to review signed-in sessions, manage sign-in methods and authenticators, or link external messaging accounts. **Settings → Profile** contains the account email and any pending email change. **Settings → Account** contains account deletion and duplicate cleanup. Other clients can arrange these controls differently.

## Passkeys

Passkeys are WebAuthn authenticators owned by the current GAIA user.

Users can:

- enroll one or more passkeys
- add or edit a GAIA-local nickname for each passkey
- remove a passkey they no longer want to use
- use enrolled passkeys for sensitive self-service approvals
- use passkeys for primary sign-in when the web app and backend enable passkey sign-in

Successful passkey enrollment and passkey removal now also create in-app security notifications for the account owner.

The settings UI prefers a friendly authenticator name when the passkey AAGUID catalog recognizes the device or provider. Otherwise it falls back to a generic label plus any user-provided nickname.

### First Passkey Enrollment

The first passkey enrollment case is intentionally supported even when the user has no passkey or authenticator app enrolled yet.

Current behavior:

- if the user has just completed a fresh interactive sign-in, GAIA can treat that session as strong enough for the `identity_linking` recent-auth requirement and allow first-time passkey enrollment
- if that session is now stale, GAIA does not invent a weaker bypass just because the user has no existing passkey to step up with
- in the stale case, the user must sign in again and retry the enrollment while the recent-auth window is still valid

This is the secure bootstrap path for passkeys. It lets a legitimate user add their first strong factor after a recent sign-in, but it does not weaken the stale-session rules for later attempts.

## Sign-In Methods

Sign-in methods are first-party identities that authenticate the real account owner into GAIA.

Current first-party sign-in methods are:

- Email and password
- Microsoft Entra
- Apple
- Google

Users can add new first-party sign-in methods only from an already authenticated GAIA session. GAIA does not auto-attach a first-party identity to an existing account just because an email address matches.

If the session is stale and the user has an enrolled passkey, GAIA can ask for inline passkey verification before linking or unlinking sign-in methods and connected accounts. That keeps the user in Account Access instead of forcing a full re-sign-in loop for normal stale-session cases.

If the session is stale and the user does not have an enrolled passkey, GAIA does not invent a weaker shortcut. The user must sign in again and then retry the link or unlink action.

### Multiple Microsoft Accounts

GAIA supports linking more than one Microsoft account to the same canonical GAIA user.

For example, one GAIA account can use both a work Microsoft account and a personal Microsoft account for sign-in.

Important behavior:

- each linked Microsoft account remains a distinct identity
- the identity key is the Microsoft provider plus the immutable Microsoft subject, not just the provider name
- the settings UI renders linked Microsoft identities separately inside the same Microsoft card
- each linked Microsoft identity can be unlinked independently
- GAIA still blocks removing the last remaining usable first-party sign-in method from the account

The login page still shows a single Microsoft sign-in option. That is expected. Microsoft handles account selection during sign-in, and GAIA resolves the correct linked identity from the returned provider user ID.

### Email Sign-In Notes

If a user adds email/password sign-in to an account that previously used only federated sign-in methods, GAIA sends a confirmation email first.

The email/password sign-in path is not considered usable until that email identity is confirmed.

If a confirmed email/password sign-in method exists, Account Access also exposes authenticated password change.

Important behavior:

- this is only for GAIA-managed local passwords
- Microsoft, Apple, and Google credentials remain managed by those identity providers
- the user must know the current password to use this settings flow
- if the user forgot the current password, they must use the normal password reset flow from sign-in instead
- successful password change revokes every authorization session and advances the account-wide
  session version so all clients sign in again

Successful password changes and forgot-password completion also advance the account's
authentication-session version. Existing bearer, refresh, browser, CLI, delegated bot, WebSocket,
and local-agent sessions stop authorizing requests. Independent API keys and linked sign-in methods
remain credentials and should be reviewed separately after a suspected compromise.

Successful password change also creates an in-app security notification.

## Example User Flows

These examples describe the normal user-visible paths through Account Access and sign-in ownership management.

### Email And Password Sign-In

Typical flow:

1. The user signs in with their GAIA-managed email address and password.
2. If authenticator-app verification is enabled and required, GAIA prompts for TOTP or a recovery code.
3. After successful login, the user lands in the product with a GAIA session bound to the canonical account.
4. From Account Access, the user can later change the GAIA-managed password if that email identity is already confirmed.

If the user forgot the current password:

1. The user starts the standard forgot-password flow from the sign-in page.
2. GAIA verifies the reset flow through the inbox-backed password reset path.
3. Account Access is not used as a substitute for forgot-password recovery.

Owners have two additional database-authority procedures for emergencies. `owner:reset-password`
resets an existing active owner's established local password when inbox recovery is unavailable;
`owner:recover` creates a new owner only when no usable owner remains. Both require the API and
workers to be stopped and are documented in [Initial Owner Bootstrap](../deployment/owner-bootstrap.md).

### Microsoft Sign-In

Typical flow:

1. The user selects Microsoft sign-in on the login page.
2. Microsoft handles account selection and the interactive login ceremony.
3. GAIA receives the Microsoft subject and maps it to a previously linked Microsoft identity.
4. The user is signed into the same canonical GAIA account that owns that linked Microsoft identity.

If the account has more than one linked Microsoft identity:

1. The login page still shows one Microsoft option.
2. Microsoft decides which Microsoft account completed the login.
3. GAIA resolves the exact linked identity from the returned immutable provider subject.

### Apple Sign-In

Typical flow:

1. The user selects Apple sign-in on the login page.
2. Apple completes the interactive login ceremony.
3. GAIA maps the returned Apple subject to the already linked Apple identity.
4. The user enters the same canonical GAIA account rather than creating a second account automatically.

### Linking A New Email Sign-In Method

Typical flow:

1. The user signs into GAIA with an existing first-party method such as Microsoft, Apple, or Google.
2. In Account Access, the user adds email/password sign-in.
3. GAIA sends a confirmation email for that new email identity.
4. The new local sign-in method becomes usable only after confirmation.

### Linking Another Microsoft, Apple, Or Google Sign-In Method

Typical flow:

1. The user opens Account Access while already authenticated.
2. The user chooses to add another Microsoft, Apple, or Google sign-in method.
3. If the current session still satisfies the `identity_linking` assurance policy, GAIA creates a short-lived, provider-scoped link transaction.
4. If the session is stale and the user has a passkey, the UI offers inline passkey verification first.
5. If the session is stale and the user does not have a passkey, GAIA tells the user to sign in again and retry.
6. After the provider flow completes, the new provider identity is attached explicitly to the same canonical GAIA account.

Primary sign-in and identity linking deliberately use different entry points. Native primary sign-in
always uses hosted `/login` and returns a GAIA authorization code through PKCE. Linking never goes
through `/login` and never creates or switches a GAIA session:

- Browser clients use the provider flow returned for their installation.
- For a discovered native server, Microsoft and Google return `hosted_provider`. The app opens the server's hosted linking page. Other browser-based providers return `provider_redirect`. The account-linking transaction has its own exact return URI.
- Windows receives the result on `http://127.0.0.1:<port>/account-access/callback`. Android uses its verified HTTPS App Link. iOS uses its registered app scheme or the HTTPS Universal Link for that distribution. Each return is bound to app-generated state. [Native client discovery and callback registration](../deployment/native-server-discovery.md).
- Microsoft completion can report `linked` or `already_linked` for an identity belonging to the same GAIA user. Repeating the link leaves one identity record. An identity owned by a different user cannot be transferred by linking.

The link transaction is bound to the current GAIA user, authorization session, client, provider,
return target, expiry, and assurance evidence. A provider credential is verified before the token is
consumed. The one-time token claim and identity attachment commit in one database transaction, so a
failed attachment leaves the token reusable for a clean retry while concurrent completions have one
winner. Replay, callback mismatch, identity collision, or removing the last sign-in method causes no
identity mutation.

WinUI can list, enroll, and remove passkeys from its Account Access page. Enrollment starts a
short-lived Account Access action and opens GAIA's hosted WebAuthn surface because the ceremony must
execute on GAIA's configured relying-party origin. The browser receives only the one-time action
token, never the desktop access or refresh token, and returns bounded status to the exact dynamic
loopback callback. The same scoped flow can satisfy stale identity-linking assurance with an existing
passkey without routing through generic `/login` or replacing the desktop session.

### Linking Discord, Slack, Or Telegram

Typical flow:

1. The user opens Account Access while already authenticated.
2. The user clicks to link Discord, Slack, or Telegram.
3. GAIA creates an action-scoped identity link token and returns the provider authorization URL.
4. The browser leaves GAIA for the external provider authorization flow.
5. After the callback completes, the external account is attached to the canonical GAIA account as a connected account, not as account ownership.

Stale-session behavior:

1. If the session is fresh enough, the provider redirect starts immediately.
2. If the session is stale and the user has a passkey, the UI offers inline passkey verification and then retries the same link action.
3. If the session is stale and the user has no passkey, the user must sign in again before retrying.

### Unlinking A Sign-In Method Or Connected Account

Typical flow:

1. The user opens Account Access and chooses a linked sign-in method or connected external account to remove.
2. GAIA evaluates whether the current session satisfies the `identity_linking` policy.
3. If the session is fresh enough, the unlink succeeds immediately.
4. If the session is stale and the user has a passkey, the UI offers inline passkey verification and retries the unlink with a one-time verification token.
5. If the session is stale and the user has no passkey, the user must sign in again and retry.
6. GAIA still blocks removal of the last usable first-party sign-in method.

Discord users can also start a connected-account unlink from chat with `!unlink`. That command creates a short-lived confirmation URL only; opening it does not remove the account. Account Access shows the pending unlink, requires explicit confirmation, applies the same `identity_linking` assurance policy, and removes only the Discord identity that belongs to the signed-in GAIA user.

### Passkey Sign-In

Typical flow:

1. The user selects passkey sign-in.
2. The browser completes the WebAuthn assertion ceremony with a discoverable credential.
3. GAIA resolves the enrolled authenticator and maps it to the owning GAIA user.
4. GAIA issues a phishing-resistant session for the canonical account.

### First Passkey Enrollment Versus Passkey Sign-In

These two flows solve different problems:

- first passkey enrollment uses a fresh existing session to prove the already signed-in user is allowed to add a passkey
- passkey sign-in uses the passkey itself as the authentication ceremony and yields a phishing-resistant session

So a user does not need to already have a passkey in order to satisfy first-time passkey enrollment. They need a fresh interactive GAIA login. After the passkey exists, later passkey sign-in and passkey step-up flows can provide stronger assurance directly.

### Authenticator App And Recovery Code Flow

Typical flow:

1. The user signs in with a first-party sign-in method.
2. The user enrolls an authenticator app from Account Access.
3. GAIA returns the QR code and manual secret and requires a successful verification code before persisting the factor.
4. GAIA shows recovery codes once during enrollment or regeneration.

For disable or regeneration:

1. If the session is fresh enough, the action completes.
2. If the session is stale and the user has a passkey, the UI offers inline passkey verification.
3. If the session is stale and the user has no passkey, the user must sign in again.

## Authenticator App And Recovery Codes

If authenticator-app verification is enabled for the client, Account Access also lets users:

- enroll an authenticator app
- save one-time recovery codes during setup
- regenerate recovery codes
- disable authenticator-app verification

Important behavior:

- recovery codes are shown only when first generated or regenerated
- old recovery codes are revoked when a new set is created
- disabling authenticator-app verification or regenerating recovery codes requires a recent sign-in
- if the session is stale and the user has a passkey, the UI offers inline passkey verification instead of forcing a full sign-out first
- if no passkey is available, the user must sign in again before retrying the action

GAIA intentionally does not let TOTP or backup codes approve those lifecycle changes for the same authenticator being changed.

When a user disables authenticator-app verification successfully, GAIA also creates an in-app security notification.

## Locked-Out Recovery

Authenticated factor management and locked-out recovery use separate flows.

If a user loses access to their passkeys, authenticator app, password flow, or federated provider access, they can start an account-access recovery flow from the recovery page.

Important behavior:

- recovery is intentionally delayed instead of being instant
- recovery still requires access to the account email inbox
- administrator and owner recoveries require privileged approval before they can complete
- the original emailed link is rotated after first verification, and privileged approval sends a fresh continuation link so stale emailed tokens do not stay authoritative longer than necessary
- repeated failed or blocked recovery activity can place the request into a temporary recovery lock state before another attempt is allowed
- the recovery link can be revisited to monitor status, cancel the request, or finish the flow when it becomes ready
- completing recovery revokes existing sessions, passkeys, TOTP authenticators, and TOTP recovery codes before restoring access with a fresh email/password sign-in path
- privileged approval decisions also create in-app notifications for approved and rejected recovery requests

This means locked-out recovery is treated as a security-sensitive replacement of account factors, not as a weaker alternate login shortcut.

### Recovery Request Types

The recovery page currently offers these user-visible tracks:

- `I lost all sign-in factors`: use this when the user has effectively lost all practical ways to authenticate, such as passkeys plus authenticator app plus a usable password or federated route.
- `I lost my passkey device`: use this when the user primarily lost WebAuthn access but still needs the same high-friction delayed recovery path because the passkey was a strong factor.
- `I lost my authenticator app`: use this when the user lost TOTP access and cannot complete the normal TOTP challenge path anymore.
- `My federated provider is unavailable`: use this when the account depends on a linked Microsoft, Apple, or Google sign-in path that the user cannot currently use.
- `I need to replace my password-based access`: use this when the user no longer has workable password-based access and cannot safely recover through the normal sign-in flow.

Important implementation note:

- these options are all validated and audited server-side
- each option produces a distinct `recoveryType` in audit history, emails, and admin review
- today they all enter the same hardened delayed recovery state machine rather than five unrelated recovery engines
- the difference is the declared cause, the audit label, and the operator context, not a weaker or faster bypass for one option versus another
- privileged operator break-glass is not a separate public dropdown option; it is the stricter policy automatically applied when the target account is an `admin` or `owner`

That means the options are covered, but intentionally conservative: every one of them still goes through delayed email-backed recovery, auditing, token rotation, abuse detection, and temporary lock enforcement so recovery never becomes easier than the factor being replaced.

## Security Notifications

Account Access creates in-app notifications for the account-security events listed below.

Current notifications in this area are:

- passkey enrolled
- passkey revoked
- password changed
- TOTP disabled
- account-access recovery approved
- account-access recovery rejected

These notifications complement audit history and email-based recovery communication. They do not replace those controls.

## Connected External Accounts

Connected external accounts are not first-party ownership methods. They connect external messaging or collaboration surfaces to the same canonical GAIA account.

Current external account types include:

- Discord
- Slack
- Telegram

These identities route bot or conversation activity to the user account without changing who owns the GAIA account itself.

## Destructive Self-Service Actions

In the React client, **Settings → Account** offers two self-service actions:

- recoverable account deletion
- duplicate-account cleanup

For these actions, GAIA requires fresh proof of control.

- email/password accounts re-enter the current password
- passkey-enabled accounts can approve with a passkey
- federated-only accounts complete a fresh Microsoft, Apple, or Google verification ceremony

When a federated verification succeeds, GAIA issues a short-lived verification token tied to the specific linked provider account that completed the proof. If that linked identity is removed before the destructive action is submitted, the verification token is no longer accepted.

## Safety Rules

The current Account Access surface follows these rules:

- users cannot casually remove the last usable first-party sign-in method
- passkey and sign-in-method lifecycle changes require a recent interactive session under the assurance policy
- TOTP disable and recovery-code regeneration require fresh assurance and may trigger inline passkey verification
- destructive actions require fresh verification rather than trusting an old session alone
- locked-out recovery uses delayed email-based recovery, and privileged accounts add a phishing-resistant approval requirement on top
- linked first-party identities are always attached explicitly, never by silent email-based merging

For the architectural model behind these behaviors, see:

- [Authentication](../core-concepts/auth.md)
- [Linked Identities](../core-concepts/linked-identities.md)
- [Account Deletion and Duplicate Account Resolution](../core-concepts/account-deletion.md)
