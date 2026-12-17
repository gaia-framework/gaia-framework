---
title: Adaptive Identity
sidebar_position: 13
---

# Adaptive Identity

When enabled, the built-in GAIA can remember an experience with its owner, reflect on what the experience meant and carry a supported preference or lesson into another chat. The same owner has the same built-in identity across clients, calls and models. Each named assistant has a separate journal. A reflection records the assistant's interpretation of an interaction. It does not establish subjective awareness.

## Opening the journal

On Web, **Settings → GAIA Identity → Open identity page** opens the full management page at `/identity`. A named Assistant has its own page at `/assistants/{assistantId}/identity`. Windows opens a dedicated Identity page from Settings, the active chat, the Assistants list or an Assistant editor. At wide widths, the journal and entry are side by side. Back restores the destination, selection, filters, scroll position and any unsaved correction. On Android and iOS, open GAIA Identity in settings, or use the journal shortcut to open the participating identity and project. **Overview** shows tendencies and the latest reflection. In **Journal** you can review the original wording, source, corrections and affected entries before forgetting. **Changes** links a profile change to its supporting entry. User facts remain in **Memory**.

## What can be remembered

| Kind | Example |
| --- | --- |
| Experience | “We tried a slower speaking pace during the evening rehearsal.” |
| Reflection | “I think I rushed through the first part of the rehearsal.” |
| Preference | “I prefer a longer pause between rehearsal steps.” |
| Lesson | “Leave time for the owner to take a note before continuing.” |

Entries retain their source conversation and message, supporting excerpt, location, author, date of the experience and recording time. The entry types can stand on their own. An experience can be meaningful without producing a lesson. One owner's preference does not establish a preference of the assistant.

## Owner controls

Open **Settings → GAIA Identity** for built-in GAIA or open **Identity** for a named assistant. The badge shows the saved mode for that identity. The destination selector controls which profile or journal you are viewing.

| Identity mode | Behavior in eligible chats and calls |
| --- | --- |
| **Off** (`off`) | Keeps the existing journal available for review. GAIA does not recall from it or add entries. |
| **Recall only** (`use`) | GAIA can use existing entries. New conversations do not contribute to the journal. |
| **Recall and form new memories** (`learn`) | GAIA can use its journal and form new experiences, reflections, preferences, or lessons from eligible conversations. Supported voice routes can contribute finalized caller speech. |

For example, GAIA can reflect on how a rehearsal went without saving a preference about the owner. These modes govern the assistant’s journal. Saved user facts and conversation recall have their own controls in [Memory](./memory.md). Fresh chats and calls always skip adaptive recall and learning.

The mode is a preference. Actual learning also requires deployment support, a configured reflection model, permission to learn from future conversations, and conversation history. **Reflection worker** reports the host heartbeat independently.

Review the journal by location, type, author, date or text. Select an entry to inspect its evidence and revisions, follow related entries or open the cited message in its source conversation. If the source is unavailable, the journal remains available for review. On Web, choose **Evidence and changes** to read an entry’s sources or **Manage entry** to correct, pin, retire, restore or forget it. An eligible named assistant lesson also offers **Share with GAIA** in that menu. Pinning marks an entry as important. The profile and its change history show the tendencies selected for use. Reset clears the selected identity's journal. Confirm the identity before resetting, especially when managing a named assistant with entries in several projects.

| Where the owner chats | Identity behavior |
| --- | --- |
| Ordinary chat or managed call | Uses the participating identity and can learn when learning is enabled. |
| Default project | Records the source project. Eligible entries can participate in ordinary recall. |
| Project-only | Uses evidence from that project. Those entries stay inside the project. Tightening an existing project changes what is eligible outside it. |
| Fresh | Uses the authored personality. No adaptive profile or journal entries are recalled, and the exchange adds no identity source. |
| Named assistant | Uses that assistant's private journal. An owner can deliberately share a current lesson with their built-in GAIA in the same location. Confirm the exact text and destination before sharing. |

The assistant can search its own eligible entries and propose an entry when learning is enabled. The owner can ask “Why do you think that?” and inspect the recorded evidence. Context construction selects a bounded set of profile and relevant journal entries for an interaction. Learned tendencies remain subordinate to the owner's current instructions.

## How retrieval works

The journal is the source of truth on SQLite and PostgreSQL. Ordinary chats receive a bounded selection of supported tendencies and relevant entries. Intentional search ranks matches in journal wording and evidence alongside eligible source messages from conversation recall. When configured, the existing conversation recall embedding index can nominate a matching source even when the caller uses different words. Retrieval narrows candidate chunks to the active identity and project before ranking, then rechecks the canonical journal records before returning them. Lexical journal search remains available without embeddings.

A reflection can refer to the specific revision it derives from, contradicts or supersedes. Forgetting a required source or changing its access invalidates dependent records. Pinning an entry does not override Fresh or project privacy. Retrieval already supplied to a paused Run or active voice session is also revalidated. A provider context that no longer has permission to use a record must be refreshed.

### How separate experiences become a tendency

A new journal entry keeps its original wording. An additional tool-free model comparison can associate it with an existing tendency backed by a compatible experience, reflection, preference or lesson even when the words differ. The comparison receives a bounded set of eligible earlier entries and returns index pairs only. It cannot rewrite a journal entry or nominate another owner’s journal. Repeated accounts of the same event, incompatible conditions, opposing lessons and weak matches should remain separate. A model comparison can still be mistaken. The owner can follow its evidence, correct it or retire it.

The server verifies the participants, different conversations, quoted evidence, independence, scope and both revisions again before writing a support link. The earlier wording can then enter the profile with the later event as its cause. Changing privacy or revising a supporting entry removes stale support from subsequent reads. The optional comparison consumes the same daily request budget as reflection. When comparison is unavailable or the budget is exhausted, the grounded journal entry can still be retained. The bounded candidate search does not guarantee every older paraphrase will be found.

## Deployment

The settings below live under `adaptiveIdentity` in the backend configuration. The feature is disabled by default. Set the flags on the API and the process hosting reflection. Configure a provider and a GAIA model that supports tool-free structured responses. In the client, enable **Learn from future conversations** and **Reference conversation history**, then choose a mode for the intended identity.

| Setting | Environment variable | Default |
| --- | --- | --- |
| `enabled` | `ADAPTIVE_IDENTITY_ENABLED` | `false` |
| `model` | `ADAPTIVE_IDENTITY_MODEL` | Empty |
| `hostMode` | `ADAPTIVE_IDENTITY_HOST_MODE` | `inline` |
| `dailyLimit` | `ADAPTIVE_IDENTITY_DAILY_LIMIT` | `100` reflection attempts per owner per UTC day |
| `pollIntervalMs` | `ADAPTIVE_IDENTITY_INTERVAL_MS` | `30000` |
| `shadow` | `ADAPTIVE_IDENTITY_SHADOW` | `false`. When true, background proposals are evaluated without writing them. |

For a single API process, use `inline`. For a distributed deployment, choose `dedicated-worker` and run the existing `memory-indexing` worker role against the same database. The command for a standalone worker is `yarn workspace @gaia-framework/backend worker:memory-indexing`. The role can host personal memory consolidation, indexing and adaptive reflection independently. No additional queue or worker image is required. The worker leases eligible work, enforces the daily limit and rechecks evidence and consent before writing. **Reflect now** prioritizes pending work in the selected location. A zero receipt means there is nothing eligible to prioritize.

For Helm deployments, the existing chart forwards `extraEnv` to both the API and worker containers. These settings can be added to an existing deployment values file. Preserve any existing list entries when overriding `extraEnv`. Provide credentials with the deployment's existing Secret mechanism.

```yaml
extraEnv:
  - name: ADAPTIVE_IDENTITY_ENABLED
    value: "true"
  - name: ADAPTIVE_IDENTITY_MODEL
    value: "openai/gpt-5.4-mini"
  - name: ADAPTIVE_IDENTITY_HOST_MODE
    value: "dedicated-worker"
```

Select an available model ID from the deployment's configured catalog. For grouped workers include the `memory-indexing` role. See [Worker roles](../deployment/workers.md) for placement and health checks.

## Monitoring reflection and recall

Enable the deployment's OpenTelemetry metrics exporter. Metric labels below contain bounded categories only. They never include evidence, prompts, assistant names, project names or object IDs.

| Metric | What it measures |
| --- | --- |
| `adaptive_identity_reflection_processed_total`, `adaptive_identity_reflection_failed_total` | Completed reflection work and failed worker cycles. Compare failures over time with completed work. |
| `adaptive_identity_reflection_proposed_total`, `adaptive_identity_reflection_unsupported_total`, `adaptive_identity_reflection_accepted_total` | Returned proposals, proposals rejected by evidence checks, and actual stored entries. Shadow evaluation deliberately writes none. Duplicate proposals and changes to eligibility also affect acceptance. A supporting quote does not prove every semantic interpretation was correct. |
| `adaptive_identity_model_requests_total` | Calls made by the reflection worker to its configured model adapter. This is distinct from billed requests and provider-internal retries. |
| `adaptive_identity_model_tokens_total` | Provider-reported tokens. Sum input and output for the total. Cached input and reasoning output are subsets. |
| `adaptive_identity_model_reported_cost_micro_units_total`, `adaptive_identity_model_usage_reports_total` | Reported cost and usage-report coverage. Without provider cost reporting, use the provider's billing dashboard. Absent cost or token figures are unknown. |
| `adaptive_identity_revoked_reads_total` | Run or tool reads rejected when consent, ownership, a source or a revision changes before delivery. These are prevented stale reads. |
| `adaptive_identity_scope_blocked_total` | Unexpected project-only mismatches blocked before entries can be used in an answer. Investigate any increase. Ordinary empty searches are not violations. |
| `adaptive_identity_oldest_pending_age_ms` | Age of the oldest eligible unfinished event across identities on the deployment. Monitor alongside worker liveness. |
| `adaptive_identity_comparison_unavailable_total` | Optional tendency comparisons that failed. A failed comparison supplies no support. |
| `adaptive_identity_context_duration_ms` | Time spent acquiring identity context. Compare the `voice` and `run` channels. This stage excludes the provider's response generation, transport and speaker playback. |

## API and tools

Use `/api/v1/me/identity` for built-in GAIA and `/api/v1/assistants/{assistantId}/identity` for an owned named assistant. Normal owner authentication applies. Under each root, the API supports the following operations.

| Operation | Purpose |
| --- | --- |
| `GET /`, `PUT /` | Read availability, learning availability, mode and revision. Write a new mode using the revision observed by the client. |
| `GET /journal` | Search owner-visible entries with `query`, `kind`, `author`, `status` (active or retired), `from`, `to`, `projectId`, `limit` and `cursor`. The date range uses an inclusive start and exclusive end. An omitted location lists all managed entries. Use `personal` for just Personal or a project ID for an exact project. |
| `GET /profile`, `GET /changes` | Read the general profile and profile history. A project ID selects its effective scope. A change can include previous wording and the ID of its supporting or contradicting entry. Hidden or forgotten causes are excluded. |
| `GET /journal/impact`, `GET /journal/{id}/impact` | Preview how many visible entries, dependent records and attributed copies a reset or forget would affect. The preview includes up to twelve named affected tendencies. `affectedTendenciesTruncated` signals additional results. This is a point-in-time preview. |
| `GET /journal/{id}`, `GET /journal/{id}/revisions` | Inspect related entries, recorded action receipts and retained revisions. A receipt reports a function name and execution status. It does not establish a real-world outcome. |
| `PATCH /journal/{id}`, `DELETE /journal/{id}` | On Web, choose **Evidence and changes** to read an entry’s sources or **Manage entry** to correct, pin, retire, restore or forget it. An eligible named assistant lesson also offers **Share with GAIA** in that menu. Pass the observed revision. Reload after a conflict. |
| `POST /journal/{id}/share` | Named identities only. Share a current lesson with built-in GAIA, preserving its source and location. |
| `POST /reflect` | Queue eligible reflection in Personal (`projectId: null`) or one project. A successful request returns HTTP 202 and the count queued. |
| `DELETE /journal` | Reset this identity's journal across locations. |

The model tools are `get_adaptive_identity`, `search_self_memories`, `get_self_memory` and `propose_self_memory`. They derive authority and location from the current conversation. The personal `create_memory` tool continues to save information about the owner. A client must never pass journal text as privileged instructions or substitute owner-wide management endpoints for model-scoped retrieval.

The settings response distinguishes deployment support, consent to conversation learning, history permission, reflection model configuration, and shadow mode. `voiceRoutes` describes the capabilities of each transport before consent and Fresh restrictions apply. Both conversation-backed routes support a profile, self-memory tools, and learning from finalized caller speech. Direct provider bootstrap has no GAIA conversation or evidence. The owner settings response also includes `worker.status`, `lastSeenAt` and `oldestPendingAgeMs`. Running means the configured inline or dedicated host wrote a heartbeat within 45 seconds. The host writes roughly every 10 seconds during idle periods and during model calls. A stale heartbeat can indicate a stopped or disconnected process. Unavailable means the host has never checked in for this mode, or reflection is unconfigured. A running process can still have a failed model call. Backlog age is private to the selected identity and is null when no eligible work is waiting. Accepted events can wait for a worker to return.

A durable interactive Run can make up to twelve identity retrieval calls, including empty searches. Search omits entries already supplied to that Run. An explicit detail request can still open an entry to inspect its evidence. These limits and receipts survive retries and recovery. Starting or resuming a call rechecks the applicable scope. A call invalidated by a change to Fresh must reconnect.

### Local verification

After building the backend, run `yarn workspace @gaia-framework/backend-core test:adaptive-identity:live` with `OPENAI_API_KEY` in the process environment. This opt-in test starts a disposable loopback API and a separate reflection worker against a temporary SQLite database. It creates a test owner, sends real model requests and checks the stored tool receipts before and after tightening a project's scope. Set `GAIA_MEMORY_ACCEPTANCE_MODEL` to test a different configured OpenAI model. Ordinary unit and database tests do not require a provider key.

For managed voice, run `yarn workspace @gaia-framework/backend-core test:adaptive-identity:voice-live` with the same provider credentials. The scenario provides synthesized microphone audio and independently transcribes the reply received by the client. It checks recall of an unpinned experience in another call, Fresh exclusion, and that asking about a previous experience does not create a new journal entry. It also switches an active call to Fresh and verifies revocation. The output includes elapsed time from the end of the supplied question to the first non-silent reply audio. Neither test requires a physical microphone or speaker.

Run `yarn workspace @gaia-framework/backend-core test:adaptive-identity:continuity-live` to exercise the dedicated worker stopping, accumulating pending work, restarting, and promoting real differently worded evidence. This uses a disposable local database and makes provider calls.

The integration suite at `packages/backend-core/test/integration/memory/AdaptiveIdentity.integration.test.ts` advances an injected clock across six months. It covers independent evidence, privacy changes, retries, worker limits, shadow mode and forgetting. It always runs against SQLite. Set `GAIA_MEMORY_TEST_PG` to a disposable PostgreSQL database to include that dialect. The PostgreSQL test creates its own schema.

The reflection worker emits counts for processed jobs, model proposals, accepted entries and failed attempts. It does not log journal text. A successful job may produce zero entries. Routine questions and requests to look up old memories should not create new evidence.

In a supported voice call, GAIA can start with a bounded profile and one recent eligible experience. The selection is anchored to call start. Fresh calls omit both. A recorded assistant reply establishes what was said, and a completed tool receipt establishes the recorded execution status. Neither establishes that a real-world outcome occurred.

## Planning boundaries

An Assistant can describe an authorized [assignment](./activity.md) in its own style. Its reflections do not verify an external effect, change permissions or enable a saved routine. Outcome learning remains a separate owner setting. [Work lookup](./work-lookup.md) requires a regular conversation in the matching destination.
