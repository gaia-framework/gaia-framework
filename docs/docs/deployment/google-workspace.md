---
title: Google Workspace Integration
---

# Connect Gmail, Google Drive and Calendar

This guide configures the optional Gmail, Drive and Calendar integration for GAIA agents. Google sign-in has
its own OAuth client and settings; connecting Workspace does not change a user's sign-in identity.
The integration is disabled by default.

## Create the agent client

Use separate development and production Google Cloud projects or clients with clearly identified
owners. Enable **Gmail API**, **Google Drive API** and **Google Calendar API** in each project, configure Google Auth Platform
branding, audience, contact details, and the application's actual privacy policy.

Create a **Web application** OAuth client for the server-side integration. Select
**Use this client for an AI-powered agent** on that client. Keep the human sign-in client separate:
Google requires separate client IDs for standard interactive and agent workflows. The declaration
does not add permissions or bypass consent/verification.
[Google's agent client instructions](https://support.google.com/cloud/answer/15549257#agentic-client).

Register the backend callback exactly, including any deployment prefix:

```text
https://api.example.com/api/v1/integrations/google/oauth/callback
http://localhost:3001/api/v1/integrations/google/oauth/callback
```

Use the localhost entry only for development. Google receives the backend callback; native app deep
links are GAIA's subsequent allowlisted return destinations. Register native returns in GAIA rather
than substituting them for the server callback. Save the client secret directly in the deployment's
secret store; never place it in frontend/native configuration or version control.

## Declare only the supported capabilities

Add these scopes in Google Auth Platform → Data Access. GAIA requests the capabilities selected
by the user, alongside `openid`, `email`, and `profile` for stable account identification. Requested
scopes are derived from those capabilities; do not add a static `oauth.scopes` list to this provider.

| GAIA capability | Google scope | Classification |
| --- | --- | --- |
| Read Gmail | `https://www.googleapis.com/auth/gmail.readonly` | Restricted |
| Send Gmail | `https://www.googleapis.com/auth/gmail.send` | Sensitive |
| Read Drive | `https://www.googleapis.com/auth/drive.readonly` | Restricted |
| List calendars | `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | Non-sensitive |
| Read calendar events | `https://www.googleapis.com/auth/calendar.events.readonly` | Sensitive |
| Read availability | `https://www.googleapis.com/auth/calendar.events.freebusy` | Non-sensitive |
| Manage calendar events | `https://www.googleapis.com/auth/calendar.events` | Sensitive |

For [Personal desk](../core-concepts/integrations.md#personal-desk), enable the People API for contacts and the Docs API for Google Docs. Configure these additional scopes only for the corresponding actions. Review the current Google consent and verification requirements for your deployment.

| Capability | Scope under `https://www.googleapis.com/auth/` |
| --- | --- |
| Read or manage contacts | `contacts.readonly` or `contacts` |
| Create Gmail drafts | `gmail.compose` |
| Organize Gmail | `gmail.modify` |
| Create or change authorized Drive files | `drive.file` |

If Desk returns `desk_google_people_disabled` or `desk_google_docs_disabled`, check the project that owns GAIA’s OAuth client in the [API Library](https://console.cloud.google.com/apis/library). Enable the corresponding API in that project and retry after activation. Drive can create a document even while the Docs API is disabled, so verify access by comparing two test documents. Reconnecting with the same scopes cannot activate a disabled API.

Some provider grants cover more than the selected action. GAIA checks each enabled capability separately. For example, saving a Gmail draft never enables GAIA sending.

Calendar reading requests the calendar-list, event-read and availability scopes. Calendar writing
requests calendar-list and event-write; selecting both replaces event-read with event-write.
Event-write permission satisfies event reading when the remaining read scopes are present, but GAIA's
enabled read/write capabilities remain separate. See the current
[Gmail scope list](https://developers.google.com/workspace/gmail/api/auth/scopes) and
[Drive scope list](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
The [Calendar scope list](https://developers.google.com/workspace/calendar/api/auth) describes the
event permissions separately from calendar creation and sharing permissions.

External public apps using restricted scopes generally require verification and, when restricted
data passes through a server, a security assessment unless an exception applies. Review
[restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
before enabling public access. Creating a client or enabling APIs is not verification approval.
For an external app in **Testing**, these Workspace refresh tokens expire after seven days; use
explicit test users and expect reconnection. See
[Google refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).

## Configure the backend

Start with a working backend from the [setup guide](../getting-started/setup.md). The following
settings are additional integration configuration; they do not replace authentication, database or
model-provider configuration. No Google API credentials belong in React or native app configuration.

The shipped `apps/backend/config.yaml` maps the following environment variables:

```dotenv
GOOGLE_INTEGRATION_ENABLED=false
INTEGRATIONS_TOOL_ENABLED=true
GOOGLE_INTEGRATION_OAUTH_CLIENT_ID=<agent-web-client-id>
GOOGLE_INTEGRATION_OAUTH_CLIENT_SECRET=<secret-from-secret-store>
GOOGLE_INTEGRATION_OAUTH_REDIRECT_URI=https://api.example.com/api/v1/integrations/google/oauth/callback
GOOGLE_INTEGRATION_RETURN_URIS=gaia://oauth-callback,gaiaai://integrations
INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY=<existing-or-new-64-character-hex-key>
```

For a separate application consuming `@gaia-framework/backend-core`, merge these sections into its
backend YAML. Keep existing integration providers and tool capabilities in those sections.

```yaml
integrations:
  oauthTokenEncryptionKey: ${INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY:-""}
  google:
    enabled: ${GOOGLE_INTEGRATION_ENABLED:-false}
    returnUris: ${GOOGLE_INTEGRATION_RETURN_URIS:-gaia://oauth-callback,gaiaai://integrations}
    oauth:
      clientId: ${GOOGLE_INTEGRATION_OAUTH_CLIENT_ID:-""}
      clientSecret: ${GOOGLE_INTEGRATION_OAUTH_CLIENT_SECRET:-""}
      redirectUri: ${GOOGLE_INTEGRATION_OAUTH_REDIRECT_URI:-""}

tools:
  capabilities:
    integrations:
      enabled: ${INTEGRATIONS_TOOL_ENABLED:-false}
    gmail:
      enabled: ${GOOGLE_INTEGRATION_ENABLED:-false}
    google_drive:
      enabled: ${GOOGLE_INTEGRATION_ENABLED:-false}
    google_calendar:
      enabled: ${GOOGLE_INTEGRATION_ENABLED:-false}
```

`GOOGLE_INTEGRATION_ENABLED` defaults to `false`; the shipped YAML uses it for both the connection
and the three service tool groups. A custom application can disable individual tool groups in YAML.
Environment variables take effect through these mappings; setting a variable alone does not add a
missing section to a consumer application's configuration. See
[configuration loading](../getting-started/configuration.md#google-and-microsoft-integrations) for
file selection, overrides, migrations and process configuration.

Retain the existing integration encryption key if other provider credentials are already stored.
Changing it without a migration makes those credentials unreadable. New installations need a
cryptographically random 32-byte key encoded as 64 hexadecimal characters. Keep this key and the
client secret stable across API/worker instances and restarts. Startup rejects an enabled Google
integration without a valid token encryption key or its OAuth client settings.

Setting the integration flag false stops new consent and tool authority. Users can still inspect
their connected accounts and transaction status and retry disconnect/revocation while it is disabled.

`INTEGRATIONS_TOOL_ENABLED` exposes GAIA's existing account-management tool group. Select
`list_integrations` alongside Gmail/Drive/Calendar tools when the assistant needs to discover connected
account identifiers. Selecting a service default is sufficient for ordinary reads; explicit account
selection must use the exact identifier returned by account discovery. Enabling a tool group does
not select its functions for every conversation or bypass user permissions.

Apply pending database migrations before starting compatible processes. Set
`GOOGLE_INTEGRATION_ENABLED=true` only after consent, disclosures and deployment checks are ready.
The same configuration must reach all processes that
execute tools. Do not replace `auth.providers.google` credentials with the agent client.

Browser return URLs must match an entry in `frontendAllowedUrls`, including its path. The existing
web example can return to its allowlisted root with the Settings hash. Native returns must match
`integrations.google.returnUris` exactly; Android's existing allowlisted auth callback is mapped to
its integrations callback. Other paths, hosts, or query strings do not inherit custom-scheme trust.

## Disclose data use before connecting

Provide a prominent in-product explanation and a published privacy policy that identify the
operator, requested data, processing purpose, recipients, retention, and deletion controls. Explain
that requested Gmail, Drive and Calendar content and resulting conversation context may be sent to the model
provider selected for that conversation. State the actual provider retention/training terms and
your deployment's storage and backup policy; this framework configuration alone does not establish
those terms. Google's
[user data policy](https://developers.google.com/terms/api-services-user-data-policy) limits use to
the disclosed purposes and restricts use of Workspace data for generalized AI training.

GAIA encrypts access/refresh tokens at rest. Normalized excerpts, approval previews, and tool results
can remain in conversation/Run history under that history's retention controls. Private download
references last one hour; the integration re-fetches bytes and checks their original hash rather
than retaining file bytes in its reference table. Requested content remains available in model context
and follows the same memory and conversation recall settings as other conversation content. Memory
tools retain their existing authorization and approval rules; connecting Google does not enable
disabled tools or override those rules. GAIA does not automatically archive a complete mailbox or Drive.

Explain this memory behavior before connecting an account. Users can manage saved memories and
conversation recall in Settings. Disconnect revokes the grant and removes local account policy,
default-account and download references; it does not retroactively delete conversation/Run history,
saved memories, recall indexes or deployment backups. Their existing retention and deletion controls
continue to apply. OAuth consent does not authorize unrelated reuse or generalized AI training.

Sending requires explicit confirmation of the full message every time, including with automatic
tool approval enabled. Retain uncertain delivery records and inspect Gmail Sent before retrying.
The selected model provider must support GAIA's durable approvals when Gmail sending is available
in its tool selection. Providers without that support reject the request before execution; they do
not silently bypass confirmation. For a tool-capable provider without durable approvals, select
only read tools or disable the account's Gmail sending capability. Models explicitly marked as
unable to call tools receive no integration tools and can continue ordinary text/image requests.
Revocation failure keeps a disabled account available for retry; account purge waits for successful
revocation rather than silently discarding its encrypted credential. Failed account purges are retried
after an hour without changing the account's deletion deadline. Other eligible accounts continue
through maintenance while a provider is unavailable.

## Verify and operate

Connect a disposable test account in Settings → Integrations, select the intended capabilities,
and choose independent Gmail/Drive/Calendar defaults and a preferred calendar. Confirm denied consent and wrong-account reconnects
do not replace another account. Check read-only fixture queries and a private download, then test
send rejection and a separately authorized synthetic send through the approval UI. Reload before
approval to verify durable recovery. Revoking in Google should lead to a reconnect prompt.

Use the approval UI for a test send and calendar changes. Test with a dedicated Google account before enabling access for your users.

## Troubleshooting

For `redirect_uri_mismatch`, compare the exact backend callback in Google and backend settings.
For `google_reconnect_required`, reconnect the same Google account and inspect its actual granted
scopes. Workspace administrators can also block the agent client or requested services. For an
uncertain send, check Sent before requesting another send. For failed disconnect, retry while the
account remains disabled.

## Calendar events and approvals

Calendar tools list calendars, search/read bounded event ranges, check availability, create/update/cancel
events and respond to invitations. Calendar account and preferred-calendar selection are independent.
GAIA freezes the resolved account and calendar before requesting approval; changing defaults cannot
redirect a pending operation.

Google controls when a received invitation appears in Calendar. Under **Only if the sender is known**,
an unknown organizer's invitation can remain in email until the recipient responds or recognizes
the sender. Messages classified as Spam might not produce an attendee event at all. If an invitation
is missing, check the recipient account, Gmail delivery and Calendar's invitation settings before
retrying a GAIA search. Correct a spam classification only after verifying the message is legitimate.
See Google's [invitation delivery rules](https://developers.google.com/workspace/calendar/api/concepts/inviting-attendees-to-events).

GAIA reads the events Google makes available in the selected calendar. Receiving an invitation email
does not by itself establish that an attendee event exists. Once Google processes it, GAIA can find
the event and prepare an approved response; no separate background synchronization is required.

Every calendar write requires approval, including invitation responses and when ordinary tool approvals
are disabled. Previews show the account, calendar, current event, requested changes, time zones,
recurrence scope, attendees and notification effects. Changed provider events require a fresh approval;
conditional event writes use their original ETag to avoid overwriting intervening changes.

Recurring events support individual occurrences and entire-series changes. Future-only series splitting
is explicitly unsupported. All-day events use exclusive end dates. Single timed events are submitted
using UTC instants so a repeated daylight-saving hour cannot change the approved duration. The preview
and operation receipt retain the requested timestamps and named timezone. Event reads return canonical
UTC timestamps and retain the provider's original timezone as separate metadata. Recurring series
retain their IANA timezone and reject ambiguous local start or end times before
approval. Provider updates preserve unrelated event fields and existing meeting links.

Meeting cancellation requires organizer authority. Decline an invitation when responding as an attendee;
deleting a personal appointment is a separate operation. An incomplete or truncated event read cannot
serve as a mutation preview.

Calendar notifications are part of the approved operation. An uncertain write is not automatically
repeated. Create reconciliation checks the deterministic provider event ID without issuing another
create. Returned event times must match the approved instants before execution or reconciliation can
confirm success. Use clearly named test events and verify actual Calendar state before qualifying a
deployment.
