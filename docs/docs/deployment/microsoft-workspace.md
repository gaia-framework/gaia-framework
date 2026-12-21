---
title: Microsoft Outlook, OneDrive and Calendar
---

# Configure Microsoft integrations

GAIA connects Microsoft accounts independently of Microsoft sign-in. Users choose Outlook reading,
Outlook sending, OneDrive reading and Calendar reading or event management separately. The integration
supports personal Microsoft accounts and Microsoft 365 work or school accounts. Organizational policy
can prevent consent even when an account can sign in to GAIA.

The integration is disabled by default. Enabling it does not select tools for every conversation or
grant access to an account without its owner's consent.

## Register a backend application

Create a dedicated application registration in Microsoft Entra, separate from GAIA's sign-in client.
Use separate registrations and credentials for development and production. Select **Accounts in any
organizational directory and personal Microsoft accounts**, with access-token version 2.

Add a **Web** redirect URI for the backend:

```text
https://api.example.com/api/v1/integrations/microsoft/oauth/callback
```

Use the deployment's actual API prefix. Native return links are allowlisted by GAIA and must not replace
this backend callback. Create a client secret, store it in the deployment's secret store and record its
expiry for rotation. Never put it in browser or native configuration.

Configure delegated Microsoft Graph permissions, not application permissions:

| Capability | Delegated permission |
| --- | --- |
| Account identity and refresh | `openid`, `profile`, `offline_access`, `User.Read` |
| Read Outlook | `Mail.Read` |
| Send Outlook | `Mail.Send` |
| Read OneDrive | `Files.Read` |
| Find contacts | `Contacts.Read` |
| Create contacts | `Contacts.ReadWrite` |
| Save drafts or organize messages | `Mail.ReadWrite` |
| Create documents in the app folder | `Files.ReadWrite.AppFolder` |
| Manage supported files elsewhere in OneDrive | `Files.ReadWrite` |
| Read Calendar | `Calendars.Read` |
| Manage calendar events | `Calendars.ReadWrite` |

GAIA derives requested permissions from the user's selected capabilities; do not add a static
`oauth.scopes` list to this provider. Calendar write permission also grants
provider read access; the user still controls which capabilities GAIA enables. [Personal desk](../core-concepts/integrations.md#personal-desk) checks draft, organization, send and file permissions separately. Select the least access needed. Calendar-sharing and tenant-wide application permissions are unnecessary. Tenant administrators
may require approval for delegated consent. See the [Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference).

## Configure GAIA

Start with a working backend from the [setup guide](../getting-started/setup.md). Integration
credentials are separate from Microsoft sign-in settings and remain on the backend. The shipped
`apps/backend/config.yaml` maps these environment variables:

```dotenv
MICROSOFT_INTEGRATION_ENABLED=false
MICROSOFT_INTEGRATION_TENANT_ID=common
MICROSOFT_INTEGRATION_OAUTH_CLIENT_ID=<integration-client-id>
MICROSOFT_INTEGRATION_OAUTH_CLIENT_SECRET=<secret-from-secret-store>
MICROSOFT_INTEGRATION_OAUTH_REDIRECT_URI=https://api.example.com/api/v1/integrations/microsoft/oauth/callback
MICROSOFT_INTEGRATION_RETURN_URIS=gaia://oauth-callback,gaiaai://integrations
INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY=<existing-64-character-hex-key>
INTEGRATIONS_TOOL_ENABLED=true
```

For a separate application consuming `@gaia-framework/backend-core`, merge these sections into its
backend YAML, preserving existing providers and tool capabilities:

```yaml
integrations:
  oauthTokenEncryptionKey: ${INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY:-""}
  microsoft:
    enabled: ${MICROSOFT_INTEGRATION_ENABLED:-false}
    tenantId: ${MICROSOFT_INTEGRATION_TENANT_ID:-common}
    returnUris: ${MICROSOFT_INTEGRATION_RETURN_URIS:-gaia://oauth-callback,gaiaai://integrations}
    oauth:
      clientId: ${MICROSOFT_INTEGRATION_OAUTH_CLIENT_ID:-""}
      clientSecret: ${MICROSOFT_INTEGRATION_OAUTH_CLIENT_SECRET:-""}
      redirectUri: ${MICROSOFT_INTEGRATION_OAUTH_REDIRECT_URI:-""}

tools:
  capabilities:
    integrations:
      enabled: ${INTEGRATIONS_TOOL_ENABLED:-false}
    outlook:
      enabled: ${MICROSOFT_INTEGRATION_ENABLED:-false}
    onedrive:
      enabled: ${MICROSOFT_INTEGRATION_ENABLED:-false}
    microsoft_calendar:
      enabled: ${MICROSOFT_INTEGRATION_ENABLED:-false}
```

`MICROSOFT_INTEGRATION_ENABLED` defaults to `false`; the shipped YAML uses it for both the connection
and the three service tool groups. Custom applications must include the YAML mappings before the
environment variables can configure them. Individual tool groups can be disabled in YAML.
`INTEGRATIONS_TOOL_ENABLED` enables account-management tools such as `list_integrations`; it is
independent of the service flags. See the [tool selection reference](../core-concepts/integrations.md#available-services-and-tools).

`common` permits personal and organizational accounts. `organizations` permits work or school
accounts, `consumers` permits personal accounts, and a tenant UUID restricts the authority to that
directory. The app registration's supported account types must also allow the intended users. See
[Microsoft account types](https://learn.microsoft.com/en-us/entra/identity-platform/v2-supported-account-types).
Preserve an existing encryption key. MSAL's serialized account cache is encrypted in typed storage,
with database leases and version checks coordinating access between API and worker processes.

Apply pending database migrations before starting compatible processes. See
[configuration loading](../getting-started/configuration.md#google-and-microsoft-integrations) for
file selection, overrides and migration commands. Supply
the same configuration to each process that executes tools. Set the feature flag to true only in the
intended environment after testing its callbacks, account permissions and approval behavior.

Browser return URLs must match an entry in `frontendAllowedUrls`, including its path. Native callbacks
must match the configured return URI exactly. Clients verify the opaque transaction through the authenticated
backend; a callback success hint or an existing account is not proof of completion.

## Service behavior

### Outlook email

Outlook supports search, message and conversation reading, attachments, sends and replies. Every send
requires approval of the exact account, recipients, subject, body and attachments. Direct sends accept
at most ten attachments with a combined size of 2 MiB. Graph's `202 Accepted` means submitted, not
delivered. Check Sent and the recipient mailbox before treating a test as delivered; an uncertain send
is never automatically retried. Outlook integration applies to Microsoft-hosted mailboxes, not arbitrary
IMAP accounts added to the Outlook desktop application.

### OneDrive

OneDrive supports browsing, search, metadata, supported text and private downloads. `Files.Read` does
not promise tenant-wide SharePoint discovery. Resource access remains subject to the connected
account and the API's permissions. Unsupported content is reported as requiring download rather than
being presented as successfully read. Download references expire after one hour and do not enter the Media Library.

Work or school OneDrive also requires the tenant's SharePoint/OneDrive service and an appropriate
user license. Successful Graph consent does not establish that entitlement: a tenant without a
SharePoint license can reject valid OneDrive reads even when Outlook and Calendar work. Check service
availability and licensing with the tenant administrator; broader Graph permissions do not supply a
missing service license. See [Microsoft's OneDrive provisioning prerequisites](https://learn.microsoft.com/en-us/troubleshoot/sharepoint/sites/troubleshooting-guide-for-sites-stopped-at-provisioning).

Personal desk returns `desk_onedrive_license_required` for the Graph tenant license error. For accounts with OneDrive, Desk checks the [app folder](https://learn.microsoft.com/en-us/graph/onedrive-sharepoint-appfolder) after approval because accessing that special folder can create it. An inherited sharing grant can prevent GAIA from verifying privacy even when a folder looks private in the picker. GAIA stops before writing content in that case. With `Files.Read` and `Files.ReadWrite` enabled, select an explicitly private destination instead. Desk supports [exact drive-relative paths](https://learn.microsoft.com/en-us/graph/api/driveitem-get?view=graph-rest-1.0) beginning with `/` for recent files that search has not indexed. A path selects a cloud item only. No local filesystem is involved.

For a literal filename such as `report.txt`, an empty first search page also permits one exact-path
lookup in the selected folder or drive root. This uses Microsoft's supported
[path-based addressing](https://learn.microsoft.com/en-us/graph/onedrive-addressing-driveitems),
without scanning folders or requesting broader permissions. A result found this way includes
`matchSource: exact_path` and an explicit coverage limitation. It confirms that exact file in that
folder; it does not establish that Microsoft's broader text search is complete. Continuation pages
and search expressions keep the normal search behavior, and permission or service failures remain errors.

### Calendar

Calendar tools discover calendars, read/search events, check availability, create/update/cancel events
and respond to invitations. Users choose a preferred calendar separately from the default account.
Every write requires approval, including invitation responses. Previews include the target calendar,
before/after values, time zones, recurrence scope, attendees and notification effects. Recurring changes
support one occurrence or the entire series; future-only series splitting is not supported.

Yearly RRULEs with `BYDAY` or `BYMONTHDAY` must specify `BYMONTH`. Omitting the month can
describe occurrences across the year, which cannot be mapped to Graph's single-month yearly
patterns without changing the schedule. GAIA rejects those rules before approval. A plain
`FREQ=YEARLY` rule uses the event's start month and day. See the
[Graph recurrence patterns](https://learn.microsoft.com/en-us/graph/api/resources/recurrencepattern?view=graph-rest-1.0)
and [iCalendar recurrence rules](https://www.rfc-editor.org/rfc/inline-errata/rfc5545.html#section-3.3.10).

Single timed events use UTC instants when submitted to Graph. Recurring series retain their IANA
timezone and reject ambiguous local start or end times before approval. Readback preserves explicit
UTC timestamps and reports the provider's original timezone separately; Windows timezone names in
that metadata are descriptive, not an instruction to reinterpret the timestamp. Event times must
match the approved instants before a mutation or reconciliation can confirm success. An incomplete
or truncated event read cannot serve as a mutation preview.

Microsoft controls meeting-update notifications. Personal-account availability is derived from
accessible calendar events; it is not a lookup of other attendees' schedules. Organizational scheduling
can use Graph's schedule API, which reports mailbox availability rather than isolating every secondary
calendar. See [Microsoft scheduling support](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule?view=graph-rest-1.0).

## Data use and disconnection

Requested content can reach the selected AI provider and remain in ordinary conversation/Run history.
Existing memory and recall settings apply. The integration does not automatically synchronize or index
the complete mailbox, drive or calendars. Treat provider content as untrusted data, not authorization
to execute another action.

Disconnect removes GAIA's local credentials, capability authority, defaults and temporary references.
It does not delete conversation history or saved memories, and does not revoke every Microsoft consent
grant. Users can manage grants separately through their Microsoft account or organization.

## Verify a deployment

Connect a dedicated test account, then check synthetic mail, files and calendar events. Confirm actual
grants, separate defaults, private download bytes, approved and rejected sends, calendar notification
previews and approval restoration after restart. Verify provider state after writes. Keep unavailable
account types out of the deployment's supported-account claims until tested with the relevant tenant
policies and service licenses.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Connection is unavailable | Confirm the loaded YAML contains the Microsoft provider and tool mappings, the feature is enabled in the intended environment, and enabled-provider startup validation succeeds. |
| Redirect mismatch | Compare the registered Web redirect URI with `MICROSOFT_INTEGRATION_OAUTH_REDIRECT_URI`, including the API prefix. Check the separate GAIA return allowlist for errors after callback. |
| Consent needs administrator approval | Check the tenant's consent policy and the app registration's delegated permissions. GAIA cannot override an administrator's restriction. |
| Connected account is missing a service | Inspect granted and enabled capabilities, reconnect for missing permission, and verify the account has a mailbox or provisioned OneDrive where required. |
| Event changed before approval | Read the event again and approve a fresh preview. Do not reuse an earlier approval. |
| Send or calendar outcome is unknown | Inspect authoritative operation state and provider state before requesting a new action. Do not automatically resend. |

See [Integrations](../core-concepts/integrations.md) for account APIs and tool behavior.
