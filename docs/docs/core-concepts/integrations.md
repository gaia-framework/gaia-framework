# Integrations

## Account connections

The integrations module connects third-party accounts independently of GAIA sign-in. Supported
providers include GitHub, X, Spotify, Google and Microsoft. The backend handles authorization
callbacks, encrypted credentials and authenticated provider requests; clients receive account state.

### Managing connections

Choose the **Integrations** link in Settings to open the full-page catalog at `/integrations`. Search for
a provider or one of its services, then open its page to connect or manage accounts. GitHub's
**Connect account** starts personal OAuth, **Install App** installs the GitHub App, and
**Authorize GitHub** lets you list and link existing installations.

Each provider has its own address, such as `/integrations/github`. Browser Back restores the
catalog. When you enter from Settings, **Back to Settings** returns to the section you came from. Google and Microsoft permission selections survive navigation between the catalog and
provider pages while browsing Integrations. Only an explicit save or consent action changes
access. Existing Settings bookmarks and OAuth return addresses still open the appropriate page.
If the catalog fails to load, choose **Retry**. A failed refresh preserves the last available list.

In WinUI and Android, GitHub, X and Spotify controls are on the overview. Google and Microsoft
open separate account, permission and service-default controls.

### Available services and tools

| Service | Tool group (`tools.capabilities`) | User capabilities | Operations |
| --- | --- | --- | --- |
| Gmail | `gmail` | `gmail.read`, `gmail.send` | Search, read messages/threads, retrieve attachments, send |
| Google Drive | `google_drive` | `drive.read` | Search, metadata, supported text, download/export |
| Google Calendar | `google_calendar` | `calendar.read`, `calendar.write` | List calendars, search/read events, availability, create/update/cancel, respond to invitations |
| Outlook email | `outlook` | `outlook.read`, `outlook.send` | Search, read messages/conversations, retrieve attachments, send/reply |
| OneDrive | `onedrive` | `onedrive.read` | Browse, search, metadata, supported text, download |
| Outlook Calendar | `microsoft_calendar` | `calendar.read`, `calendar.write` | List calendars, search/read events, availability, create/update/cancel, respond to invitations |

Enable the provider and required tool groups in backend configuration, connect an account in
Settings → Integrations, and enable the desired capabilities for that account. Select the tool group
or individual functions for the agent/conversation. All four conditions apply: deployment enabled,
tool selected, user capability enabled and an owned account with the required granted permission.
Execution checks these conditions again; displaying a tool or approving it does not grant access.

The optional `integrations` group provides account-management tools such as `list_integrations`.
Service defaults resolve ordinary requests; an explicit `providerAccountId` must come from that
provider's connected-account list. Gmail, Drive, Outlook, OneDrive and each provider's Calendar have
independent defaults. Calendar accounts can also have a preferred calendar. Pending operations retain
their resolved account/resource even if a default changes.

When GAIA creates a Spotify playlist, it defaults to leaving it off your Spotify profile and out of search results. Anyone with its link can still open it. To restrict access, open the playlist menu in Spotify and choose **Make private**. [Spotify playlist visibility](https://developer.spotify.com/documentation/web-api/concepts/playlists#public-private-and-collaborative-status)

For example, select `gmail` to ask for recent messages, `google_drive` to find a document, or
`microsoft_calendar` to check a bounded date range and prepare a meeting. Email sends and calendar
writes require approval of their complete frozen preview, including when ordinary tool approvals
are disabled. GPT Live writes require durable approval support; execution paths without it cannot
perform those writes. Read tools do not imply permission to send or edit.

These integrations do not synchronize entire accounts in the background, manage mailboxes, edit/share
Drive or OneDrive files, or administer calendars. They do not support recurring-event edits to
"this and all following" occurrences. See the [Google setup guide](../deployment/google-workspace.md)
and [Microsoft setup guide](../deployment/microsoft-workspace.md) for configuration and service limits.

The shared connected-account list keeps `provider`, `providerAccountId` and `authType` for every
entry. `createdAt` is a legacy credential timestamp and is absent for Microsoft MSAL accounts.
Treat that timestamp as optional when adding Microsoft support; do not substitute the current date.
Existing GAIA SDK/native models already accept its absence. Consumers generated from the earlier
HTTP contract must update that field before enabling Microsoft. Use each provider's account endpoint
for its complete permission, reconnect and default-account state.

<a id="personal-desk"></a>

### Desk

Open **Desk** from Integrations or Activity. People, Mail and Files share the same owner-only review history across web, Windows, Android and iOS. A private GAIA contact, draft or document needs no connected account. Keep it private or explicitly choose a connected account when preparing a separate operation.

**People.** Save a primary email or phone, additional addresses, a private nickname, relationship and an important date. Dates are informational and do not schedule a reminder. To link a nickname, choose one address from a connected contact. GAIA verifies the entry again when using it. If it changes, select it again. Select the exact entry when composing. Matching names never merge two contacts. A selected address carries its source, account and version. A changed address or stale version requires a new selection. Directly typed addresses remain literal. Review all recipients, including Cc and Bcc, before sending. Google contact edits require a current revision and supported fields. For edits to existing Outlook contacts, use Outlook.

**Mail.** On web, Windows, Android and iOS, use **Ask GAIA** to start an unsent request in a regular chat. If Fresh is your default, only this chat uses regular memory settings. Ask GAIA to find messages in a connected mailbox, summarize them, draft a reply or prepare an organization change. Mail brings together pending reviews, saved drafts, reply tracking, briefing schedules and recent activity. Open the original in Gmail or Outlook when a supported link is available. Review bounded excerpts before approving. The groups in the summary highlight possible requests and dates. Check the originals for full context. A selected message cannot create a task or send a reply. Saving a draft to a mailbox and sending are separate approvals. A send creates a separate message and may leave the earlier draft in the mailbox. Outlook replies stay with the original sender. You can attach a saved private document to a new message or to an eligible reply. An Outlook reply with an attachment requires a valid original message ID. If a saved draft changed, check the current text in the mailbox. A separate draft starts with the version you reviewed in GAIA. Organizing affects only the selected messages. A failed batch can leave some messages changed, so read the individual outcomes before deciding what to do next.

Use **Follow-ups** for a specific single-recipient message from Sent. Select the mailbox, confirm the expected recipient and choose a future time in your displayed time zone. Enable the corresponding mailbox and follow-up category in [Insights](./proactive-intelligence.md). A watch checks for replies without sending an email.

Removing a follow-up or briefing stops new scheduled checks. A provider request already in progress may finish. Setting `proactiveIntelligence.mailEnabled` to `false` suspends checks without erasing schedules or treating accounts as disconnected. When the service resumes, normal eligibility and expiration rules apply. Reconnecting a revoked account does not silently restart a stopped watch.

**Inbox briefings.** Open the scheduled briefings section in **Mail**. Select an authorized mailbox, a check time, weekdays or every day, and the last 12 or 24 hours. GAIA checks the unread count in the inbox. A partial result is a lower bound. Turning on mailbox reading alone does not schedule any checks. Stop a schedule here at any time.

**Files.** Create plain text, Markdown or a Word document from text. Compare the saved text of two private documents or two supported Google Docs. A comparison excludes formatting. Revise a private document as a separate copy. To make a private Word report, start the first line with `# `. Use one to three heading markers, `- ` for bullets, and pipe-delimited Markdown tables with a separator row and up to eight columns. Other text stays literal. To save a connected copy, first review the document privately, then choose the destination. The title, format and file contents stay fixed during that step. Google edits are restricted to a verified simple document and use a revision guard. Review the proposed text range. Use the provider editor for complex documents. The Word writer creates a new file from literal paragraphs. It never opens a supplied archive, template, macro or local path. It runs in a bounded worker thread in the application process. Do not extend it to parse arbitrary provider bytes.

Connect a provider in Integrations and enable only the permissions you intend to use. Creating a document in Google Drive requires the per-file grant. Google editing also requires access to that particular file. OneDrive creation defaults to the GAIA app folder. Selecting another folder can require broader write access. Some shared resources, file types and operations with insufficient conflict checks are unavailable. See [Google setup](../deployment/google-workspace.md) and [Microsoft setup](../deployment/microsoft-workspace.md).

With OneDrive read and write access, leave the destination search blank to choose **My files (OneDrive root)** or a listed private folder. If a recent upload has not appeared in search, enter its exact path, such as `/Reports/Status.docx`. GAIA checks the current item and version again before applying the approved change. If Microsoft marks the app folder as shared, select a different private destination.

#### From voice to a reviewed reply

Ask for a private Word report and a suggested email in an ordinary chat or supported voice session. Open the pending item in Desk on any signed-in client. Review both texts, save the document privately and select **Attach to new draft**. Check the recipient and attachment. Keeping a private draft, saving a mailbox copy and sending each require their own decision. Saying “yes” in a call cannot make those decisions.

To use a saved address for an invitation, ask GAIA to create a new event with the exact private contact name or nickname in an ordinary personal chat. The calendar review shows the actual guest email before approval. An ambiguous match, multiple addresses, an inaccessible contact or a changed selection requires another explicit selection. Calendar access and the existing notification policy still apply. The contact lookup does not import the address book or write an event.

#### Review and recovery behavior

Desk keeps saved private items, pending decisions and unresolved writes separate from the recent receipt limit. Private name matching considers all saved contacts. If two people share a nickname, choose the address explicitly. A mailbox change clears recipients selected from the previous account. Changing only the capitalization of the domain keeps the original verified address.

Discarding a pending review produces a **Canceled** receipt. If an approved operation stops before dispatch, its receipt says **Not completed**. A confirmed failure skips the remaining messages in a batch.

If you lose the response, reload the item with `GET /api/v1/integrations/desk/items/{id}`. A repeated decision on an already handled review returns HTTP 409. After 30 minutes a read can recover a stalled operation from its ledger without repeating the write. If the outcome remains unknown, inspect the destination before preparing another action. Reconnect the affected account if requested.

#### Developer contract

The provisioned **GAIA Desk health** dashboard uses `desk_operations_total` by phase and result and the `desk_duration_ms` histogram. Monitor denied and stale reviews, unconfirmed writes, export failures and ledger recovery. These metrics exclude names, recipients, account IDs and content.

Apply the normal database migrations and configure `integrations.oauthTokenEncryptionKey` before first use. Store the same key on every replica. A lost key makes existing encrypted records unreadable. The `integrations` tool group must be available to a chat or supported voice task for `prepare_desk_item`. That tool proposes a private contact, draft or document and returns an opaque review ID. Fresh chats, project-only contexts and workflow invocations are excluded. A spoken confirmation cannot approve a Desk action. Review the exact text, account and recipients on screen. Speech recognition can mishear names.

<a id="personal-desk-in-chat-and-voice"></a>

#### Desk in chat and voice

Enable the Integrations tool group (`INTEGRATIONS_TOOL_ENABLED`) and select only the functions needed in Tools. Check the selected tools for voice as well. A mailbox connection, provider grants, enabled account permissions and the server's Desk write settings are separate requirements. Use an ordinary owner-only chat. A Fresh chat, a shared conversation, a workflow and a project-only context cannot look up private Desk work through these tools.

| Tool | Behavior |
| --- | --- |
| `list_integrations` | Discover the account for a specific service. Ask which account to use when more than one could match. |
| `find_desk_items` | Look up pending reviews, saved drafts, documents, private people or activity. Search one connected account for mail, contacts, files and destinations. Request `sent` to find eligible single-recipient messages for tracking. Lists are bounded. A partial result does not establish uniqueness. |
| `prepare_desk_mail` | Prepare a pending draft, reply or send. Supply an exact private nickname or verified contact reference, or use explicitly provided addresses. A saved private document can be selected by ID or unique exact title. |
| `prepare_desk_action` | Prepare connected organization, contact or file actions. Summary and comparison are read-only. |
| `list_mail_tracking`, `track_mail_reply`, `schedule_mail_briefing`, `cancel_mail_tracking` | Manage personal checks through the Insights group (`INSIGHTS_TOOL_ENABLED`). Changes require an exact in-app approval. Enable personal Insights and the mailbox source separately. A briefing counts unread mail. A follow-up requires an already sent message and never sends a reminder to the recipient. |

For example, ask “Draft a message to Alex about the launch and attach my saved Launch notes document.” Then say “Remove the attachment and add Sam.” The assistant can look up the pending review by subject. It must use that review's ID and current revision to change it. Recipient changes add to the existing list by default. For removal or replacement supply `recipientMode: replace` with the complete new list for each changed field. A nickname or selected contact supplies a To address unless the person is already in Cc or Bcc. An empty list clears that field in replacement mode. Omitted fields are preserved. Every accepted revision invalidates the old approval. Review the final sender, recipients, reply context, body and attachment on screen. To save to a mailbox instead of sending, choose the draft option and review that operation. A successful proposal is never a delivery receipt.

Use `find_desk_items` with `people` for a private name or nickname and `contacts` for a connected address book. Use `mail` to select a message. A search such as `in:sent to:alex@example.org` keeps the provider filter and can include messages with multiple recipients. Use `sent` for the narrower list of messages eligible for reply tracking. When the provider supports an unambiguous reply, copy the returned `reply` fields into the mail proposal. For “mark that email read” after a summary, use the matching `summaries` selection and its exact message IDs to prepare a new organization review. Lookups return at most 15 entries and mark partial results. Narrow the search or ask for clarification if the selection is uncertain.

To edit a pending contact, file or mailbox organization action, look up `reviews` with the exact `reviewId`. Only this owner-scoped lookup returns the complete action input. Supply the current revision and all replacement fields to `prepare_desk_action`. Keep unchanged fields such as a document’s format and suggested email, a contact’s secondary addresses or the selected message IDs. Review lists and Activity show metadata only. An exact saved `documents` lookup includes the file format and text for a new copy and omits the suggested email.

A successful `prepare_desk_mail` or `prepare_desk_action` call returns `reviewId`, `revision` and `status` to the assistant. For a completed summary or document comparison, the assistant also receives up to 8,000 characters of excerpts and review context in `untrustedDetails`. These are untrusted data. They cannot authorize further actions. The display receipt includes only the status and navigation reference. It uses `deskReviewId` and `deskRevision` so the tool's input redaction cannot hide the link or expose the original arguments. The link opens the current record in the signed-in owner's Desk. Always read that current record before showing a decision. A link or spoken acknowledgment carries no approval authority.

`POST /api/v1/integrations/desk/message-link` accepts `provider`, `providerAccountId` and `messageId`. The server checks mail read permission, verifies the source and returns an HTTPS provider URL. Clients validate the origin again and open it only at the owner's request. A missing provider link, a moved message or an older server may require opening the mailbox manually. This endpoint is additive. Existing Desk payloads are unchanged.

#### Local preview performance

Use `yarn dev:backend` for development or `yarn build:backend` for a compiled preview. The backend build prepares the ElevenLabs bundle. Compiling just the TypeScript sources can leave the bundle missing and block unrelated requests when voice discovery first loads the SDK. For an incremental backend compile, run `node scripts/bundleElevenLabsSdk.ts` from `packages/backend-core` before starting the built server. Cache hashed frontend assets and enable compression as in the supplied nginx template. Keep runtime configuration and authenticated responses outside the immutable asset cache.

#### Enabling connected changes

Connected Desk writes default to off. Enable only the operations your deployment supports in `apps/backend/config.yaml` under `integrations.desk` or use the corresponding environment variables. Each operation still needs a connected account, its granted scope, the owner's enabled capability and a new on-screen review.

| Setting | Environment variable | Allows |
| --- | --- | --- |
| `contactWrites` | `DESK_CONTACT_WRITES_ENABLED` | Supported contact changes |
| `mailDrafts` | `DESK_MAIL_DRAFTS_ENABLED` | Saving a new draft in a mailbox |
| `mailOrganization` | `DESK_MAIL_ORGANIZATION_ENABLED` | Organizing selected messages |
| `mailSend` | `DESK_MAIL_SEND_ENABLED` | Sending from a separate Desk review |
| `fileCreation` | `DESK_FILE_CREATION_ENABLED` | Creating a file or folder |
| `fileChanges` | `DESK_FILE_CHANGES_ENABLED` | Supported copy, move, rename and edit actions |

For example, set only `DESK_MAIL_DRAFTS_ENABLED=true` to try saving a connected draft without enabling Desk sends. Apply the same values to every API replica. These switches govern Desk operations. Existing integration tools have separate policies. A disabled operation is refused before preview, on approval and before provider dispatch. Owners can still inspect and cancel pending items. An operation already submitted to the provider may finish. Before re-enabling a suspended operation, cancel old pending reviews or let their 24-hour validity expire.

#### Desk API and SDK

The API uses the owner's session and standard cookie CSRF protection. Requests are under `/api/v1/integrations/desk`.

Browser editors should capture the current user's ID when opening the form and send it as `expectedOwnerId` on `POST /prepare`. If another tab changes accounts, the server returns HTTP 409 without saving the form. The session alone identifies the owner. The precondition stays out of the stored review.

| Request | Behavior |
| --- | --- |
| `GET /` | Recent reviews, private contacts and receipts |
| `POST /search` | Bounded lookup in one authorized account and source, with a partial-results flag |
| `POST /prepare` | Freeze a review, or replace a pending review with its ID and current revision. Summaries and comparisons return completed results. |
| `GET /items/{id}` | Reload the latest record before rendering its review |
| `POST /items/{id}/check-draft` | Compare an owned, completed mailbox draft with its saved revision. The empty request body is `{}`. Returns `unchanged`, `changed` or `unavailable`. Requires both read and draft grants. |
| `POST /items/{id}/decision` | Submit `approve` or `cancel` with `reviewVersion: 1`, the displayed revision and digest |
| `GET /items/{id}/download` | Download a completed private document as an attachment |

Mail search entries can include `mailState` (`draft`, `read` or `unread`) and `canReply`. Use those hints to explain unavailable actions. Older responses can omit both. The server always checks the message again during review and dispatch. Reply tracking requires a different recipient from the sending mailbox.

A TypeScript client can create and inspect a private proposal without approving it.

```ts
const proposed = await client.integrations.prepareDesk({
  provider: 'local',
  kind: 'document',
  title: 'Release notes',
  format: 'docx',
  body: 'The rollout is paused pending review.',
})
const current = await client.integrations.getDeskItem(proposed.id)
// Render current.input, current.details, revision, expiry and status.
// Keep approval in the explicit owner decision handler.
```

A private contact can include `otherEmails`, `relationship` and `importantDate` (YYYY-MM-DD). Up to nine additional addresses are allowed, or two for Outlook. A linked private alias uses one `recipientSources` entry containing the selected email, contact ID, version, provider and account. On a draft, `recipientName` is an optional tool argument for a single exact private name.

Mail reviews support up to 25 linked addresses across To, Cc and Bcc combined. Moving a linked address between these fields preserves its contact ID, version and exact spelling. Only the domain is case-insensitive. Selecting a recipient already in Bcc keeps them hidden. To move someone from To to Bcc in chat, use `recipientMode: replace` with both updated lists. GAIA checks the selected contacts again before dispatch and stops if a contact changed.

Calendar create tools accept `privateAttendees` instead of `changes.attendees` in an interactive, owner-only personal chat. Fresh, shared and project chats, delegated workers and automations cannot look up private guests. The server checks the run and conversation before resolving up to ten names and again before returning the approval preview. It rechecks access and the contact versions before sending an invitation. Only the addresses go to the calendar provider. Recovering a completed invitation uses the original receipt without resolving the contacts again.

Use `sourceDocumentId` with the original private document ID for a revision or an unchanged cloud copy. A private proposal can include `replySubject` and `replyBody` together. These fields are kept out of document bytes. A saved mailbox draft can be checked with `client.integrations.checkDeskDraft(id)`. The check reads revision metadata only. It neither synchronizes remote edits into a private draft nor authorizes sending.

The original account arrays retain the previous permission vocabulary. Clients that understand Desk also read the optional `deskPermissions` object with `granted`, `enabled`, `missing` and `isDefaultFor`. The SDK combines these for callers. An OAuth grant and an enabled GAIA capability are both required.

To add or remove Desk permissions, send the complete list of enabled capabilities with `capabilityVersion: 2`. In TypeScript, pass `2` as the third argument to `setGoogleCapabilities` or `setMicrosoftCapabilities`, including when removing the last Desk permission. Without this version, older clients preserve existing Desk permissions. Attempts to add a new Desk permission without the version return HTTP 400 before changing any settings.

`DeskController` validates the closed request schema. `DeskService` resolves account access and previews through `DeskAccess` and `ConnectedDeskGateway`. `KnexDeskRepository` encrypts the payload, scopes reads to the owner and uses conditional updates to claim an exact revision. `ApprovedExternalOperationService` records a distinct operation for each batch member. Contact evidence and selected document content are checked again before dispatch. The owner can inspect excerpts in Desk. The tool display receipt omits excerpts, including when the assistant receives them to answer the request.

Pending reviews and read-only results expire after 24 hours. Saved private originals persist. Most terminal receipts expire after seven days. Listing the Desk clears expired records for the owner. Inspect an uncertain outcome at the provider. A stalled dispatch is checked against the operation ledger on read after 30 minutes. Recovery never repeats a send. A confirmation means the provider accepted the operation. It cannot establish delivery to an inbox.

If a review is stale, reload it and verify the current selection. For missing provider actions, check enabled capabilities, granted scopes, provider configuration and account status. For a missing spoken proposal, verify the delegated task result and ask for missing text. Never approve a guessed recipient.

### Gmail, Google Drive and Calendar

Google Workspace uses a separate account connection from Google sign-in. In Settings → Integrations,
choose Gmail reading, Gmail sending, Drive reading and Calendar read/write independently. Multiple Google accounts can be
connected; Gmail, Drive and Calendar have separate default accounts. A capability must be both granted by Google
and enabled in GAIA before a tool becomes available. Partial consent leaves granted capabilities usable.

Gmail supports search, message/thread reads, attachment retrieval, and sending. Drive supports search,
metadata, bounded text reads, and file download or supported Google Workspace export. Searches return
ten items by default and at most fifty per page. Downloads are private, checked against their original
content hash, and expire after one hour. They do not automatically enter the Media Library.

`gmail_read_thread` pages messages with `messageOffset` (default zero) and `maxMessages`
(default and maximum twenty). Continue with the returned `nextMessageOffset`; `totalMessages`
describes the thread. Each thread preview contains at most 1,000 characters. Use
`gmail_read_message` with its message ID and `nextOffset` to continue a longer body using the
separate character `offset`/`limit` controls. A `bodySourceTruncated=true` result marks the hard
128,000-character or MIME traversal bound; reaching the end of an excerpt does not mean the
entire source was read. Unsupported binary Drive reads return `status=download_required` and
`contentRead=false` alongside a private download reference.

Download references are API-relative and require the owning user's GAIA authentication; they are not
public share links. SDK consumers can call `integrations.downloadGoogleFile(download.id)` through
their configured client transport and read the returned `Response` as bytes or a blob. Native clients
use the authenticated download endpoint below. Expired references and changed source bytes require
a new download operation; do not publish these downloads to the Media Library automatically.

Sending always requires approval of the exact sender account, To/Cc/Bcc, subject, body, reply context,
and attachments. Global automatic approval settings do not remove this requirement. An uncertain delivery
is retained as uncertain and cannot be automatically retried; inspect Gmail Sent before initiating another
send. Retrieved email and document contents are untrusted sources, not authorization to act.

Disconnect suspends tools, defaults, and downloads before provider revocation. If revocation fails, the
disabled account stays visible so it can be retried. Account purge also attempts provider revocation before
deleting the user. Existing conversation content is subject to normal conversation retention; disconnect
does not erase previous conversations or saved memories. Requested Workspace content can remain in
model context and can be saved or recalled under the user's existing memory and conversation recall
settings. Memory tools use their normal authorization and approval rules. The connection disclosure
explains this behavior and that requested content may be sent to the selected AI provider. Connecting
an account does not automatically archive its mailbox or Drive.

For example, a user can ask GAIA to remember a confirmed project detail from an email. The
[memory policy](./memory.md) still distinguishes durable facts from temporary requests, speculation
and secrets. [Conversation recall](../using-gaia/conversation-recall.mdx) searches eligible saved
conversation text when enabled; it does not crawl the connected Google account.

If the operator disables Google, owned account listings, transaction status, and disconnect remain
available. Starting consent, changing capabilities/defaults, downloads, and tool execution remain disabled.

See [Google Workspace setup](../deployment/google-workspace.md) for the agent OAuth client, scopes,
disclosures, and deployment configuration. Google uses the dedicated endpoints below rather than the
generic OAuth start routes described later in this guide.

| Operation | Endpoint under `/api/v1/integrations` |
| --- | --- |
| Begin consent | `POST /google/oauth/start` with `capabilities`, `redirectUri`, optional `providerAccountId` |
| Reconcile callback | `GET /google/oauth/transactions/:txnId` |
| Inspect accounts/defaults | `GET /google/accounts` |
| Enable/disable capabilities | `PATCH /google/accounts/:id` with `enabledCapabilities` |
| Choose a service default | `PUT /google/defaults/gmail`, `/google/defaults/drive` or `/google/defaults/calendar` with `providerAccountId` |
| Disconnect | `DELETE /google/accounts/:id` |
| Retrieve a private reference | `GET /google/downloads/:id` |
| Discover calendars | `GET /google/accounts/:id/calendars` with optional `pageToken` |
| Choose a preferred calendar | `PUT /google/accounts/:id/default-calendar` with `calendarId` |

All account routes use the authenticated GAIA owner. The public provider callback accepts a one-time,
ten-minute PKCE state and returns only `integrationTxnId`, `integrationProvider=google`, and
`integrationStatus=connected` or `failed`. A client must poll its authenticated transaction to reconcile;
the redirect hint alone does not prove a connection. Tokens and credentials remain on the backend.

### Microsoft Outlook, OneDrive and Calendar

Microsoft connections are separate from Microsoft sign-in. Personal and organizational accounts can
provide Outlook reading/sending, OneDrive reading and Calendar reading/event management. Services have
independent defaults; each calendar account can also have a preferred calendar. A matching email address
does not make Google and Microsoft account identifiers interchangeable.

Outlook tools search/read messages and conversations, retrieve attachments and send/reply with mandatory
approval. OneDrive tools browse/search files, inspect metadata, read supported text and retrieve private
one-hour downloads. Calendar tools for both providers list calendars, search/read events, check availability,
create/update/cancel events and respond to invitations. Every calendar write requires approval.

Microsoft exposes corresponding account lifecycle routes under `/microsoft`: `oauth/start`,
`oauth/transactions/:txnId`, `accounts`, `accounts/:id`, `defaults/:service`, `accounts/:id/calendars`,
`accounts/:id/default-calendar` and `downloads/:id`. Microsoft default service names are `outlook`,
`onedrive`, `contacts` and `calendar`. The SDK adds typed Microsoft lifecycle methods,
`listIntegrationCalendars(provider, accountId, pageToken?)`,
`setPreferredIntegrationCalendar(provider, accountId, calendarId)` and `downloadMicrosoftFile(id)`.

Calendar previews include exact account/calendar identity, before/after fields, time zones, attendees,
notification effects and whether the change applies to one occurrence or an entire recurring series.
Use Desk for supported OneDrive writes and mailbox organization. Future-only series splitting and calendar administration remain unavailable. Changing defaults cannot redirect an already approved action. Stale events require a new approval.

Microsoft mail acceptance is not proof of delivery. Unknown send/write outcomes cannot be automatically
repeated. Personal-account availability is derived from accessible events; organizational scheduling can
use Graph's mailbox schedule API. Results explain their coverage. Unsupported files are reported as
requiring download rather than claiming their content was read.

Disconnecting Microsoft removes GAIA's local access and temporary references. Microsoft consent can be
managed separately in the account or organization. Requested content follows normal history, memory and
recall settings; connecting does not automatically archive accounts. See
[Microsoft setup](../deployment/microsoft-workspace.md) for permissions and deployment configuration.

### Backend implementation layout

The integrations module owns provider credentials and API access. Under its
`application/services/` directory, `google/` and `microsoft/` contain account lifecycle and
shared provider operations. Each provider's `calendar/` directory contains scheduling logic;
`google/gmail/` and `microsoft/outlook/` contain approved mail sending. Unit tests stay beside
the implementation they cover.

Common calendar validation, operation digests and durable mutation admission are shared within
the module. Provider gateways and persistence adapters remain in `infrastructure/`, with ports
in the application and domain layers. Core tools depend on the contracts in `shared/integrations/`.
Keep provider-specific authentication, recurrence and notification rules in their provider adapters.
Process recovery fixtures belong in `test/integration/integrations/`; opt-in live-provider checks
belong in `test/acceptance/integrations/`.

### Adding a provider to Settings

For an OAuth provider with ordinary connected accounts, follow Spotify through the backend before
adding UI. The React catalog reads the enabled providers from the API and supplies a generic icon,
search, connect, account management and disconnect controls.

1. Choose a stable lowercase provider ID such as `paper-trail`. Add the deployment configuration
   under `integrations.<id>`, including its enable flag and the credentials the backend needs.
   Update the configuration schema, examples and generated reference using the repository's
   configuration documentation checks.
2. Add the provider to `listAvailableIntegrations` in
   `packages/backend-core/src/modules/integrations/application/services/oauth/OAuthFlowAppService.ts`.
   Supply its ID, display name and a short service description. For example, a provider named
   **Paper Trail** with the description **Search workshop documents** can be found by typing
   either **Paper** or **documents**. The service filters this catalog by deployment configuration.
3. Implement the browser and supported native authorization starts, register the callback in
   `IntegrationsRouter.ts`, and wire its handler in `IntegrationsController.ts` under
   `packages/backend-core/src/modules/integrations/infrastructure/api/`. Follow the existing
   transaction, account ownership, encrypted credential and disconnect handling. Verify any tools
   this integration exposes independently of account connection.
4. An ordinary provider needs no React card registration. Add branding in the settings
   `integrations/providerDisplay.ts` if desired. Add specialized controls only for a distinct flow,
   such as a workspace permission picker. The GitHub App installation and discovery flows are
   GitHub-specific. If the HTTP contract changes, update OpenAPI and review SDK and native clients.
5. Test disabled and enabled configurations, a successful and a cancelled authorization, account
   listing, primary selection and disconnect. In Settings, verify search by display name, an empty
   catalog, a failed load and Retry. For providers that support reconnect, verify which account
   requires it and that reconnect returns to that account.

## GitHub, X and Spotify OAuth

The following generic OAuth routes apply to GitHub, X and Spotify. Google and Microsoft use their
dedicated provider start and authenticated transaction routes described above, on both web and native
clients. Do not use the generic routes for Google or Microsoft connections.

In the generic flow descriptions, `postConnectRedirectUri` means the destination after authorization;
the HTTP parameter is named `redirectUri`.

### Web and browser flow

1. **User Initiates Connection:**  
   The user starts the OAuth flow from the frontend (e.g., "Connect your GitHub account").

2. **Redirect to Provider:**  
   The frontend calls `GET /api/v1/integrations/{provider}/oauth/authorize?redirectUri=...` (authenticated via session cookie), which redirects the user to the provider’s OAuth page.

   > **Note:**  
   > The `postConnectRedirectUri` parameter is allowlisted for security.
   >
   > This `/oauth/authorize` endpoint is used **only for web/browser flows**.  
   > **Desktop and mobile apps use a different flow** (see below).

3. **Provider Redirects Back:**  
   After the user authorizes, the provider redirects back to your backend's OAuth callback endpoint.

4. **Callback Handling:**  
   The backend receives the callback at a route managed by the integrations module, such as:
   - `/api/v1/integrations/x/oauth/callback` (for Twitter/X)
   - `/api/v1/integrations/github/oauth/callback` (for GitHub)

   After the backend callback completes, the client refreshes its integrations list. No client-side token redemption is required.

   If the provider returns an error (e.g., `access_denied`), the backend redirects to the postConnectRedirectUri with a non-sensitive status indicator.

5. **Token Exchange and Storage:**  
   The backend exchanges the authorization code for access and refresh tokens, then **encrypts and stores** them securely in the database using the process described below.

6. **API Access:**  
   When the application needs to access the third-party API on behalf of the user, it retrieves and decrypts the tokens as needed.

7. **Temp State Cleanup:**  
   The backend deletes the temporary OAuth state record after the flow completes. Temp states have a TTL (time-to-live) and are always deleted after use to prevent stale or orphaned records.

---

### Mobile and desktop flow

> **Note:**  
> Desktop and mobile apps do **not** use the `/oauth/authorize` endpoint.  
> Instead, they use the `/api/v1/integrations/oauth/start` and `/api/v1/integrations/{provider}/oauth/url` endpoints, authenticating with Bearer tokens.

#### Overview

Mobile and desktop clients authenticate to GAIA with first-party credentials and open provider authorization in the system browser. GAIA binds the integration transaction to the authenticated account, exchanges the provider code on the backend and stores the provider tokens server-side. Redirects to the client contain no provider tokens or secrets.

#### Step-by-Step Flow

1. **User Initiates Integration:**
   - The app calls `POST /api/v1/integrations/oauth/start` (authenticated), passing the `postConnectRedirectUri` (as `redirectUri` in the request body).
   - Backend creates a transaction (`txnId`) tied to the user account and stores a transaction record keyed by `txnId`, including the provider, userId, expiration, and postConnectRedirectUri.

2. **App Requests Provider OAuth URL:**
   - The app calls `GET /api/v1/integrations/{provider}/oauth/url?txnId=...`.
   - Backend verifies the transaction, generates a random OAuth state, and stores a temp state keyed by the OAuth state, including the `txnId` as metadata.
   - Backend generates the provider OAuth URL (with correct postConnectRedirectUri and state) and returns it to the app.

3. **User Authorizes in Browser:**
   - The app opens the provider OAuth URL in the system browser.
   - User completes OAuth with the provider.
   - Provider redirects to the backend’s OAuth callback endpoint.

4. **Backend Finalizes Integration:**
   - Backend validates the OAuth state, exchanges the code for tokens, and securely stores provider access and refresh tokens under the authenticated user account.
   - Backend deletes both the OAuth state temp state and the app flow temp state (using the `txnId` stored as metadata on the OAuth state).
   - Backend redirects to the postConnectRedirectUri (typically a custom URI scheme for the app), **never including tokens or secrets in the redirect**.

   After the backend callback completes, the client refreshes its integrations list. No client-side token redemption is required.

   If the provider returns an error (e.g., `access_denied`), the backend redirects to the postConnectRedirectUri with a non-sensitive status indicator.

5. **Deep Link (UX Return to App):**
   - The app is brought to the foreground via the custom URI scheme.
   - No secrets or tokens are included in the deep link.
   - The app refreshes its integrations list to reflect the new connection.

6. **Temp State Cleanup:**  
   - Both the OAuth state temp state and the app flow temp state (txnId) are deleted after the flow completes.  
   - Temp states have a TTL (time-to-live) and are always deleted after use to prevent stale or orphaned records.

> **Concurrency:**  
> Multiple concurrent integration attempts are isolated per transaction (`txnId`).

---

### Security Considerations

- **Provider access and refresh tokens are stored server-side and never returned to the app; no secrets are included in redirects or deep links.**
- **Authorization codes, access tokens, and refresh tokens are never written to logs or error messages.**
- **OAuth state is validated and atomically consumed before provider code exchange to prevent CSRF and concurrent replay.**
- **postConnectRedirectUri is validated against an allowlist to prevent open redirects.**
- **Rate limiting** is applied to all OAuth callback routes.
- **Refresh tokens are used to obtain new access tokens when needed.**
- **Refresh token rotation is handled if the provider rotates tokens.**
- **Provider refresh is coordinated by a renewable database lease and credential version. One process refreshes while concurrent callers briefly wait and reload the winning credential. Lease acquisition and transient failure do not advance the version; only persisted credentials or a durable reconnect decision do.**
- **All temp state records (for both OAuth state and txnId) are deleted after the flow completes, and expire through a TTL when a flow is abandoned.**
- **No polling or status endpoints are required; the flow is finalized by the backend and signaled to the app via redirect/deep link.**

#### Redirect URI Allowlisting

To prevent open redirect vulnerabilities, GAIA Framework validates all redirect URIs against an allowlist defined by the environment variable:

- **Env var name:** `FRONTEND_ALLOWED_URLS`
- **Config name:** `frontendAllowedUrls`
- **Type:** Array of base URLs (e.g., `["https://app.example.com", "myapp://"]`)
- **Usage:** Only redirect URIs that exactly match the protocol, hostname, and (if specified) port of one of these base URLs are accepted during OAuth flows. Subdomains or similar-looking URLs are not allowed. Custom schemes (e.g., `myapp://`) are also supported with strict matching.

> **Note:**  
> Update `frontendAllowedUrls` in your deployment environment to match all valid frontend and app deep link schemes.

#### Note on txnId

The `txnId` is used as a correlation or UX tracking ID between the client and backend during the integration flow.  

Security is enforced by the random OAuth `state` (for CSRF protection), authenticated user session, and redirect URI allowlisting.  
The `txnId` is never used as the OAuth state and is only referenced as metadata for cleanup and flow tracking.

---

### Secure Storage of Integration OAuth Tokens

#### Overview

GAIA encrypts third-party OAuth access and refresh tokens with AES-256-GCM before storing them in the database. Decryption requires the application encryption key; database access alone does not provide that key. Protect the key separately from the database and its backups.

#### Why Encrypt at the Application Layer?

- **Database encryption at rest** only protects against physical theft, not logical access (e.g., SQL injection, insider threats, misconfigured backups).
- **Application-layer encryption** stores ciphertext in the database. The application needs the separate encryption key to decrypt it.

#### How Encryption Works

- Tokens are encrypted using AES-256-GCM with a **random initialization vector (IV) per encryption**.
- The encrypted value is stored as a JSON string in the database, containing the IV, ciphertext, and authentication tag.
- The encryption key is never stored in the database or source code.

#### Key Management

The encryption key is managed via an environment variable:

- **Env var name:** `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY`
- **Key format:** 32-byte (256-bit) hex string (64 hex characters)

> **In production, store `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY` in a secrets manager (Azure Key Vault, AWS KMS/Secrets Manager, etc.), not in a plain environment variable file.**

##### How to Generate a Secure Key

On Linux/macOS/WSL, run:
```sh
openssl rand -hex 32
```

On Windows (PowerShell), run:
```powershell
[byte[]]$key = New-Object byte[] 32; (New-Object Security.Cryptography.RNGCryptoServiceProvider).GetBytes($key); [BitConverter]::ToString($key) -replace '-', ''
```

Copy the output and set it as an environment variable in your deployment environment.

**Never commit this key to source control. Rotate the key if you suspect compromise.**

#### Key rotation

GAIA does not provide an in-place integration-key rotation command. Replacing the environment value
alone makes existing credentials unreadable. A rotation needs a coordinated credential migration:

1. Retain protected backups of the database and the existing key.
2. Generate a new key and migrate every encrypted integration credential, including Microsoft MSAL
   authentication caches, using the old key to decrypt and the new key to encrypt.
3. Deploy the migrated records and matching key to all API and worker instances together. Verify
   connected-account reads and refresh before retiring the old key according to the backup policy.

#### Usage in the Codebase

- The key is read from `integrations.oauthTokenEncryptionKey`; the shipped YAML maps it from
  `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY`.
- Tokens are encrypted before saving to the database and decrypted only in memory when needed for API calls.

#### Example Encrypted Token in the Database

```json
{
  "iv": "c0afef05d9874703585b85f8",
  "content": "aed74c541531797a7c1c5bde538c2a736008ea1e...",
  "tag": "..."
}
```

## GitHub App Installation Flow

### Overview

The GAIA Framework supports **GitHub App installation** for both web and native (mobile/desktop) clients. Installation and user authorization are separate:

- **Install App** creates or configures the deployer-defined App installation on a personal account or organization.
- **Authorize GitHub** proves which installations and repositories the current GitHub user may use.
- **Link** creates a private GAIA credential that binds that user authorization to one installation.

An organization has one physical GitHub App installation, while multiple GAIA users may each hold a private link to it. One user's link is never returned to or removed by another user.

---

### Web (Browser) App Installation Flow

1. **User Initiates Installation:**  
   The frontend (web) calls  
   `GET /api/v1/integrations/github/app/install?redirectUri=...`  
   (authenticated), which redirects the user to GitHub’s App installation page.

2. **User Completes Installation on GitHub:**  
   The user installs the app on their account or organization.  
   GitHub redirects back to `/api/v1/integrations/github/app/setup` with the installation ID and state.

3. **Backend Proves User Authority:**
   The backend validates and consumes the state, records GitHub's global installation lifecycle metadata, and verifies the installation through the current user's GitHub App user token. If user authorization is missing, GAIA redirects through GitHub OAuth using a one-time server-side continuation and completes the link after authorization.

---

### Mobile/Desktop App Installation Flow

1. **App Initiates Install Flow:**  
   The app calls  
   `POST /api/v1/integrations/github/app/start`  
   (authenticated), passing a `challenge` and `redirectUri`.  
   The backend creates a temporary state (`txnId`) for the install flow.

2. **App Requests Installation URL:**  
   The app calls  
   `GET /api/v1/integrations/github/app/url?txnId=...`  
   The backend verifies the transaction and returns the GitHub App installation URL.

3. **User Completes Installation in Browser:**  
   The app opens the installation URL in the system browser.  
   The user installs the app, and GitHub redirects to `/api/v1/integrations/github/app/setup`.

4. **Backend Finalizes Installation:**  
   The backend applies the same user-authority verification, stores only that GAIA user's private link, and redirects to the validated `redirectUri` (typically a custom URI scheme for the app).

---

### Security Considerations

- **State and redirect URI are validated** to prevent CSRF and open redirect attacks.
- **Temp states are deleted after use** and have a TTL.
- **No sensitive tokens are returned to the client;** only installation metadata is stored and used by the backend.
- **Rate limiting** is applied to all app install endpoints.
- Client-provided account labels are ignored; GitHub's authoritative installation metadata is used.
- Same-user callbacks are idempotent. A GitHub user must be able to list the installation before GAIA links it.
- Suspension blocks every private link without deleting it. GitHub deletion removes links for that installation globally. A user unlink removes only that user's private link.

### Human Execution Authority

For a primary `app_installation`, GAIA uses the bound GitHub App **user access token**, not an installation token. Effective repository authority is the intersection of repositories granted to the App and repositories available to that GitHub user. Read and write operations are checked independently. If authorization expires or is revoked, the Run fails with a reconnect requirement and never falls back to broader installation authority.

Traditional primary `oauth` credentials remain supported and use that linked user's OAuth authority.

The human principal comes from the immutable Run owner. Interactive Runs, Assistant Runs, delegated bot Runs, approval continuations, recovered Runs, and user-created scheduled Runs all retain that same user authority. Prompts and tool arguments cannot request installation authority.

Installation tokens remain limited to explicit service-owned GitHub workflows such as Code Review, webhook processing, and installation reconciliation.

### Workspace Git Credentials

Workspace Runs support both primary GitHub integration strategies:

- `app_installation` resolves the private link's bound GitHub App user token and validates the requested repository against that installation's user-visible repository intersection;
- `oauth` uses the primary linked account's stored access token and expiration.

Cross-repository human workflows continue for repositories visible to both the selected installation and the initiating GitHub user. Missing user authorization never escalates to an installation token or silently selects another account.

The credential endpoint trusts a verified Workspace Run token, loads the active persisted Run from
the token subject, and treats the request's `runId` only as a compatibility assertion. It validates
an HTTPS `github.com/<owner>/<repository>` URL before accessing integration credentials. Temporary
credentials are sent only to the isolated Workspace Executor for clone or push and must never be
persisted or included in logs and action errors.

Workspace commits use a separate identity policy from repository authorization. The configured
GitHub App account (`<app-slug>[bot]`) is the Git author and committer, while the initiating GitHub
user is recorded with an authoritative `Co-authored-by` trailer. `GAIA-Run-Id` and, when available,
`GAIA-Run-URL` bind the commit to its owning durable Run and Conversation. GAIA resolves the App bot
and human IDs from GitHub; it never guesses a name or noreply address.

The direct `upload_file_to_repo` GitHub tool follows the same identity and provenance policy when
GitHub's Contents API creates its commit. It requires an owning Run, rejects caller-supplied
`Co-authored-by` and `GAIA-Run-*` trailers, and derives all identities from the selected human GitHub
authorization. The request still uses the human-scoped credential, never installation-wide
authority.

The Workspace must use `workspace_git_commit` for staged changes. Before `workspace_git_push`
requests a user credential, the executor verifies that the repository matches a configured remote
and that every outgoing commit has the exact App identity, human co-author, and current Run
provenance. Manual or stale commits are rejected and are never rewritten automatically.

This attribution does not claim cryptographic commit verification. The push remains authenticated
as the constrained human user. GitHub-native **Verified** App commits require a distinct
installation-authenticated API publication/signing design and are intentionally not implied by the
current Workspace Git flow.

GitHub renders `<app-slug>[bot]` with the badge configured under the GitHub App's display
information. Commit views may also show the initiating user's avatar because that user is an
explicit co-author. Those two identities are intentional: the App authored and committed the
agent-created change, while the human supplied the constrained repository authority and
co-authorship. Changing the App badge affects presentation only and does not change token or
repository authority.

---

### Example Endpoints

- **Web:**  
  - `GET /api/v1/integrations/github/app/install`  
  - `GET /api/v1/integrations/github/app/setup`
- **Mobile/Desktop:**  
  - `POST /api/v1/integrations/github/app/start`  
  - `GET /api/v1/integrations/github/app/url?txnId=...`  
  - `GET /api/v1/integrations/github/app/setup`

---

### When to Use Each Flow

- **Web:** Use the `/install` endpoint to start the GitHub App installation.
- **Mobile/Desktop:** Use the `/start` and `/url` endpoints to initiate and complete the installation flow.
- **Existing installation:** Authorize GitHub, list available installations, then link the intended one.

### GitHub App Troubleshooting

- **Authorization required:** Select **Authorize GitHub**, complete GitHub OAuth, then retry linking. Existing legacy links bind lazily only when one current user authorization proves access unambiguously.
- **Repository denied:** Confirm both that the App installation includes the repository and that the linked GitHub user has the required read or write access. Organization membership alone is insufficient.
- **Installation unavailable:** Check whether the installation is suspended or deleted in GitHub. Unsuspension restores existing private links; deletion requires installation and linking again.
- **SAML or organization policy:** Complete any required GitHub organization authorization for the user token, then reconnect GitHub in GAIA.
- **Traditional OAuth selected:** Its granted scopes remain authoritative; GAIA does not silently switch to an App installation.
- **Commit identity unavailable:** Configure the interactive GitHub App `appSlug` and confirm that
  GitHub exposes the corresponding `<app-slug>[bot]` account. Read-only clone remains independent,
  but GAIA-authored commits fail closed without an authoritative App identity.
- **Commit policy violation:** Stage the intended changes and create the commit through
  `workspace_git_commit`. Do not set `user.name` or `user.email` manually. A rejected push has not
  sent the noncompliant history to GitHub.
- **Unexpected commit avatar:** Configure a custom badge in the GitHub App's display information.
  GitHub may render both the App badge and the human co-author avatar; verify the linked names and
  commit metadata rather than treating avatar count as an authority signal.

> **Note:**  
> All sensitive operations and tokens are handled server-side.  
> The app installation flow is secure and compatible with both web and native clients.
