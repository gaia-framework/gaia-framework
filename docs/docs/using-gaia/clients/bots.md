---
sidebar_position: 1
---

# Bots

Use the [GAIA bots](https://github.com/gaia-framework/gaia-bots) to connect your messaging platform to a GAIA backend. Each bot handles platform events and delivery. GAIA manages the linked user, conversation, Runs and tool execution.

## Available bot clients

| Platform | How a user links to GAIA | Platform setup |
| --- | --- | --- |
| Discord | Open a private chat with the bot and send `!link`. | [Discord permissions, commands and voice](https://github.com/gaia-framework/gaia-bots/blob/main/docs/platforms.md#discord) |
| Slack | Send `!link` in a direct message to the app. | [Slack app and event configuration](https://github.com/gaia-framework/gaia-bots/blob/main/docs/platforms.md#slack) |
| Telegram | Start a private chat and send `/link`. | [Telegram setup](https://github.com/gaia-framework/gaia-bots/blob/main/docs/platforms.md#telegram) |

Use a reachable GAIA backend, a scoped Bot Service key and separate platform credentials for each adapter you enable. [Bot configuration](https://github.com/gaia-framework/gaia-bots/blob/main/docs/configuration.md).

## How Bots Work

At a high level:

1. The bot authenticates with its messaging platform (Discord, Telegram, etc.).
2. Incoming user messages are mapped to a linked GAIA user through the external platform identity.
3. If the platform identity is not linked, the bot asks the user to link their GAIA account first.
4. If the platform identity is linked, the bot mints a short-lived delegated user token with its service API key.
5. The bot forwards the user input to GAIA as that canonical user.
6. GAIA processes the message, performs LLM inference and any required tool calls.
7. The bot receives the AI-generated response and sends it back to the platform.

Bots are external client surfaces for existing GAIA users. They should not create full GAIA users just because someone sends a message from Discord, Slack, or Telegram.

## Linked Identity Requirement

GAIA bot runtime uses a linked-account-first model.

Normal chat, run, conversation, memory, tool, and assistant calls require the external platform account to be linked to a canonical GAIA user. The bot checks that relationship through:

```http
POST /auth/external-session-exchanges
```

When the lookup returns `linked: false`, the bot does not mint a user token and does not call normal GAIA APIs. Instead, it returns a link prompt.

Supported link commands:

- Discord: `!link`
- Slack: `!link`
- Telegram: `/link` or `!link`

The link command is allowed before the platform account is linked. It creates a claim URL through:

```http
POST /auth/external-link-tokens
```

The user opens that URL, signs into GAIA through a first-party method, and GAIA attaches the external identity to the signed-in canonical account. After that, bot messages resolve to the same GAIA user the person uses in the web, desktop, mobile, CLI, or other first-party clients.

Discord also supports `!unlink`. The command does not immediately remove the identity from chat. It creates a short-lived confirmation URL through:

```http
POST /auth/external-unlink-tokens
```

The user opens that URL, confirms the unlink in Account Access, and must satisfy the same `identity_linking` assurance policy used by normal Account Access unlinking. If the session is stale and the user has a passkey, GAIA can complete the unlink after passkey verification. The backend removes only the Discord identity that matches the confirmation token and the signed-in GAIA account.

## Delegated User Tokens

The Admin dashboard creates a dedicated Bot Service and displays its scoped API key once. With the default `phishing_resistant` credential policy, enroll a passkey from Admin **Security** and verify the protected action with it. A trusted self-hosted operator can instead configure `AUTH_ASSURANCE_ADMIN_CREDENTIAL_MANAGEMENT_REQUIRED_LEVEL=elevated`; a fresh interactive Admin login then satisfies the operation, while a stale session must sign in again. Put the resulting scoped key in `GAIA_FRAMEWORK_API_KEY`; never put a passkey, Admin bearer, personal key, owner key, or broad admin key in the bot environment.

GAIA Admin is a provisioning client, not a bot runtime dependency. Operators may keep it on a
private management origin, run it on demand through an approved HTTPS origin, or use the
`elevated` policy for a trusted self-hosted installation. An on-demand cross-origin Admin console
must be present in backend CORS and web-client allowlists; passkey verification also requires a
WebAuthn origin compatible with the configured relying-party ID. The console may be stopped after
the service key is stored. See [Admin Dashboard](./admin-dashboard.md) for the production patterns and
the browser-assisted `gaia-admin` workflow.

For each incoming platform identity, the bot exchanges that service key for a 15-minute delegated user token:

```http
POST /api/v1/auth/external-session-exchanges
X-API-Key: <bot-service-key>
Content-Type: application/json

{"provider":"discord","providerUserId":"123456789"}
```

The service key has four fixed, independently checked capabilities:

- `bot:exchange-external-user`
- `bot:create-link-token`
- `bot:create-unlink-token`
- `bot:receive-deliveries`

The first three support interactive linked-user flows. `bot:receive-deliveries` authenticates only
the routed `/bot` socket used for server-initiated scheduled results. It grants no normal user,
Run, Admin, or general WebSocket authority. The delegated token contains the canonical GAIA user
as its subject, the exact Bot Service credential as its actor, and the linked provider. The bot
uses that token for Conversations, Runs, media, and tools.

Bots cache delegated sessions briefly and re-exchange once after expiry or an authenticated `401`. GAIA validates the issuing service and key on every delegated request, so rotating or revoking the key, disabling the service, or deleting the service invalidates existing delegated sessions immediately. After rotation, replace `GAIA_FRAMEWORK_API_KEY` and restart the bots process.

## Scheduled Bot Delivery

Bot-origin Conversations are internally bound to the Bot Service that created them. The binding
is not returned by the public Conversation API and cannot be supplied by a browser or ordinary API
key. When a scheduled task finishes, GAIA routes bounded text to that service and platform through
an authenticated `/bot?platform=discord_bot|slack_bot|telegram_bot` socket. The key is sent only in
the `Authorization` header.

The bot acknowledges only after Discord, Slack, or Telegram accepts the platform API call. A known
pre-send transient failure is retried with backoff. A permanent target rejection fails the attempt.
An uncertain post-send outcome becomes `outcome_unknown` and is not retried automatically. Two
bot processes using the same service and platform do not both send: routed ownership selects one
authoritative receiver. Each scheduler try has a distinct correlation ID derived from the attempt
ID and monotonic attempt count, while the stable attempt ID in `payload.deliveryId` deduplicates
platform sends.

Scheduled bot delivery is final-text-only. Stored reasoning and unsupported media are never
expanded into a platform message. A retryable `not_sent` acknowledgement is not cached by the bot,
so the same durable attempt ID performs a real platform retry after backoff; delivered, permanent,
and unknown outcomes remain deduplicated.

If an existing Bot Service key lacks scheduled-delivery access, rotate it through Admin or `gaia-admin`. Update `GAIA_FRAMEWORK_API_KEY` and restart the bots.

### Credential Provisioning Troubleshooting

When Bot Service creation returns `403 assurance_required`, inspect the typed `details` rather than
matching error text:

- `requiredLevel: phishing_resistant` means verify with an enrolled passkey; Admin links to Security
  when no passkey exists.
- `requiredLevel: elevated` with `reason: auth_too_old` means sign in again. Admin preserves the API
  Keys return route but deliberately does not create a credential until the operator confirms again.
- `reason: api_key_disallowed` means the request used an API key. Credential management always
  requires an interactive Admin principal.

The default protected management operation requires passkey verification even after a successful Microsoft sign-in. For policy settings and the supported elevated alternative, see [Admin credential assurance](../../getting-started/configuration.md#admin-credential-assurance).

## Run the bots

1. Create the Bot Service in [GAIA Admin](./admin-dashboard.md#bot-service-provisioning) and save the one-time key in the bot's private environment.
2. Follow the [bot quickstart](https://github.com/gaia-framework/gaia-bots#readme) to run the published container or build the adapters with Node and Yarn. Set the backend URL, `GAIA_FRAMEWORK_API_KEY`, and each enabled platform's credentials.
3. Sign in to GAIA in a browser and link a test messaging account using the private command above. Send a short message from that account and verify the reply arrives. [Linked identities](../../core-concepts/linked-identities.md) explains the association between the two accounts.

### Scheduled Delivery Troubleshooting

- A `/bot` close with policy code `1008` means the key is missing, revoked, belongs to the wrong
  service type, or lacks `bot:receive-deliveries`. Do not replace it with a broad Admin key.
- After key rotation, update `GAIA_FRAMEWORK_API_KEY` and restart the bots deployment. The old
  socket loses authority immediately.
- `skipped` means no active bound receiver was available. `outcome_unknown` means the platform may
  have accepted the message and GAIA deliberately avoided an automatic duplicate.
- Discord, Slack, and Telegram must each be enabled and have valid platform credentials before
  their receiver socket is opened.
