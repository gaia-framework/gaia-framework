---
sidebar_position: 12
---

# Memory

GAIA separates the following forms of context.

- **Conversation history** is the working context for the current thread. A request such as "again" is understood from recent messages, not from durable memory search.
- **Durable memory** stores user-owned facts, preferences, projects, relationships, and decisions that should survive conversations.
- **Conversation recall** retrieves source-grounded evidence from older conversations or older, non-represented spans of a permanent active conversation. It is read-only and tool-directed.
- **[Adaptive Identity](./adaptive-identity.md)** is the optional journal of the participating assistant. An assistant can remember what happened and its interpretation of the experience. The owner's durable memory remains separate.
- **[Proactive Intelligence](./proactive-intelligence.md)** can surface eligible commitments and other evidence in your private Insights inbox after you grant access to each source.
- **Knowledge bases** retrieve managed documents and reference material.
- **Knowledge graphs** model structured entities and relationships. They are not a substitute for personal memory ownership.

Working context is bounded and immediate. Durable memory is intentionally curated user state. Conversation recall is derived search over canonical conversation history and does not create or modify memories. See [Conversation Recall](../using-gaia/conversation-recall.mdx) for indexing, trusted active-context coverage, authorization, ranking, and channel behavior.

## Fresh chats

Choose **Fresh chat** when creating a chat or turn it on in an existing chat’s settings. In account memory settings, **Start new chats Fresh by default** applies to future chats across clients. Each chat stores its choice. An explicit **Use memory** overrides the default. Existing chats retain their setting when the default changes.

Fresh keeps the transcript, normal same-chat history, and explicit instructions. GAIA skips saved and learned memories, including project memories. Memory and cross-chat recall tools are unavailable. The recall indexer and background consolidation worker exclude this chat. Switching an existing chat to Fresh removes its recall projections and the evidence supporting observations learned from it. A previously saved independent fact stays in memory management where you can delete it separately. Prior messages can still contain information that GAIA or the user already included. Fresh does not delete recordings, erase conversations, or replace access controls on external tools.

Turning Fresh off allows recall to index the existing transcript again, subject to your recall settings. Background learning resumes for eligible future turns if enabled. A queued Run rechecks its captured scope before dispatch. A live voice or native realtime connection periodically rechecks its memory policy and closes on a change. Reconnect to use the new policy. This cannot retract input an external provider has already received.

In a regular managed voice call GAIA can use saved memory when answering a spoken question or a message typed during the call. A Fresh call uses neither saved facts nor cross-chat recall. With **Learn from future conversations** enabled, GAIA can also learn from what you say through the microphone in a regular, single-owner managed call. GPT-Live submits eligible caller entries after the call ends. GAIA’s realtime gateway submits each finalized caller transcript. An interrupted hypothesis is skipped. A direct provider connection that never sends GAIA a transcript cannot contribute evidence. The memory extractor receives text only. Assistant speech and shared chats are excluded. A learned item links to the original message so you can inspect or correct a transcription mistake.

Turning learning off or switching to Fresh discards pending speech. If you enable learning during a call, reconnect to start an eligible connection. GAIA does not import earlier calls. The caller microphone is the source of attribution. It cannot distinguish the account holder from someone else speaking into the same microphone.

You can explicitly ask GAIA to save a fact even when background learning is off. After the database confirms the save, GAIA can speak a confirmation naming the destination. A Fresh call cannot save or issue a success receipt.

For ordinary typed questions during a call, a separate answer step can use eligible memory after GAIA classifies the request. This step cannot run tools or grant approval. The same-chat transcript remains available when background learning is off.

## Request Flow

For interactive Runs and realtime session initialization in a regular chat, GAIA resolves memory as follows. Scheduled Runs retain their separate instruction and tool policy.

```text
authenticated user
  -> deterministic baseline selection
  -> trusted memory policy + escaped memory records
  -> final provider-neutral instructions
  -> normal conversation history and LLM execution
```

No memories leaves the instructions unchanged. A collection that fits within 20 records and 8,192 content characters is included in full. A larger collection receives a newest-first baseline of at most 8 records and 4,096 content characters. New native Runs store base instructions and fingerprints for the injected claims. Dispatch checks current memory. A continuation with removed claims requires a fresh Run. Live voice and realtime sessions with supplied memory periodically check those claims and disconnect on invalidation. Reconnecting builds fresh context.

The model can invoke `search_memories` when it needs durable information beyond that baseline. GAIA always performs lexical search. Semantic search joins when configured and available, and reciprocal-rank fusion merges the two rankings. Query embeddings are created only for `search_memories`; ordinary user turns are not embedded automatically.

## Durable Creation

`create_memory` and the REST memory endpoint use the same validation and application service. Content is normalized with Unicode NFC, normalized line endings, and trimmed outer whitespace. Case and meaningful internal formatting are preserved. A SHA-256 hash of the normalized content prevents exact duplicates per user, including concurrent duplicate writes.

The shipped default instructions allow autonomous storage for explicit "remember this" requests and durable information directly stated or confirmed by the user. This includes stable profile details, communication and accessibility preferences, recurring relationships, long-running projects and goals, persistent workflows, and durable decisions or constraints. Memories are stored as concise, self-contained facts rather than conversation summaries.

The policy rejects temporary requests, one-time plans, fleeting states, speculation, unsupported inference, assistant-authored claims, credentials, and secrets. Potentially overlapping facts are searched before creation; explicit corrections update the exact existing record; explicit forget requests delete the exact record. GAIA must not claim that a mutation succeeded until its tool call succeeds. Applications can disable the tool or override the framework prompt policy.

## User Management

Memory is transparent and user-controlled. React and WinUI keep their main Settings surfaces compact and open bounded `Manage memories` dialogs from summary cards. Both managers provide deterministic text search, cursor pagination, editing, individual deletion, and confirmed bulk clearing. These operations use the authenticated user as the ownership boundary.

```text
GET    /api/v1/memories?query=&limit=&cursor=
PATCH  /api/v1/memories/:memoryId
DELETE /api/v1/memories/:memoryId
DELETE /api/v1/memories
```

Edits use the same normalization and hashing policy as creation. An unchanged normalized edit succeeds without rewriting the row. An edit that duplicates another owned memory returns `409 Conflict`. Updating content invalidates the old semantic projection immediately; asynchronous reconciliation repairs a projection if scheduling is temporarily unavailable.

`search_memories` returns opaque IDs so the model can perform exact `update_memory` and `delete_memory` operations after an explicit correction or forget request. Bulk clearing is intentionally limited to REST and user interfaces.

## Search Configuration

```yaml
memory:
  context:
    enabled: true
    fullSetMaxRecords: 20
    fullSetMaxCharacters: 8192
    baselineMaxRecords: 8
    baselineMaxCharacters: 4096
  search:
    defaultResults: 8
    maxResults: 20
    maxQueryCharacters: 512
    lexicalCandidates: 24
    semanticCandidates: 24
    minSemanticSimilarity: 0.35
    semantic:
      mode: auto
  indexing:
    enabled: true
    hostMode: inline
    pollIntervalMs: 5000
    batchSize: 50
    leaseDurationMs: 60000
    maxAttempts: 8
```

### Configuration reference

| Setting | Environment variable | Default | Bounds and purpose |
|:--|:--|:--|:--|
| `memory.context.enabled` | `MEMORY_CONTEXT_ENABLED` | `true` | Enables deterministic baseline injection for interactive/scheduled Runs and realtime initialization. |
| `memory.context.fullSetMaxRecords` | `MEMORY_CONTEXT_FULL_SET_MAX_RECORDS` | `20` | Positive integer, max 100. Complete-set record limit. |
| `memory.context.fullSetMaxCharacters` | `MEMORY_CONTEXT_FULL_SET_MAX_CHARACTERS` | `8192` | Positive integer, max 32768. Complete-set character limit. |
| `memory.context.baselineMaxRecords` | `MEMORY_CONTEXT_BASELINE_MAX_RECORDS` | `8` | Positive integer, max 100. Newest-first record budget for large collections. |
| `memory.context.baselineMaxCharacters` | `MEMORY_CONTEXT_BASELINE_MAX_CHARACTERS` | `4096` | Positive integer, max 32768. Newest-first character budget. |
| `memory.search.defaultResults` | `MEMORY_SEARCH_DEFAULT_RESULTS` | `8` | Default explicit-search result count, from 1 through 20. |
| `memory.search.maxResults` | `MEMORY_SEARCH_MAX_RESULTS` | `20` | Maximum explicit-search result count, from 1 through 20. |
| `memory.search.maxQueryCharacters` | `MEMORY_SEARCH_MAX_QUERY_CHARACTERS` | `512` | Maximum normalized search-query length. |
| `memory.search.lexicalCandidates` | `MEMORY_SEARCH_LEXICAL_CANDIDATES` | `24` | Lexical candidates before fusion, positive and at most 1000. |
| `memory.search.semanticCandidates` | `MEMORY_SEARCH_SEMANTIC_CANDIDATES` | `24` | Semantic candidates before fusion, positive and at most 1000. |
| `memory.search.minSemanticSimilarity` | `MEMORY_SEARCH_MIN_SEMANTIC_SIMILARITY` | `0.35` | Inclusive cosine threshold from -1 through 1. |
| `memory.search.semantic.mode` | `MEMORY_SEARCH_SEMANTIC_MODE` | `auto` | `auto`, `required`, or `disabled`. |
| `ai.embeddings.features.memory` | `MEMORY_EMBEDDING_PROFILE` | `defaultTextRetrieval` | Named immutable embedding profile used for memory projections and queries. |
| `memory.search.semantic.model` | `MEMORY_SEARCH_EMBEDDING_MODEL` | unset | Deprecated one-release model selector used only when explicitly configured. |
| `memory.indexing.enabled` | `MEMORY_INDEXING_ENABLED` | `true` | Schedules and processes new projections. It does not hide existing ready projections. |
| `memory.indexing.hostMode` | `MEMORY_INDEXING_HOST_MODE` | `inline` | `inline` or `dedicated-worker`. |
| `memory.indexing.pollIntervalMs` | `MEMORY_INDEXING_POLL_INTERVAL_MS` | `5000` | Positive polling interval. |
| `memory.indexing.batchSize` | `MEMORY_INDEXING_BATCH_SIZE` | `50` | Positive leased batch size. |
| `memory.indexing.leaseDurationMs` | `MEMORY_INDEXING_LEASE_DURATION_MS` | `60000` | Positive lease duration; expired work is recoverable. |
| `memory.indexing.maxAttempts` | `MEMORY_INDEXING_MAX_ATTEMPTS` | `8` | Positive retry ceiling before delayed reconciliation. |

Disabling `memory.indexing.enabled` stops new projection scheduling and worker processing. Existing ready projections can still participate in semantic search. Set `memory.search.semantic.mode: disabled` as well when semantic query embeddings and ready projections must not be used.

Tool availability is configured separately under `tools.capabilities.memory.enabled`. Disabling the tool removes model access to create/search/update/delete functions; authenticated REST and Settings management remain available.

Semantic modes:

| Mode | Behavior |
|:--|:--|
| `auto` | Lexical search always works. Missing models, provider outages, or vector-query failures degrade to lexical results. |
| `required` | Semantic configuration and query failures are surfaced instead of silently degrading. |
| `disabled` | No memory query embeddings, semantic search, or indexing host are used. |

The default profile uses `openai/text-embedding-3-small` at 1,536 dimensions. Durable memories are
embedded asynchronously once per content hash and generation. A replacement generation is built
beside the active one and becomes searchable only after complete coverage and validation. If a
provider returns multiple chunks, GAIA stores one normalized centroid after validating finite,
equal dimensions. See [Embeddings](./embeddings.md) for profile changes, rollback, and indexing.

## Worker Deployment

`memory.indexing.hostMode: inline` runs the leased indexing loop inside the API process and is suitable for starter and single-process deployments. Distributed deployments can use `dedicated-worker` and run:

```powershell
yarn workspace @gaia-framework/backend worker:memory-indexing
```

The combined worker host also starts the memory indexer when that host mode is selected. The generic
`worker:embedding-indexing` host separately drains knowledge-generation rebuilds. Embedding network
calls occur outside database transactions. Lease tokens, generation IDs, space keys, and content
hashes prevent late workers from completing stale projections. Failed work uses bounded
exponential retry; embedding failures never block canonical memory creation, REST listing/deletion,
baseline context, or lexical search.

## PostgreSQL And SQLite

PostgreSQL uses a `simple` full-text GIN index and exact generation/space-filtered pgvector search.
The default 1,536-dimensional space receives a partial HNSW index; other compatible spaces can be
reconciled offline and otherwise retain exact filtered search.

SQLite uses an FTS5 virtual table synchronized by insert, update, and delete triggers. If FTS5 is unavailable, GAIA uses a bounded escaped `LIKE` search. It uses `sqlite-vec` cosine distance when available and a bounded application cosine fallback otherwise. The canonical `memories` table remains the source of truth in every mode.

## Safety And Observability

Every memory requires a valid `userId`, and management, lexical, and semantic queries are user-scoped. Deleting a user or memory cascades to its projections. AI search exposes only an opaque memory ID and content; scores, vectors, hashes, ownership, provider errors, and indexing state remain internal.

Logs and metrics contain counts, modes, latency, queue depth, indexing lag, and bounded error classifications. They never contain memory text, search queries, vectors, or raw provider payloads. Embedding usage has provider cost and latency, but only durable memory indexing and explicit searches incur it.

Because this subsystem is pre-release, installations that applied the earlier memory migration must
reset the selected pre-release database or replay the complete affected migration graph only in a
disposable environment. Production reset is deferred until immutable-image rollout confirmation.
Migrations never call an embedding provider.


## Project scope

[Projects](../guides/projects.md) optionally associate saved memories and Knowledge with a project.
Ordinary chats and Default projects exclude Project-only data from retrieval. In a Project-only
chat, retrieval stays within the project across tool calls, child agents and Run recovery.

By default, `create_memory` saves in the current project, or in Personal for an ordinary chat.
If the owner explicitly asks to save a fact to Personal from a Project-only chat, GAIA shows
the exact fact and its destination in the approval card. Approval saves that fact to Personal.
Rejection leaves it unsaved. The project still reads only its own memories after either decision.

Owners can view all their saved memories in the memory manager. Clearing a project's memories
affects only that project. Existing Personal records and memory preferences keep their behavior.

## Background learning

Explicit saves still work while background learning is off. An assistant with the memory tool can call `create_memory` during a conversation. The backend chooses the owner and destination and returns the saved identifier and status. Independent assertions can reactivate a superseded fact. Replaying an earlier tool operation cannot.

| Type | Example | Where it lives |
| --- | --- | --- |
| Working | The file being discussed in the current turn | Existing conversation and Run context |
| Episodic | Yesterday staging failed its health check | A dated observation linked to the owner's turn |
| Semantic | Production uses Azure | Explicit saved facts and sourced observations |
| Procedural | Renew the staging certificate, then verify HTTPS | A sourced step and an owner-reported success check |
| Prospective | Check backups tomorrow | An open, completed or cancelled commitment |
| User model | I prefer to verify staging first | A stated preference or separately corroborated behavior |

### Enable learning in a deployment

Set the following backend environment variables. The example uses an OpenAI model. Configure its provider credentials before starting the host. Other configured models must support structured output without tools.

```dotenv
MEMORY_CONSOLIDATION_ENABLED=true
MEMORY_CONSOLIDATION_MODEL=openai/gpt-5.4-mini
CONVERSATION_RECALL_ENABLED=true
```

Restart the backend and any dedicated memory worker with the updated configuration. Each owner must also turn on **Learn from future conversations** and **Reference conversation history** in Memory settings. The worker processes new eligible text and attributable caller speech. Existing chat history stays available through conversation recall. Fresh chats, synthetic Runs, assistant output, and shared turns with ambiguous attribution are excluded from learning.

| Environment variable | Default | Behavior |
| --- | --- | --- |
| `MEMORY_CONSOLIDATION_ENABLED` | `false` | Enables consolidation at the deployment level. |
| `MEMORY_CONSOLIDATION_MODEL` | Empty | Selects the configured extraction model. A model is required to start the worker. |
| `MEMORY_CONSOLIDATION_HOST_MODE` | `inline` | Runs the worker in the backend. For `dedicated-worker`, start `yarn workspace @gaia-framework/backend worker:memory-indexing` against the same database. |
| `MEMORY_CONSOLIDATION_INTERVAL_MS` | `30000` | Controls the fallback polling interval. Eligible commits can wake the inline worker sooner. |
| `MEMORY_CONSOLIDATION_DAILY_LIMIT` | `100` | Limits extraction requests per owner per UTC day. |
| `MEMORY_CONSOLIDATION_SHADOW` | `false` | Records decision metadata for new proposals without publishing learned records. |

Disable consolidation to stop new background inference while retaining the schema and learned history. If you must downgrade to an older binary, stop all readers first and run the down migration. It removes superseded saved rows that older releases would otherwise serve. A schema downgrade discards learned history.

### Verify a local deployment

1. Sign in as a test owner and enable the two Memory preferences above. Check that `GET /api/v1/memories/learning` returns both `available: true` and `enabled: true`.
2. Start a regular test chat and state a concrete fact, such as “The test observatory uses Quartz hosting.” Optionally use **Organize now** for the chat's destination. Look for the observation in **Learned memories** and inspect its source. Ask about the fact from a second eligible chat.
3. Repeat with a distinct fact in a **Fresh** chat. The first fact should be eligible for recall in ordinary chats. The Fresh fact should be absent from learned results. To verify a private project, check that its learned fact is accessible inside that Project-only project and excluded from queries outside it.
4. If eligible test turns remain pending, check which host is running, the selected model, owner preferences, and shadow mode. Watch `memory_consolidation_queue_lag_ms`, `memory_consolidation_requests_total`, `memory_consolidation_processed_total`, and `memory_consolidation_failed_total`. **Organize now** reports the number of queued turns it prioritized. A receipt of zero can mean the worker has already processed the eligible turns.

### Read and manage learned memory

`GET /api/v1/memories/learning` reports availability and owner preference. Update the preference with `PUT` and `{"enabled":true}`. To prioritize eligible work, send `POST /api/v1/memories/organize` with `{"projectId":null}` for Personal or the exact owned project ID. Its 202 receipt reports the number of pending turns prioritized for the next poll. It preserves retry delays, budgets, and opt-in boundaries.

Interactive context includes a bounded selection of current facts, preferences, episodes, verified procedures and open commitments. An unfiltered current-memory query also returns a separate list of open commitments so a multi-part status question can include unfinished work. Use `query_memory` to recall past events, outstanding commitments, procedures, facts or preferences. It can use authorized conversation search to locate original turns. A match can return co-reported records as related evidence. Sharing a source does not establish causation. The extractor selects from numbered spans of eligible source messages. The backend supplies the actual text, checks that the evidence is still available, and rejects unsupported references. A learned record carries the source message and conversation, exact excerpts, applicable destination and any supporting steps or checks. Source time and recording time are distinct. Relative wording such as “tomorrow” stays anchored to the original message and does not become a scheduled deadline. Corrections retain earlier versions for historical queries. For a compound saved note, an exactly identified obsolete sentence can be retracted while unrelated sentences remain current. GAIA does not rewrite ambiguous passages. Delivery of a reminder does not complete a commitment. Linked watcher and workflow records can show the latest check or execution receipt. A completed workflow alone does not establish that the underlying repair succeeded. Creating a linked reminder or watcher requires the corresponding tool to be enabled and an owner approval. For reminders, set `tools.capabilities.scheduledTasks.enabled` in the deployment configuration. Enabling memory alone does not enable scheduling. Exporting a procedure creates a workflow draft.

In **Manage memories**, review learned records, inspect sources, correct or pin a current item, mark a commitment completed, or forget it. Pausing learning discards pending work. Forgetting removes the derived data from eligible reads. An original transcript remains accessible through conversation recall until separately excluded or deleted. Conversely, an independently saved fact survives deletion of the conversation that prompted the save.

For local acceptance, run the backend memory integration suite on SQLite and set `GAIA_MEMORY_TEST_PG` to an isolated PostgreSQL test database for the second dialect. From `packages/backend-core`, run `node --import tsx test/acceptance/memory/MemoryConsolidation.acceptance.ts` after building the backend. The acceptance test needs an enabled OpenAI key. It creates a disposable loopback server and database, restarts it, and checks tool invocations and assistant answers across chats, project isolation and an owner correction. Optionally set `GAIA_MEMORY_WINDOWS_WORKTREE` and `GAIA_MEMORY_ANDROID_WORKTREE` to run the native SDKs against that same server.


### Evidence and uncertainty

A later chat can supply the success check for an earlier procedure. GAIA keeps the original step, failed attempts and verification as individually sourced excerpts. Source times are observation times. A later statement can refer to an earlier event without supplying an exact event date. A completed Run proves only that GAIA finished that execution. A delivery receipt proves only the delivery status recorded by the task subsystem.

When two independent messages repeat the same fact or stated preference verbatim in the same destination, the second message can corroborate the first. A tentative contradiction can be stored as an unresolved question without replacing a fact. A current typed query returns relevant unresolved questions separately. Pins and owner corrections take precedence over automatic supersession. Removing an older version from the owner history forgets the whole revision chain.

The inline worker wakes after a source transaction commits. All hosts poll for overdue work. Consolidation ranks eligible earlier text within the exact destination and can reuse compatible active conversation-recall vectors when available. Two semantic nominations can augment the bounded evidence set. No embedding provider call is necessary for this step. Superseding a saved fact also invalidates pending and completed vectors. If a compound fact still has an eligible portion, the indexing worker can embed that portion on its next pass.

Owner management pages learned records in recording order. Use the returned `nextCursor` with `GET /api/v1/memories/learned` to retrieve older records. The default page size is 50 and the maximum is 100.

A direct completion such as “I completed the backup log check” can close the matching open commitment even when the model overlooks that sentence in a longer message. This narrow English-language rule compares the action and subject within the exact destination. Ambiguous matches, pins and owner edits keep their existing state. Inferred preferences need evidence of separate occasions. Repeating the same anecdote does not establish a pattern.

### History on a particular date

For a question such as “Which provider did Zephyr use on March 1, 2026?”, the assistant can call `query_memory` with `{"query":"Zephyr","asOf":"2026-03-01"}`. A statement reported in December can supply evidence for March. GAIA returns the source wording, supported dates and record times. The separate `onRecord` list shows assertions in GAIA's records at the close of the requested UTC day. Recording a statement in December alone does not establish when it became true.

Supported evidence includes a full ISO or English calendar date with a year, a dated event, and explicitly dated ranges. “Through” includes the named final day. “Until” excludes it. GAIA conservatively omits the ambiguous final day of “to” and stops ongoing statements at their observation date. Unresolved relative dates, scheduled intentions and undated claims do not establish a calendar answer. A date query with no evidence returns `unknown`. It does not substitute recent memories. Large result sets carry a truncation flag. If the search reaches its limit without finding dated evidence, the result is `incomplete`.

In Web, Windows, Android and iOS memory settings, choose **Personal** or a named project and select **Organize now**. Background learning must be enabled and available. The receipt counts eligible pending turns prioritized in that scope. The existing worker processes them. A zero count is normal when it has already caught up. Organize does not import old chats, include Fresh chats, reset retry delays or turn learning on.

## Work continuity

To [continue an earlier chat](../using-gaia/conversation-recall.mdx#continuing-an-earlier-chat), GAIA can look up earlier messages and show the sources it consulted. This lookup creates no saved memory. [Pinning a chat](./conversation-state.md#pins-and-long-chats) changes its place in your list and has no effect on recall ranking or the Fresh setting.

Use [work lookup](./work-lookup.md) for current work and [Activity](./activity.md) for assignment outcomes. A retained preference can help interpret a request, but completion and permission come from the assignment and its current evidence. Forgetting an outcome lesson affects the Activity learning window. Manage saved memories and routines separately. Fresh chats cannot use retained work lookup.

## Contextual planning

See [Contextual planning and conversation controls](./contextual-planning.md) for Fresh and on-request chats, working-time estimates, read-only comparisons, outcome evidence and voice interruption handling.
