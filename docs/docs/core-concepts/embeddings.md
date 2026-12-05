---
sidebar_position: 7
---

# Embeddings

GAIA treats text and vectors as different kinds of data:

```text
canonical text
  -> immutable embedding space
  -> rebuildable projection generation
  -> validated atomic activation
```

Canonical knowledge, memories, and Conversation messages remain authoritative. Vectors are
disposable projections and can be rebuilt without rewriting their source records.

## Embedding spaces

An embedding space is identified by a deterministic hash of its complete definition:

- provider and exact provider model;
- dimension and modality;
- distance metric and normalization policy;
- document and query transformations;
- profile version.

Equal dimensions do not make two models compatible. GAIA never compares or merges vectors or raw
similarity scores from different spaces. Cross-source retrieval continues to combine ranked lists
through reciprocal-rank fusion.

The current provider catalog is:

| Provider | Models | Dimensions |
| --- | --- | --- |
| OpenAI | `text-embedding-3-small`, `text-embedding-3-large` | Curated dimensions supported by the model |
| Google | `gemini-embedding-001`, `gemini-embedding-2` | 768, 1536, 3072 |
| Vertex AI | `gemini-embedding-001`, `gemini-embedding-2` (availability varies by location) | 768, 1536, 3072 |
| Cohere | `embed-v4.0` through Embed v2 | 256, 512, 1024, 1536 |

Select `google/` for the Gemini Developer API or `vertex/` for your Google Cloud project. Changing the provider creates a different embedding space even when the model name and dimensions match. Build and activate the new index before retiring the old one. [Vertex configuration](../using-gaia/google-vertex-ai.md#enable-individual-capabilities)

Provider capabilities describe text, image, or multimodal support internally. The public ingestion
API remains text-only. Private Media is not accepted until a separate Media ownership and lifecycle
contract is introduced.

## Knowledge uploads

React exposes a dedicated **Knowledge** page at `/knowledge` in the main navigation, with a
shortcut from Settings → Personalization. Users can import PDF, Markdown or text
files up to 20 MiB and 1,000,000 extracted characters. Original files are sent to the backend,
stored privately and processed durably. The configured local PDF.js or Azure Document Intelligence
adapter extracts text; Markdown/plain text always use local decoding. See
[Document processing](document-processing.md) for configuration, recovery, downloads and limits.

The Knowledge page uses `POST /api/v1/embeddings/documents`. The configured embedding provider
receives extracted text. Existing text-only clients can still submit text and an optional
`sourceName` to `POST /api/v1/embeddings`; this older flow does not retain an original file.
Existing text-only references and embedding response shapes remain supported.

The page lists **Your references**, including original downloads for new document uploads and
explicitly identified older text-only references.

`GET /api/v1/embeddings/imports?offset=0&limit=20` returns `{ items, hasMore }`. Each item contains
`id` (the chunk group), `sourceName`, `chunkCount` and an ISO `createdAt` timestamp. It does not
return document text or vectors. The maximum page size is 100; older imports have a null source
name and appear as “Earlier text import”. Results are scoped to the authenticated owner.

`DELETE /api/v1/embeddings/imports/{id}` removes that owner's canonical chunks and all associated
vector projections, including pending indexing work. It returns 204 with no body. An absent import
and another user's import both return 404. Deleting knowledge does not erase material already
included in saved chat messages. Browser-session writes retain the existing CSRF requirements.

The SDK exposes `client.embeddings.listImports(offset, limit, options)` and
`client.embeddings.deleteImport(id, options)`, including abort signals. React guards double clicks,
shows extraction/import progress and refreshes the list after saving or deletion. Cancellation
can race a completed save; refresh the list before retrying an uncertain request.

Assistants retrieve relevant text through the `search_kb` tool when it is available and invoked.
Importing knowledge does not train a model or inject the whole document into every chat.

## Profiles

Named profiles remove model and dimension guesswork:

```yaml
ai:
  embeddings:
    defaultProfile: defaultTextRetrieval
    requestTimeoutMs: 30000
    generationRetentionDays: 7 # Set to 0 to disable retired-generation cleanup.
    activationSoakMs: 0
    profiles:
      defaultTextRetrieval:
        model: openai/text-embedding-3-small
        dimension: 1536
        modality: text
        metric: cosine
        normalization: provider
        documentProfile: retrieval_document
        queryProfile: retrieval_query
        profileVersion: 1
    features:
      knowledge: defaultTextRetrieval
      memory: defaultTextRetrieval
      conversationRecall: defaultTextRetrieval
```

`MEMORY_SEARCH_EMBEDDING_MODEL` and `CONVERSATION_RECALL_EMBEDDING_MODEL` remain temporary
compatibility selectors. New deployments should use named feature profiles.

Provider enablement is independent:

```yaml
ai:
  embeddings:
    providers:
      openai:
        enabled: true
        apiKey: ${OPENAI_API_KEY:-""}
      google:
        enabled: false
        apiKey: ${GOOGLE_AI_API_KEY:-""}
      cohere:
        enabled: false
        apiKey: ${COHERE_API_KEY:-""}
```

An enabled provider requires a nonblank key. Selectors and dimensions are validated before a
provider credential is loaded. Provider adapters cannot substitute a model or dimension.

## Projection generations

Each feature and scope has an active generation and may have a building and previous generation.
During replacement, canonical writes are scheduled into both active and building generations.
Search remains pinned to the active generation.

Activation requires:

1. every current eligible source has a ready projection with the current content hash;
2. no projection is invalid or failed;
3. stored vector dimensions and the space definition agree;
4. sampled self-retrieval succeeds under the declared metric;
5. the configured activation soak has elapsed.

The target row is locked and switched atomically. The former active generation is retained for
seven days by default so an operator can roll back. Provider outages do not cause generation
flapping; memory and Conversation recall retain lexical fallback in `auto` mode.

## API and SDK

Knowledge ingestion remains authenticated and text-only:

```http
POST /api/v1/embeddings
Content-Type: application/json

{
  "text": "A durable reference passage",
  "profile": "defaultTextRetrieval"
}
```

The optional selectors are `profile`, `model`, and `dimension`. Omission uses the configured
knowledge profile. `model` remains a compatibility selector; conflicting selectors return `400`.
The existing `embeddings[]` response retains raw vectors and adds `model`, `dimension`,
`embeddingSpaceKey`, and `projectionGenerationId`.

Search uses only one active space:

```http
POST /api/v1/embeddings/search
Content-Type: application/json

{
  "query": "reference passage",
  "k": 5,
  "profile": "defaultTextRetrieval"
}
```

The Core, browser, and Node SDKs expose both operations through `client.embeddings`. React's
Upload Knowledge flow continues to call the default profile. `search_kb` uses the knowledge
application service and returns bounded text only, never vectors, scores, generation IDs, or
provider metadata.

GAIA does not automatically copy every chat message into generic knowledge. Personal-memory query
vectors are created only for explicit semantic memory searches. Conversation recall owns its
separate canonical indexing pipeline.

## Workers

Generic knowledge replacement is drained by the leased embedding-indexing host:

```powershell
yarn workspace @gaia-framework/backend worker:embedding-indexing
```

Standalone deployments normally use `EMBEDDING_INDEXING_HOST_MODE=inline`. Distributed
deployments require `dedicated-worker` or explicitly `disabled`; the combined worker Deployment
includes the host. Provider calls occur outside database transactions. Content hashes, leases, and
compare-and-swap completion prevent stale workers from publishing outdated vectors.

## Offline operations

Build the backend, stop competing maintenance work when performing an operator-controlled change,
and use the exact candidate image with the production database configuration:

```powershell
yarn workspace @gaia-framework/backend embeddings:status

yarn workspace @gaia-framework/backend embeddings:reindex `
  --feature knowledge `
  --profile defaultTextRetrieval

yarn workspace @gaia-framework/backend embeddings:rollback `
  --feature knowledge

yarn workspace @gaia-framework/backend embeddings:indexes reconcile
```

Valid features are `knowledge`, `memory`, and `conversation-recall`. These commands require direct
database authority and current migrations. They do not accept provider secrets as arguments and do
not print vectors or canonical text. `reindex` creates or reuses a building generation; workers
must remain running until complete validation activates it. `rollback` swaps to the retained
previous generation. Index reconciliation creates deterministic PostgreSQL partial HNSW indexes
for eligible dimensions and spaces.

## PostgreSQL and SQLite

PostgreSQL stores unbounded `vector` values and always filters by exact generation and space before
distance evaluation. The default 1536-dimensional spaces receive partial HNSW indexes. Other
spaces use correct exact filtered search unless an operator reconciles a validated partial index.
ANN indexing is an optimization, not a correctness requirement.

SQLite stores JSON vectors and evaluates exact metric-aware similarity. Existing sqlite-vec cosine
acceleration is used only for compatible cosine queries; bounded application evaluation remains the
fallback.

## Troubleshooting

- `embedding_configuration_error`: verify the selected profile, provider enablement, key, model,
  dimension, and text modality.
- A building generation does not activate: inspect `embeddings:status`; failed or stale projections
  must be repaired until ready coverage equals required coverage.
- Semantic results remain on the old model: this is expected until the replacement reaches the
  atomic activation barrier.
- PostgreSQL uses exact search: run `embeddings:indexes reconcile`; dimensions above pgvector's
  HNSW `vector` limit intentionally remain exact.
- Provider outage: knowledge generation reports a sanitized failure; memory and recall continue
  lexical retrieval when configured in `auto` mode.

Metrics expose low-cardinality generation progress, queue depth, lag, provider outcomes, and
activation. Offline status and audit events expose rollback state. Logs and command output never
include source text, queries, vectors, credentials, or raw provider payloads.
