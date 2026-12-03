---
sidebar_position: 1
---

# Linked Identities

GAIA separates canonical account ownership from linked external identities.

- The canonical account is `User`.
- Each sign-in method or external platform identity is a `UserIdentity`.
- A `UserIdentity` is keyed by `provider` and `providerUserId`.

Each identity can also store provider-facing labels so the UI can show something human-readable without confusing it with the canonical GAIA user record.

- `providerUserId`: immutable provider ID
- `providerUsername`: provider handle or account name when available
- `providerDisplayName`: provider display label when it is distinct from the handle

Examples:

- Discord:
	- `providerUserId`: numeric Discord user ID
	- `providerUsername`: Discord handle such as `sample_handle`
	- `providerDisplayName`: profile name such as `Sample Display Name`
- Slack:
	- `providerUserId`: Slack user ID
	- `providerDisplayName`: Slack OpenID `name`
	- `providerUsername`: usually unset unless a separate account handle is available from the provider
- Telegram:
	- `providerUserId`: Telegram user ID
	- `providerUsername`: Telegram username when the account has one
	- `providerDisplayName`: Telegram OIDC `name` claim when present

This model lets one GAIA user have multiple ways to authenticate and multiple messaging surfaces.

For first-party providers, the real uniqueness rule is `provider + providerUserId`, not just `provider` alone. That means one canonical GAIA user can intentionally keep multiple Microsoft identities linked at the same time as long as each Microsoft account has a different immutable Entra subject.

## Identity Types

There are two important categories of identities.

### First-Party Authentication Identities

These are used to sign the account owner directly into GAIA.

- `email`
- `msentra`
- `apple`

These identities exist to authenticate the real account owner in first-party clients such as the GAIA web app, mobile app, desktop app, or any direct client you control.

### External Transport Identities

These are used to route messages from external platforms into the canonical GAIA account.

- `discord`
- `slack`
- `telegram`
- other custom external providers

These identities are usually not the source of truth for account ownership. They are linked messaging surfaces.

## Design Rule

The practical rule is:

- First-party clients authenticate into GAIA directly.
- External platforms attach to that same account as linked identities.
- GAIA never auto-links a first-party identity onto an existing canonical account just because the emails match.
- First-party linking is always an explicit authenticated action from settings or another trusted first-party surface.
- A future public username, if introduced, should be treated as a profile namespace feature, not as an auth identity key.

For applications built on GAIA:

- the web app, mobile app, desktop app, and direct API clients are canonical-account surfaces
- Discord, Slack, and Telegram are messaging surfaces for that same account

## Standard Identity Linking Flow

This is the normal flow when a user already has a GAIA account and wants to add another identity.

### Supported Link Targets

- Microsoft Entra
- Apple
- Discord
- Slack
- Telegram

These linked identities are attached to the same canonical `User`.

### Flow

1. The user is already authenticated in GAIA.
2. The client calls `POST /auth/link-tokens`.
3. GAIA creates an `identity_link` token.
4. The user completes the provider-specific flow.
5. GAIA attaches the identity to the same canonical `User`.

### Microsoft Link

The Microsoft link flow is:

1. The client requests `POST /auth/link-tokens` with `provider=msentra`.
2. GAIA returns a `linkToken` and `linkUrl`.
3. The frontend stores the link token.
4. After Microsoft sign-in completes, the frontend calls `POST /auth/link/msentra/verify`.
5. GAIA links the `msentra` identity to the existing canonical user.

If the same Microsoft identity is already linked elsewhere, or if the Microsoft sign-in email belongs to a different canonical GAIA user, GAIA rejects the operation instead of merging accounts automatically.

One GAIA account can link multiple Microsoft accounts with distinct immutable provider subjects, for example a work account and a personal account.

### Apple Link

The Apple link flow is:

1. The client requests `POST /auth/link-tokens` with `provider=apple`.
2. GAIA returns an Apple authorization URL.
3. The user completes the Apple authorize flow.
4. Apple redirects to `POST /auth/apple/callback`.
5. GAIA validates the Apple identity and links it to the authenticated canonical user referenced by the link token.

Apple and Google linking follow the same rule as Microsoft: no email-based auto-merge, and no silent attachment to another canonical user.

### Discord Link

The Discord link flow is:

1. The client requests `POST /auth/link-tokens` with `provider=discord`.
2. GAIA returns a Discord authorization URL.
3. The user authorizes in Discord.
4. Discord redirects to `GET /auth/discord/callback`.
5. GAIA completes the link and attaches the Discord identity to the existing canonical user.

During Discord linking, GAIA stores:

- the Discord numeric user ID as `providerUserId`
- the Discord handle as `providerUsername`
- the Discord display name as `providerDisplayName` when present

If the user starts in the app first and links Discord later, no placeholder user is needed.

Discord linking requires `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`. The callback may be
set explicitly with `DISCORD_CALLBACK_URL` or derived from the public API base URL. GAIA rejects
the link request before creating a durable link token when the Discord client credentials are
missing; it never emits an authorization URL with an empty client ID. An **Invalid Form Body**
page from Discord therefore indicates stale deployment configuration or an older backend image,
not a callback-URI mismatch. Verify the runtime Secret and restart API processes after changing
environment-backed provider settings.

### Slack Link

The Slack link flow is:

1. The client requests `POST /auth/link-tokens` with `provider=slack`.
2. GAIA returns a Slack authorization URL.
3. The user completes Sign in with Slack.
4. Slack redirects to `GET /auth/slack/callback`.
5. GAIA completes the link and attaches the Slack identity to the existing canonical user.

During Slack linking, GAIA stores:

- the Slack user ID as `providerUserId`
- the Slack OpenID `name` as `providerDisplayName`

Slack usually does not expose a separate Discord-style public handle in this flow, so `providerUsername` may be empty.

This is a standard linked-identity flow for an existing GAIA account. It does not require a placeholder user.

### Telegram Link

The Telegram link flow is:

1. The client requests `POST /auth/link-tokens` with `provider=telegram`.
2. GAIA returns a Telegram authorization URL.
3. The user completes the Telegram OIDC sign-in flow.
4. Telegram redirects to `GET /auth/telegram/callback`.
5. GAIA validates the Telegram ID token and attaches the Telegram identity to the existing canonical user.

During Telegram linking, GAIA stores:

- the Telegram user ID as `providerUserId`
- the Telegram `preferred_username` claim as `providerUsername` when present
- the Telegram `name` claim as `providerDisplayName` when present

This is a standard linked-identity flow for an existing GAIA account. It does not require a placeholder user.

#### Telegram Setup Checklist

To make Telegram linking work, configure the Telegram side in `@BotFather`:

1. Create or choose the bot that represents your application.
2. Open `@BotFather` and go to `Bot Settings` -> `Web Login`.
3. Add your allowed frontend origin, for example `https://app.example.com`.
4. Add your exact GAIA backend callback URL, for example `https://api.example.com/api/v1/auth/telegram/callback`.
5. Copy the Telegram `Client ID` and `Client Secret`.
6. Configure those values in GAIA under `auth.providers.telegram`.

For the authoritative Telegram OIDC and login details, see the official Telegram documentation:

- https://core.telegram.org/bots/telegram-login

## Linked Accounts Settings Behavior

The Linked Accounts settings page reflects the identity model directly.

- The primary line prefers `providerDisplayName`, then `providerUsername`, then email, then `providerUserId`.
- The secondary line shows the provider handle when it differs from the display name, otherwise it falls back to email or the provider ID.
- A provider is shown as linked only when the current user payload includes a matching `UserIdentity` row. Starting an OAuth flow or receiving a callback URL is not enough by itself.

This is why Discord can show both a display name and a handle, while Slack may only show a single main name plus the provider ID.

Telegram behaves similarly when a username exists, but may only have a display name if the Telegram account does not expose a username.

Users can currently:

- add a GAIA-native email/password sign-in method from settings
- link Microsoft, Apple, and Google as additional sign-in methods from settings
- link multiple Microsoft, Apple, or Google identities when each provider account is distinct
- unlink Microsoft, Apple, and Google when another usable sign-in method still exists
- link supported external providers from settings
- unlink supported external providers from settings

Discord users can also start an unlink from chat with `!unlink`. That command only creates a short-lived confirmation URL. The actual unlink still happens in Account Access after the user is signed into GAIA and satisfies the `identity_linking` assurance policy.

For providers with multiple linked identities, the settings UI renders each linked account separately inside the same provider card so each one can be reviewed and unlinked independently.

Users cannot use this surface to casually remove foundational identities such as:

- `email`
- `service`

GAIA also blocks removing the last remaining usable first-party sign-in method from the account.

When a user adds email/password to an existing federated account, GAIA sends a confirmation email first. The password-based sign-in path is not usable until that email identity is confirmed.

## External Identity Claim Flow

Claiming is different from normal linking.

Use a claim when an external identity already exists because the user first contacted GAIA through a bot or external messaging platform.

### Flow

1. A privileged actor calls `POST /auth/external-link-tokens`.
2. GAIA creates an `identity_claim` token for a specific external `provider` and `providerUserId`.
3. GAIA returns a `claimUrl` that points to the normal GAIA login page.
4. The user signs in through a first-party GAIA login method.
5. The frontend completes the claim through `POST /auth/external-links/complete`.
6. GAIA moves the external identity onto the target canonical user.

This is how a Discord-first, Slack-first, or Telegram-first user becomes attached to a durable GAIA account.

### Claim Restrictions

External claim tokens are only allowed for external-style providers. They are intentionally rejected for:

- `email`
- `msentra`
- `apple`
- `service`

Claim tokens can only be issued by a privileged actor such as an admin, owner, or service user.

## Duplicate Real-Account Conflicts

GAIA currently does not merge duplicate real canonical accounts automatically.

If a first-party provider sign-in collides with an existing GAIA account that was created through another sign-in method, GAIA returns a conflict-style error and requires the user to:

1. sign in with an existing GAIA sign-in method
2. link the new first-party provider explicitly from settings

Placeholder external users created for bot-first flows are still claimable because they are not treated as real canonical-account owners.

## Bot-Initiated Claim Flow

This is the supported flow when a person starts from Discord, Slack, or Telegram before linking that external account in GAIA.

### Step 1: User Messages the Bot First

When a bot receives a normal message, it calls the linked-identity exchange endpoint:

- `POST /auth/external-session-exchanges` with a scoped bot service key

The exchange returns one of two results:

- `{ linked: true, user: { id }, access_token, token_type, expires_in }` when the external identity is already linked to an active canonical GAIA user.
- `{ linked: false }` when the external identity is missing, inactive, or only belongs to an old external-only placeholder.

Normal bot commands and AI calls are allowed only for linked identities. If the lookup returns `linked: false`, the bot does not create a user, does not mint a user token, and does not call chat, run, conversation, tool, or memory APIs. It tells the person to link their external account first.

### Step 2: User Starts Linking From The Bot

The link command remains available before linking:

- Discord: `!link`
- Slack: `!link`
- Telegram: `/link` or `!link`

The bot calls:

- `POST /auth/external-link-tokens`

GAIA creates an `identity_claim` token for the external `provider` and `providerUserId`, then returns a `claimUrl` that points to the normal GAIA login page.

Discord unlinking uses the same trust pattern in reverse. `!unlink` creates an `identity_unlink` token and a confirmation URL. The backend removes the Discord `UserIdentity` only after the user opens Account Access, confirms the action, and proves control of the matching GAIA account.

### Step 3: User Signs Into GAIA

The user signs in through a first-party GAIA login method:

- email and password
- Microsoft Entra
- Apple

This establishes the durable canonical GAIA account. The frontend stores the incoming `claimToken` and `claimProvider` from the claim URL, then completes the claim after successful login through `POST /auth/external-links/complete`.

### Step 4: GAIA Attaches The External Identity

GAIA attaches the Discord, Slack, or Telegram identity to the authenticated canonical user.

If the external identity belongs to an older provisional placeholder user from a previous deployment model, GAIA can:

1. move the identity to the target canonical user
2. update the provider cache entry
3. purge placeholder-owned data
4. delete the placeholder user

Placeholder users are treated as provisional state, not durable account identity, and lookup-only bot runtime treats them as unlinked.

### Step 5: Future Bot Messages Resolve To The Canonical User

After the claim completes, future bot messages call the scoped external-session exchange. GAIA resolves the linked identity internally and returns a 15-minute delegated token for the canonical user with the bot service and issuing key recorded as actor authority. The service key never receives arbitrary cross-user token authority, and revoking that key invalidates delegated sessions immediately.

## App-First Flow

Use this flow when the user starts in the GAIA app.

### Web or App First, Then Discord Link

1. The user signs in through email, Microsoft, Apple, or Google.
2. The user is now authenticated as the canonical GAIA account.
3. The client requests `POST /auth/link-tokens` for `discord`.
4. The user authorizes Discord.
5. GAIA attaches the Discord identity to the same user.

No placeholder account is created in this case.

### Web or App First, Then Microsoft Link

If a user originally signed in with email and later wants to add Microsoft:

1. The client requests `POST /auth/link-tokens` for `msentra`.
2. The frontend completes Microsoft sign-in.
3. The frontend calls `POST /auth/link/msentra/verify`.
4. GAIA attaches the Microsoft identity to the same canonical account.

## Bot Resolution Path

Bots do not own account resolution logic themselves. They call the dedicated auth exchange and use the returned delegated token only after the external identity is linked. Runtime bots never call an Admin endpoint.

The runtime route is:

- `POST /auth/external-session-exchanges` with a scoped bot service key

The bot sends:

- `provider`
- `providerUserId`

The backend returns `linked: true` with a user ID only when the identity belongs to an active, non-placeholder canonical GAIA user. Old external-only placeholder users are treated as unlinked so they must go through the claim flow.

The legacy create-on-miss route is:

- `POST /admin/external-user-resolutions`

The bot sends:

- `provider`
- `providerUserId`
- `username`

The backend uses a cache-backed resolver:

- in-memory: single-instance deployments
- Redis-backed: multi-instance deployments

If the identity exists, the legacy resolver returns the owning canonical user. If it does not exist, the legacy resolver provisions a placeholder user and identity. Bot runtime should use the lookup-only route instead so external messaging does not create full GAIA users implicitly.

For bot-initiated linking, bots generate a claim URL with the link command so the external platform user can attach that identity to an existing GAIA account.

## Important Runtime Semantics

- Explicit bearer auth takes precedence over cookie auth during authenticated flows.
- External claim tokens are only issuable by privileged actors.
- External claims are for transport-style identities, not first-party auth identities.
- Once linked or claimed, Discord, Slack, Telegram, and the GAIA app become surfaces for the same user.
- Delegated API-key token minting is still used at runtime, but only after lookup confirms that the external identity is linked to a real canonical GAIA user.
- A local development bypass for unlinked bot messages is not the default because it creates a different user context than production. Prefer linking a local test Discord, Slack, or Telegram account to a seeded development GAIA user.

## Recommended Product Model

Applications should follow this account model:

1. The canonical account lives in GAIA.
2. First-party clients sign into GAIA directly.
3. Email, Microsoft, Apple, and Google are first-party authentication methods.
4. Discord, Slack, and Telegram are linked messaging identities.
5. If a user starts on an external platform first, let them claim that identity into a canonical GAIA account before enabling normal assistant access.

This gives you one durable user model, one permissions boundary, and multiple client surfaces that all map to the same account.
