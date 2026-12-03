---
sidebar_position: 32
---

# Projects

Projects organize a user's private chats and supply instructions to future invocations in those
chats. They are optional: integrations can continue creating ordinary conversations without a
project. The backend resolves project context consistently for interactive Runs, scheduled Runs
and realtime instruction preparation; clients do not compose or copy those instructions.

## Start a project chat

1. In the React sidebar, open **Projects** and create a project. Choose **Default** to use
   Personal and Default-project context, or **Project-only** to keep GAIA retrieval inside this project.
2. Add instructions you want every project chat to follow. For example, a research project
   might ask GAIA to cite the uploaded reference and flag unanswered questions.
3. Open the project's **Knowledge** tab to upload a reference. Once processing finishes, start
   a **New chat** and ask about the document. The chat needs the `search_kb` tool to search it.
4. To save a decision for later chats in the project, say “Remember that we use metric units.”
   Open the project's **Memories** tab to see the saved fact. The [retrieval modes](#retrieval-modes)
   determine which other chats can recall it.

## Using Projects in React

The sidebar places **Projects** above **Chats**. Select the Projects heading for all projects,
use its plus button to create one, or open a project by selecting its name. Separate chevrons
expand or collapse its recent chats. Each project initially shows five chats; **Load more** reveals
five more at a time. An open conversation stays visible even when it is older. The project page
supports chat search, new chats and settings for its name and instructions, plus
**Knowledge** and **Memories** tabs backed by the existing upload and memory managers. The global
Chats list continues to contain both project and unassigned conversations, ordered by
conversation activity. Moving a chat does not fabricate activity or duplicate its history.

### Default Assistant for new chats

In **Project settings**, choose a **Default Assistant** or leave **No Assistant** selected.
**New chat** uses the current project default and its configured model. The arrow next to
**New chat** lets you start one chat with a different Assistant or with **No Assistant**.
In the sidebar, the **+** beside a project starts a chat with that same project default.
Select the project name to open its page, or the chevron to show or hide its chats.
Ordinary chats, existing project chats and chats moved into a project keep their selections.
Deleting the default Assistant clears the preference.

The chat uses its selected Assistant's instructions and tools alongside the project's
instructions. Its project determines the scope of memory and Knowledge retrieval. For
example, using the same Assistant in two Project-only projects keeps their sources separate.

Project creation accepts an optional owned `defaultAssistantId`. With the revision-checked
project PATCH, omit the field to preserve it or send `null` to clear it. Project responses
omit the field when unset. When creating a project conversation, omit `assistantId` to inherit
the default, pass an ID and model to override it, or pass `null` to use the supplied model alone.
The HTTP API and SDK both treat an empty Assistant ID as an omitted choice.

### Pinning and navigation

Select the project name and use the pushpin beside **Settings** on its page.
Pinned projects appear first in the sidebar and Projects page. Each group stays alphabetical,
regardless of when you pinned a project. Select the pin again to unpin. GAIA saves pins
to your account and uses the same order across sessions. Pinning leaves chat activity,
instructions and memory scope unchanged.

Inside a project chat, the top bar shows a folder and project name next to **New Chat**.
Select that link to open the project. Long names truncate on narrow screens; the full name
remains available to assistive technology. Ordinary chats have no project indicator.

Use **Move to project** in a chat's menu to assign it, move it elsewhere, or choose **No project**.
Delete from Project settings, with a confirmation. A Default project can detach its chats when
deleted, but its memories and Knowledge must first be moved or deleted explicitly. A Project-only
project must be completely empty, including chats, before deletion. Active or approval-waiting Runs,
voice sessions, legacy realtime connections and retained workers block moving their conversation
or deleting its project. Finish the work, end the call or close the worker first. Renaming or editing instructions does not alter an already admitted Run.

Project settings use a revision check. If another client edits the project, stale saves fail with
409 and preserve the editor's draft so the user can reload and reconcile it. Project changes also
emit a durable `project.updated` user event in the existing conversation event family.

## Instructions and memory

The composition is Assistant identity (or the applicable bundled fallback), Project instructions,
then the existing selected customization: rendered Prompt, explicit request, Conversation
personalization or eligible user-global personalization. Existing conversations retain their
personalization snapshots. Clearing a chat's customization does not reapply subsequently changed
global settings. See [Instructions](../core-concepts/instructions.md).

Each admitted Run stores its final provider-neutral instruction string and project provenance.
Moving or deleting a project never rewrites historical Runs. Project instructions are normalized
user-owned records in the existing `instructions` table, with a private foreign key on `projects`.

### Retrieval modes

Choose the mode when creating a project. Existing projects use **Default**; the mode cannot be
changed later because earlier responses may already contain retrieved information.

| Execution context | Eligible GAIA memory, conversation recall and Knowledge |
| --- | --- |
| Ordinary chat | Personal material and the user's Default projects. Project-only sources are excluded. |
| Default project | The same eligible material, with new saved memories associated with that project. |
| Project-only project | Only material associated with this owned project. Outside chats cannot retrieve it. |

Existing memory/recall preferences, participant authorization, feature availability and token
budgets still apply. These modes restrict GAIA-managed retrieval, not connected services or
external tools. They do not remove existing transcripts, summaries or copied content. Moving a
chat changes future retrieval eligibility; it does not move its saved memories or documents.

Owner-facing management remains separate from AI access. The global Knowledge and memory
managers can show all of the owner's resources, including private projects. Association labels
and explicit **Move** actions identify their destination. Project tabs list and clear only their
own resources. Moving a document changes access metadata without uploading or embedding it again.
Moving identical memories into an already occupied scope returns a conflict rather than merging
records silently. New tool-created memories record their originating conversation.

“Remember this” uses the current context. In an ordinary chat the fact goes into Personal.
In either project mode the fact goes into that project. Existing `create_memory` calls
that supply only `content` keep this behavior.

For a preference you want to use across chats, ask explicitly, for example “Remember in
Personal that I prefer metric units.” GAIA uses the same tool with `destination: "personal"`.
Ordinary chats and Default projects can save it directly. From a Project-only chat, GAIA
shows the exact wording and Personal destination in the normal approval card. This
confirmation is required even when optional tool approvals are disabled. Approve saves
that fact once. Reject leaves it unsaved.

Ordinary chats and Default projects can retrieve Personal memories. Project-only
chats still retrieve only their own project memories. A chat where you stated the fact can
also see it in its own message history. To change the destination of an existing record,
use **Memories → Manage memories → Move → Personal**.

Knowledge retrieval also respects existing tool preferences. Enable `search_kb` under
**Settings → Tools**, or include it in the selected Assistant's tool list. Uploading a
reference does not enable tools or override an Assistant's explicit tool restrictions.


Project-only disables the account-wide knowledge graph, both in advertised tools and server-side
handlers. Project-scoped graph relationships are not implemented. Shared projects and project-level
model/tool preferences remain outside this feature.

### Execution and recovery

The backend resolves a trusted scope from the authenticated conversation and captures it in the
Run execution snapshot. Model-supplied resource IDs can only narrow access. Scope is revalidated
on execution and passed to automatic memory, tool calls, approvals, provider continuation and
recovery. Missing or inconsistent scope on restricted recovery fails closed.

Subagents inherit the parent scope even though their internal conversations are not project chats.
Retained workers cannot be reused across different project contexts. Scheduled Runs capture their
destination scope for tools; they retain their existing behavior of not automatically injecting
interactive saved-memory context. Voice and realtime instruction/memory preparation use the same
resolver. Legacy realtime connections hold a renewable database lease so another host cannot move
their conversation while its context is in use; loss of the lease closes the connection.

Retrieval filters apply before candidate limits and ranking, including both PostgreSQL and SQLite
vector paths. Memory results and recalled sources are checked against canonical ownership and
current association. Recall cursors bind to scope; stale index entries cannot grant access after
a move. Semantic fallback keeps the same scope.

## HTTP and SDK

All operations require the existing authenticated user context. IDs belonging to another user
return 404. Shared, service/bot and internal worker conversations cannot enter private projects.

| Method and path | Behavior |
| --- | --- |
| `GET /api/v1/projects` | Return the user's projects, pinned first and alphabetical within each group. |
| `POST /api/v1/projects` | Create with `name`, optional `defaultAssistantId`, `instructions` and `memoryMode` (`default` or `project-only`); return 201 Project. |
| `GET /api/v1/projects/{id}` | Return the owned Project. |
| `PATCH /api/v1/projects/{id}` | Supply `expectedRevision` and at least one change to `name`, `instructions`, `pinned` or `defaultAssistantId`. Use `null` to clear the default Assistant. |
| `DELETE /api/v1/projects/{id}` | Delete subject to the content/activity rules above; return 204, or 409 if blocked. |
| `PUT /api/v1/projects/conversations/{id}` | Set `{ projectId: string \| null }`; return 204. |

Names are trimmed before validation and must contain 1–120 Unicode code points after trimming; instructions allow up to 32,768 characters.
Empty instructions clear the project layer. Responses expose ISO timestamps and a revision,
never a writable instruction-owner ID. Conversation creation accepts optional `projectId` and
checks ownership before persisting it. Run responses expose their admission-time `projectId`.

Both browser and Node clients expose `client.projects`:

```ts
const project = await client.projects.create({
  name: 'Aurora research',
  memoryMode: 'project-only',
  instructions: 'Use metric units and distinguish evidence from assumptions.',
});

await client.projects.moveConversation(conversationId, project.id);

const updated = await client.projects.update(project.id, {
  expectedRevision: project.revision,
  instructions: 'Use metric units. Cite the supplied research where possible.',
});

await client.projects.moveConversation(conversationId, null);
```

The generated OpenAPI document specifies request schemas, errors, authorization and examples.
SDK mutations do not automatically retry creation or ambiguous failures.

## Persistence and compatibility

The phase-one migration creates `projects` and nullable conversation/Run project IDs. The context
migration adds the creation-time mode, nullable resource associations, scoped memory uniqueness,
provenance and realtime leases. Existing memories/documents stay personal and existing projects
stay Default. Default project deletion can detach conversations; Run provenance is kept
without a foreign key to the deleted project. Ownership, revision checks and Run-admission/move
coordination are enforced in persistence transactions rather than only in the UI.

The feature does not require a project on external integrations or change existing model,
Assistant, tool, message, memory or Knowledge request shapes beyond optional project metadata.

New interactive and scheduled trigger messages are committed with their Run in one transaction.
A project-membership conflict rejects both writes before read/activity updates. Existing scheduled
trigger messages are reused, while voice admission keeps its pre-existing trigger. Custom
`RunRepository` adapters must implement `saveWithTrigger` with the same atomic behavior; the
built-in Knex adapter provides it. Bot-origin chats and chats with retained service-binding history
remain ineligible for private Projects, including after their service account is removed.

### Resource management API

- `POST /memories` accepts optional `projectId`; omission retains personal creation.
- `GET /memories` and `DELETE /memories` accept a project filter. Omission retains the existing
  owner-wide operation; `projectId=personal` selects only unassigned memories.
- `PUT /memories/{id}/project` accepts `{ "projectId": "owned-project-uuid" }` or null for personal.
- Multipart `POST /embeddings/documents` accepts optional `projectId` alongside `file` and
  `requestId`. Reusing a request ID with another destination returns 409.
- `GET /embeddings/documents` accepts the same optional project/personal filter.
- `PUT /embeddings/documents/{id}/project` moves a ready or failed document and its chunks.
  Queued/processing uploads must settle first. Downloads, retries and deletions remain owner-only.

Paths above are relative to `/api/v1`. SDK clients expose scoped creation, moves, listing/clear and document association methods. The corresponding classes are `MemoriesClient` and `EmbeddingsClient`; optional parameters
preserve existing call signatures. Raw HTTP management filters do not grant AI retrieval authority.

Memory responses add optional `projectId` and `sourceConversationId` fields. Existing GAIA SDKs
read these responses without rejecting unknown properties, and the legacy list and paginated
envelopes are unchanged. Consumers that strictly validate against the previous closed OpenAPI
`CoreMemory` schema must regenerate their response validators before this rollout. The project
PATCH contract requires the revision and at least one change. The create and update contracts
validate names after trimming. Regenerate client validators to pick up these corrections.

Custom persistence adapters must implement the extended scope-aware memory, embedding and recall
ports, final memory revalidation and `ConversationContextLeaseRepository`. Deploy migrations before
running the new code. Do not mix old retrieval workers with Project-only data: older binaries do
not enforce the new scope. Rollback is refused while scoped resources or Project-only projects
remain; explicitly migrate/delete them before downgrading. SQLite FTS triggers and existing
projections are preserved by the migration.
