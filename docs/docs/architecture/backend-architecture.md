---
sidebar_position: 1
---

# Backend Architecture

The backend separates AI capabilities, application modules, infrastructure adapters and shared contracts. Dependencies point toward domain and application code; transport and persistence implementations remain at the edges.

The [GPT-Live implementation](../core-concepts/live.md) applies these boundaries to continuous voice:
application services own authorization, context, Runs and recovery; provider and media adapters live in
core infrastructure; root infrastructure owns authenticated sockets and process composition.

Private user resources encode ownership in their domain and repository contracts. Prompts require
`userId`; Assistants require `createdBy`; application services carry the authenticated owner through
every operation; and persistence performs owner-scoped queries. Transport adapters never infer
publication from omitted fields, and cross-user misses remain indistinguishable from absent rows.

At the highest level, the backend is divided into four main areas:
- **core/** — Fundamental AI capabilities (chat, embeddings, speech, etc.)
- **modules/** — Business-specific bounded contexts (auth, connected devices, user management, etc.)
- **infrastructure/** — Global system setup and cross-cutting infrastructure (servers, routers, DI, middleware)
- **shared/** — Dependency-light contracts, shared models, and reusable technical primitives that may be imported by `core/`, `modules/`, and root `infrastructure/`

![Main Areas](./images/mainAreas.png)

## Conversation continuity

The [conversation state contract](../core-concepts/conversation-state.md#pins-and-long-chats) separates browsing, model input and historical evidence. Each has its own read path.

- **Browsing.** `ConversationAppServiceImpl` coordinates pin changes through participant state and publishes the owner's summary. The Knex adapter checks ownership and the expected pin revision in one transaction. `MessageWindow` locates message IDs and sizes before fetching full rows. `MessageAppServiceImpl` applies the same delivery and media projection as the array reader to the selected rows.
- **Run input.** `RunAppServiceImpl` can ask `MessageContextService` to apply the model budget while reading plain text backwards. The Knex reader checks the `messages_history_exceptions` index and reads blocks of 128 messages in the same transaction. Missing or unsafe sequences, multi-item content and media require the full reader. Image editing tools also require full projection. Both readers budget the trigger, instructions and tools. Browsing an older page has no effect on the Run snapshot.
- **Historical evidence.** The [recall worker](../using-gaia/conversation-recall.mdx#indexing-path) builds search revisions independently. The tool adapter can record references to evidence observed by a Run. The source reader rechecks the answering chat, source chat, permissions and message text when projecting [conversation sources](../using-gaia/conversation-recall.mdx#continuing-an-earlier-chat). The assistant's canonical content remains separate from the source metadata.

## Durable task delegation

See [Subagent execution architecture](./subagent-execution.md) for the source map,
assignment flow, capacity semantics and recovery/authorization invariants.

[Subagents](../core-concepts/subagents.md) belong to the core execution context. Domain contracts model worker lifecycle, bounded authority, FIFO admissions and parent joins. Application services authorize resources, capture configuration, admit work and coordinate Run settlement. Repository ports keep transactions, leases, idempotency and outbox recovery independent of transport. API controllers only validate and translate requests; root infrastructure composes the dispatch host and shared Run queue.

A child uses the existing Conversation, Run, approval, event and Media contracts. Parent waiting records a durable continuation and releases provider processing until child settlement; model polling loops and client-local worker state do not own the workflow. Provider capability checks use the shared durable continuation contract before tool-bearing delegation is admitted.

Workers retain identity and conversation context across successful parent Runs in the same owning
conversation. Every admission records its requesting parent, root budget and freshly authorized
configuration. Origin attribution is immutable; cancellation affects the requesting task's work,
while explicit closure prevents future assignments. Idle workers consume no execution slot.

Worker reports are bounded coordination records with an idempotent publication outbox and durable
per-call delivery receipts. Waiting and completed tool batches are safe progress boundaries. A
report can resume the same parent Run with correctly matched provider tool results or attributed
task data; it never fabricates a tool call, grants approval or reopens a terminal Run. Explicit
parent updates use the existing intermediate message event and recovery projection.

## Folder Structure

### core/

The `core/` folder contains the fundamental AI capabilities of the framework, including chat messaging, embeddings, and image processing.

`core/` acts as a bounded context but spans multiple tightly integrated AI services. It follows Clean Architecture and Hexagonal Architecture principles, with strict separation between:

- **Domain Layer** — Core business rules and entities
- **Application Layer** — Application services coordinating domain behavior
- **Infrastructure Layer** — External API adapters (e.g., OpenAI clients, GitHub services)

### modules/

The `modules/` folder contains the **bounded contexts** of the application, such as:

- Authentication (`auth`)
- Connected Devices (`devices`)
- User Management (`user`)

Each module independently follows the same layered structure as `core/`:
- **domain/** — Domain models, aggregates, value objects
- **application/** — Application services coordinating business logic
- **infrastructure/** — API controllers, persistence implementations, and external adapters

Keep module-specific rules inside their owning bounded context. Coordinate with other contexts through application services or explicit contracts.

### infrastructure/

The `infrastructure/` folder at the root level provides **global system-wide infrastructure** that is not tied to any particular module or core capability:

- Server setup (Express HTTP server, WebSocket server)
- Middleware (authentication, logging, error handling)
- Dependency Injection configuration
- Router mounting for modules, core, and other API endpoints
- Worker process entrypoints and process-role composition such as API, execution workers, and optional maintenance workers

This infrastructure acts as the system’s entry point, forwarding incoming requests into the appropriate bounded context (modules or core) through their respective infrastructure/API layers.

Root `infrastructure/` is primarily a **composition root and adapter edge**. It may depend on `core/`, `modules/`, `shared/`, and `config/` to wire the application together, but reusable code that must be consumed by bounded contexts should generally not live here. If a utility must be imported by `core/` or `modules/`, it should usually live in `shared/` instead of root `infrastructure/`.

### shared/

The `shared/` folder contains **dependency-light, framework-agnostic code** that is intentionally reusable across bounded contexts and the composition root.

Typical examples include:

- Shared domain-neutral models or value objects
- Cross-context application service interfaces
- Common ports/contracts used in multiple places
- Small technical primitives such as worker/runtime helpers

`shared/` is **not** a bounded context and should not be treated as a dumping ground or forced into a full DDD structure everywhere. Organize it pragmatically by the kind of code it contains:

- Use `shared/domain/` for pure shared models/value objects when they truly belong to no single bounded context
- Use `shared/application/` for cross-context service contracts
- Use `shared/interfaces/` or similar folders for shared ports/contracts
- Use technical folders like `shared/runtime/`, `shared/utils/`, or `shared/types/` for low-level reusable primitives

The dependency rule is: `shared/` may be imported into `core/`, `modules/`, and root `infrastructure/`, but code in `shared/` should not depend on `core/`, `modules/`, or root `infrastructure/`.

### config/

The `config/` folder provides global configuration setup for the backend, including:

- Mapping environment variables (`process.env`) into a validated and typed configuration object.
- Loading environment values using `dotenv`.
- Exposing app-wide constants (e.g., ports, base URLs, secrets, feature flags).

While not part of a bounded context, this folder supports the global infrastructure layer and is used throughout the system for consistent configuration access. Typically manually imported in files that require them, such as services.

## Distributed Runtime Boundary

The framework has one application architecture and two deployment profiles. `standalone` composes
local adapters and inline workers for a single process. `distributed` composes PostgreSQL, Redis,
BullMQ, dedicated worker hosts, shared rate limiting, and routed socket adapters.

Domain and application services depend on routing and authority ports. Root infrastructure chooses
the local or Redis implementation. Raw WebSocket objects never cross the process boundary;
short-lived Redis ownership records identify the accepting instance and generation. PostgreSQL
remains authoritative for durable sessions, Runs, leases, invocation metadata, and audit state.

Scheduled bot delivery uses the same routed-socket authority rather than broadcasting a completed
message to every bot process. A scoped Bot Service key registers one receiver for the durable
`<service-user-id>:<platform>` route. Bot-origin Conversations retain that service binding, and a
versioned invocation identified by the durable delivery-attempt ID is acknowledged only after the
platform API completes. PostgreSQL records `sending`, delivered, retryable, permanent, or unknown
outcomes; Redis carries only short-lived ownership and routing state. A persistent binding marker
prevents Conversations whose Bot Service was deleted from being claimed by another service.

The API and worker images use the same bootstrap and DI graph, with `runtime.processRole`
controlling which hosts may start. This avoids a second worker architecture while preventing an
HPA-scaled API pod from accidentally running inline durable work. See
[Multi-Instance Backend](../deployment/multi-instance.md) for the operational contract.

## System Interaction Overview

The diagram below illustrates how the root infrastructure layer connects to bounded contexts in the system, and how modules may coordinate with the core or each other:
![System Overview](./images/systemInteractionOverview.png)

> **Note:**
> While incoming requests are routed into a single module or core service, modules may internally call public Application Services of other modules when necessary (e.g., Admin module calling User module for user operations).

## Backend Request Handling Flow

When a request comes in, it first passes through the global infrastructure layer where Express and WebSocket servers are configured.

From there:
- The system routes the request to the correct bounded context — either a module (like auth or connected devices) or core services (AI capabilities).
- API controllers (under infrastructure/api) handle incoming requests and delegate to Application Services.
- Application Services coordinate the high-level operation and call into Domain Services and domain models to perform business logic.
- Both Application and Domain Services may access Repository Ports to retrieve or persist data, or use Service Ports to interact with external systems like LLM providers.
- Infrastructure implements all Ports, connecting the domain safely to persistence and external APIs.

Depending on the endpoint, requests may be handled entirely within a module or may involve coordination with core services.  
Modules can delegate operations to core when AI-related capabilities such as chat, embeddings, or speech processing are required.

Request-based speech recognition follows the same boundary. The HTTP adapter enforces bounded
multipart input and translates typed failures; application and domain services select a
provider-neutral `SpeechToTextProvider`; infrastructure adapters own provider multipart formats,
timeouts, cancellation, response validation, and sanitized failures. Realtime audio remains a
separate provider contract and never depends on state retained by a one-shot STT adapter.

This design pushes infrastructure concerns to the edges, keeping business logic and orchestration clearly separated within dedicated layers.

For durable run reconnect and resume behavior, GAIA also favors explicit read models over transport-specific controller logic. For example, a run recovery snapshot should be exposed as a run-centric application use case, derived from durable `run_events`, with controllers only handling HTTP transport and authorization.

Run event sequence allocation and event persistence are separate operations; independent
publishers can deliver a higher sequence before a lower one. SSE closes before crossing
an observed gap, keeping its cursor at the last contiguous event. Existing clients recover
with delayed stream retries and polling. Active recovery replays durable history and exposes
only its contiguous prefix; the optional live buffer may extend that prefix without crossing
a gap. Gapped replays never become saved recovery projections. Active reads pay this replay
cost to avoid trusting older projections that advanced before a lower event committed.
Retained terminal history is also replayed when it is complete; pruned terminal history
keeps the saved projection rather than replacing retained partial output with a fragment.

A permanently unused sequence can therefore delay later active partial output until terminal
recovery. This is conservative recovery, not guaranteed delivery of every speculative token
across a crash. Terminal projections remain available after event pruning, and authorized
recovery hydrates the canonical saved message, including its source metadata, when present.
Without a saved message, recovery retains the available partial output.

### LLM response event capabilities

Core chat orchestration selects LLM provider capabilities through the `LLMProvider` domain port. Provider-native token or provider event streaming remains the first choice when streaming is enabled and the provider implements `getResponseStream(...)`.

Providers may also implement `getResponseEvents(...)` for non-streaming APIs that still expose useful lifecycle boundaries, such as reasoning summaries, tool invocation start/completion, and approval pauses between request/response turns. This capability is used when provider-native streaming is unavailable or explicitly disabled, before falling back to final-only `getResponse(...)`.

The selection order is:

- use `getResponseStream(...)` when provider streaming is enabled and supported
- otherwise use `getResponseEvents(...)` when the provider can emit non-streaming lifecycle events
- otherwise use final-only `getResponse(...)` and replay ordered display content after completion

Provider adapters remain responsible for translating provider-specific response shapes into the canonical `LLMExecutionEvent` family. Domain message helpers own provider-agnostic ordering rules for assistant display content: observed order wins, the first tool invocation sighting fixes display position, later tool updates replace in place, and final `Message.content` merging must not reorder previously observed reasoning, intermediate text, or tool invocation items.

Chat Completions uses a typed infrastructure boundary. `ChatCompletionMessageCodec<TProviderMessage>` owns provider-native correction and tool-continuation messages, while `ChatCompletionStreamDecoder<TProviderChunk>` reduces provider chunks to canonical deltas. Provider adapters validate non-streaming SDK or HTTP results into the canonical `ChatCompletion` contract before invoking shared orchestration. This prevents shared services from importing one vendor's SDK types, mixing provider messages, persisting SDK objects, or leaking malformed response bodies. OpenAI and Azure Responses remain on their independent Responses service and event contracts.

When a provider supports both final-result and lifecycle-event response APIs, the public contracts should stay separate while the provider adapter shares one internal execution flow. For example, a final-result method can consume the provider's internal lifecycle flow silently and return the terminal result, while the lifecycle-event method yields the same flow outward. This keeps request/response callers simple, gives run/SSE callers progressive updates, and prevents approval, tool execution, and display-order logic from drifting between two provider loops.

## Backend Startup Flows

`@gaia-framework/backend-core` provides two startup modes that share the prepared-backend lifecycle.

### Runtime startup

Use `startGaiaBackend()` when GAIA is being run directly as the backend process, such as the main backend app entrypoint.

Before importing the main backend runtime graph, the process bootstrap should call `initializeGaiaTelemetry()` from `@gaia-framework/backend-core/instrumentation`. This import order is intentional: no app module should directly or transitively import `@gaia-framework/backend-core` before that bootstrap step completes.

High-level flow:

- preload or bootstrap file calls `initializeGaiaTelemetry()`
- `startGaiaBackend()`
- `startGaiaBackendRuntimeServer()`
- `startPreparedGaiaServer(..., { registerProcessHandlers: true })`
- `prepareGaiaBackendHandle()`
- `initializeRuntime()`
- `startInlineWorkerHosts()`
- `createGaiaBackendContext()`
- `createGaiaBackendHandle()`
- `startGaiaServer()`

This mode enables runtime process handlers and is the canonical direct-process startup path.

If the main app module, a local `tools` module, or any other dependency imports the backend package before the preload/bootstrap runs, OpenTelemetry auto-instrumentation can miss patch points for logging and other instrumented libraries.

The telemetry entrypoint itself stays lightweight. When telemetry is disabled it does not
import the optional SDK, exporters or auto-instrumentation graph. Enabled bootstrap awaits
that graph and SDK startup before application imports. Concurrent initialization shares
one SDK; shutdown waits for any in-flight initialization before draining it.

### Builder startup

Use `createGaiaBackend(...).start()` when GAIA is being consumed as an extensible library by another app.

High-level flow:

- `createGaiaBackend(...).start()`
- `prepare()` if needed
- `prepareGaiaBackendHandle()`
- `initializeRuntime()`
- `startInlineWorkerHosts()`
- `createGaiaBackendContext()`
- `createGaiaBackendHandle()`
- flush queued routers into the prepared app
- register the builder error handler once
- `startPreparedBackendServer()`
- `startGaiaServer(..., { registerProcessHandlers: false, errorHandler: false })`

This mode keeps the consumer composition API ergonomic while avoiding runtime-style process handler registration by default.

### Shared lifecycle core

The important architectural rule is that runtime startup and builder startup must prepare the same backend and start the same server primitive.

Both flows reuse:

- `prepareGaiaBackendHandle()`
- `initializeRuntime()`
- `startInlineWorkerHosts()`
- `createGaiaBackendContext()`
- `createGaiaBackendHandle()`
- `startGaiaServer()`

That keeps backend initialization behavior aligned across direct runtime use and external package-consumer use.

### Framework prompt resources

GAIA's framework-owned default system message and memory-context prefix are Markdown resources bundled with `@gaia-framework/backend-core`. The composition root resolves and validates them once, applies optional `GaiaBackendOptions.promptOverrides`, and binds one immutable `GaiaPromptTemplates` value before Run execution or provider services are instantiated.

Core domain and provider code consumes the injected values without knowing about files or package paths. Installed packages resolve their own resources relative to the backend-core package root, never the consuming application's current working directory. API and worker process entrypoints use the same initialization path, preventing prompt identity from drifting across process roles.

These framework resources are distinct from user-saved prompt templates and normalized user-owned instruction records. `InstructionResolver` centrally selects invocation customization, loads the current Assistant identity for bound conversations, and composes those layers before memory context is appended. Run execution snapshots persist the resolved instructions and the location of any mutable memory context. The engine rebuilds that memory context from current records before dispatch or recovery. Framework prompt resources are public application code and must not contain secrets.

The optional `modules/code-review` bounded context owns a separate immutable `CodeReviewPromptBundle` loaded from `code-review-agent.md`, `code-review-verifier.md`, and `code-review-report.md`. Its application ports consume prompt content and hash without depending on files; the code-review AI infrastructure loader owns package-relative resource I/O. A dependency-light shared resource utility provides only package-root resolution and text normalization, avoiding a dependency from the module into core prompt infrastructure.

Code-review prompts intentionally do not use `GaiaBackendOptions.promptOverrides`. Their bundle hash and the
execution service-user ID are part of durable review policy identity, and workers recheck that identity before
source processing and publication. Repository-specific customization enters through trusted base-revision
`AGENTS.md`, while changed instruction files remain untrusted review evidence.

The memory-context Markdown resource contains trusted framework policy, while individual memory records remain user-owned database data. Memory ownership is enforced both by user-scoped application operations and by a required `memories.userId -> users.id` cascading foreign key. `MemoryContextAppService` owns deterministic baseline selection for eligible Runs, Live voice, and realtime; small collections are included fully while larger collections receive a bounded newest-first baseline. It validates records, escapes XML-sensitive characters, and appends them as `<memory>` records inside a `<memory_context>` boundary. XML helps the model distinguish records from policy, but it is not an authorization boundary; database ownership and user-scoped persistence queries provide isolation. Empty, malformed, or oversized records are never injected, and a memory-store outage degrades to the resolved base instructions instead of blocking execution.

`MemorySearchAppService` is the application boundary for explicit model-directed search. It performs lexical retrieval first, optionally obtains one query embedding, runs user-scoped semantic projection search, filters weak candidates, and merges ranks. `MemoryIndexingWorker` leases internal `memory_embeddings` projections asynchronously; canonical memory writes do not depend on embedding availability. These services keep Runs, realtime, and tool adapters independent of Knex, FTS5, pgvector, sqlite-vec, and provider-specific embedding implementations.

Background learning has its own worker. `MemorySourceAdmission` records eligible owner turns with the original user, conversation, and project. The read path uses canonical Run and delivery receipts when reporting action outcomes. `MemoryConsolidation` leases pending sources through `CognitiveMemoryStore` and calls the extraction provider outside the database transaction. `KnexCognitiveMemoryStore` rechecks source access, owner preferences, scope, and the lease before persisting evidence or revisions. Expired work can be recovered by another host. Fresh revocation removes the chat's learned evidence and recall projections, and live sessions check for revoked memory before continuing.

Saved facts and learned observations share a retrieval scope. Default projects can read from Personal and other Default projects. A Project-only chat reads only its project's records. Consolidation compares evidence within one exact destination, so shared reads cannot cause facts from different projects to overwrite each other. Conversation recall retrieves authorized passages from the original transcript. Learned memory stores sourced observations with their own dates, evidence, and revision history. See [Memory](../core-concepts/memory.md#background-learning) for configuration, examples, and verification steps.

Embedding compatibility is represented by immutable `EmbeddingSpaceDefinition` values rather than
model names or dimensions alone. `EmbeddingProjectionGenerationRepository` owns desired, building,
active, and retained previous generations for knowledge, memory, and Conversation recall. Provider
calls and vector construction occur outside database transactions; content-hash compare-and-swap
completion and a target-row activation transaction preserve canonical write availability while a
replacement builds. Queries resolve one active generation and one exact space before reaching
Knex, so no application service can compare vectors from incompatible models.

`ContentMediaService` is the application boundary for durable message and Run media. Canonical
content contains provider-neutral `{ type, mediaId }` references, never storage coordinates, inline
base64, or expiring URLs. The private Media registry owns bucket/key coordinates and immutable media
metadata, while `media_references` tracks durable Message, Run, approval, tool, and device-event
owners transactionally. The service resolves supported `mediaId` values to bounded data URLs only
for model input and to temporary delivery URLs only at API, recovery, or event boundaries. The
current LLM execution boundary accepts image input and rejects unsupported audio, video, or document
Run input before canonical trigger persistence instead of silently dropping it. `ObjectStorageService`
adapters implement the physical provider: filesystem for one standalone process, or Azure Blob for
shared distributed authority. The filesystem adapter keeps its root private and exposes content only
through signed capability URLs; it is rejected in distributed mode. `MediaUploadService` creates or
claims an `upload_pending` database
intent before object I/O, renews token-scoped upload authority, verifies the deterministic immutable
object, and compare-and-sets the Media row to `ready`. Expired upload intents and owner-reference gaps
are reconciled independently, so neither process failure nor multi-instance retry can create an
untracked object or let a stale uploader publish newer authority.

The `memoryMessagePrefix` override follows the same ownership boundary. It is trusted application-owned policy text, not an XML template. Markdown is used for maintainable authoring but is not parsed at runtime, so applications may use different prose or Markdown structure. Applications must not provide `<memory_context>` delimiters, memory placeholders, or runtime memory values in the override; GAIA exclusively owns generation, escaping, and bounding of the structured memory records appended after it. Validation protects the runtime shape, while consumers remain responsible for preserving strong policy semantics in custom text.

### Why the builder keeps a tiny local start wrapper

The builder does not call the runtime bootstrap wrapper directly because it has already moved past the bootstrap-from-options phase.

By the time `GaiaBackendBuilder.start()` is ready to start listening, it already has a prepared `GaiaBackendHandle` and still needs to do builder-specific work:

- flush queued router mounts into the prepared Express app
- attach the builder's error handler exactly once
- disable runtime process handlers by default for embedded library consumers

That is why the builder keeps a very small `startPreparedBackendServer()` helper that delegates into the shared `startGaiaServer()` primitive instead of re-running a bootstrap helper.

The result is deliberate separation rather than duplicate startup implementations:

- one runtime entry surface
- one builder entry surface
- one shared prepared-backend flow
- one shared server-start primitive

### Request Flow Overview

The diagram below illustrates the valid request routing paths within the GAIA Framework backend:

![Request Flow Diagram](./images/requestFlow.png)

> **Note:**  
> Modules may interact with other modules when needed, but only through public Application Service interfaces.
>
> While domain types (such as models) may be shared when necessary, direct access to another module’s domain services, repositories, or infrastructure is not allowed, preserving clean module boundaries.

## Architectural Principles

Domain-Driven Design defines the bounded contexts. Clean, Hexagonal and Onion Architecture define the dependency direction: domain rules and application use cases depend on contracts, while infrastructure implements those contracts.

- **Domain-Driven Design (DDD)**  
  Each module represents a bounded context with its own domain model and business logic.  
  The `core/` folder also forms a bounded context focused on AI capabilities such as chat, embeddings, speech, etc.

- **Clean / Hexagonal / Onion Architecture**  
  Business rules are kept at the center, independent of external frameworks, technologies, and infrastructure.

- **Application Services Implement Use Cases**  
  The application layer defines services that orchestrate domain behavior, repository access, and cross-service operations to fulfill business use cases.  

- **Separation of Concerns**  
  Domain logic, application orchestration, and infrastructure concerns are explicitly separated across layers.

- **Dependency Inversion**  
  Core and module logic depend only on abstractions, allowing external details to be swapped or mocked easily.

- **Ports Follow Domain Capabilities**
  Core service ports are grouped by cohesive capabilities such as assurance, realtime delivery, scheduling, security, storage, and media. Repository ports are grouped by the aggregate or workflow state they persist, such as conversations, runs, tasks, knowledge, and tools. The `services/index.ts` and `repositories/index.ts` barrels remain the stable package-facing surfaces; folder placement communicates ownership and must not introduce dependencies on infrastructure.

- **Shared Code Stays Dependency-Light**  
  Code that is reused across bounded contexts should live in `shared/` and remain independent from any single module, the `core/` bounded context, and the root composition infrastructure.

## Additional Diagrams

### Conversation AI Run Flow

All bundled Conversation AI enters through the Runs API. The request is authorized and snapshotted
by `RunAppServiceImpl`, dispatched through the configured orchestrator, executed by
`NativeRunEngine`, and normalized by `LLMExecutionServiceImpl` before durable Run events and the
canonical Assistant message are published. Provider-specific Chat APIs remain infrastructure
protocol details and do not create a second GAIA application execution path.

```text
POST /runs
  -> RunAppServiceImpl
  -> immutable execution snapshot
  -> RunOrchestrator
  -> NativeRunEngine
  -> LLMExecutionServiceImpl
  -> provider and tools
  -> durable Run events and canonical Assistant message
  -> SSE, recovery, and result adapters
```

> **Note:**  
> - Application and Domain layers communicate strictly through interfaces, and all infrastructure dependencies (like OpenAI services) implement domain-defined ports via Dependency Injection.
>
> - Dashed arrows indicate implementation of domain ports by infrastructure adapters.
>
> Implementation classes (such as service or repository implementations) are omitted here to focus on architecture-level boundaries.

## Conversation Recall Boundary

Conversation recall is owned by the Core bounded context and follows the same inward dependency direction:

```text
domain policies (extraction, windows, hashing, RRF, budgets)
  -> application use cases (preferences, search, history, indexing, backfill)
  -> domain ports
  -> Knex, embedding, worker, HTTP, and tool adapters
```

Canonical conversations and messages remain the source of truth. Immutable recall chunks are replaceable search projections and persist exact UTF-16 spans into canonical extracted message text. A result is never returned without participant authorization, full-message hash validation, source-boundary validation, and reconstruction of the indexed chunk. Deterministic date-window selection and recap source loading query canonical message timestamps directly, so they remain correct during projection lag; recap citations are revalidated against the same inclusive range after generation. The tool adapter separately enforces a strict serialized JSON ceiling and omits projection metadata. Message/title mutations only mark projection state dirty inside their canonical transaction; network embedding work is lease-based and occurs afterward. The public `LLMProvider`, Runs, realtime, REST conversation, and message persistence contracts remain provider-agnostic.

Trusted tool invocation scope is also provider-neutral. The domain owns the immutable `ToolExecutionContext` value and construction policy. Run orchestration derives it from the final bounded canonical messages before provider mapping. Provider and tool infrastructure transports it without serializing it to the model. Conversation Recall translates it into its own `ConversationRecallActiveContext`, so the recall application and persistence layers do not depend on tool infrastructure types.

Conversation recap follows the same boundary without broadening `LLMProvider`. `ConversationRecapAppService` owns authorized selection, canonical transcript budgeting, deterministic citation validation, and post-generation reauthorization. It depends on the focused `ConversationRecapGenerator` application port. The OpenAI Responses adapter implements that port with Structured Outputs, tools disabled, and response storage disabled. Knex owns canonical participant checks, sensitive-text extraction, content hashes, and citation revalidation. This keeps vendor SDK types and SQL outside the application use case while preventing nested recap generation from entering normal chat persistence, approval, or tool loops.

Realtime context evolution is application-owned through `RealtimeWorkingContextRegistry`. Provider adapters retain provider item IDs and report only canonical message IDs to that registry after exact history replay or successful persistence. Knex recall adapters interpret the application-level active context in authorized lexical and semantic queries. This preserves the dependency direction:

```text
domain context policy
  -> chat/run orchestration
  -> provider/tool infrastructure transport
  -> recall application contract
  -> Knex search filtering
```

Unknown coverage excludes the whole active conversation. Known-empty coverage searches it normally. Known populated coverage excludes chunks intersecting represented canonical message IDs. These semantics are infrastructure-independent and keep permanent bot conversations searchable without channel-specific code.

## Code Review Bounded Context

`modules/code-review` owns durable, source-grounded pull-request review. It does not extend the Conversation aggregate or native Run lifecycle. Domain code owns canonical review identity, revisions, policy, coverage, findings, and lifecycle states. Application services own intake, processing, cancellation, reruns, and publication through focused ports. Infrastructure verifies GitHub OIDC, reads immutable source, persists leases/publication intents, invokes the shared non-chat agent service, and adapts HTTP, workers, Knex, Octokit, and model providers.

Cancellation is a durable application transition rather than a remote-first side effect. The repository atomically claims `cancelling` and invalidates active leases before the GitHub adapter settles the Check. Lease loss is ownership control flow and cannot terminally mutate a review; immutable revision or canonical source drift is a separate durable `stale_revision` failure.

Repository-specific review guidance is loaded through the source gateway from the immutable base revision, normalized by domain policy, and attached to affected evidence files by the application service. Work-unit results persist file summaries and findings atomically. A separate provider-neutral report-generator port reduces validated unit summaries into a durable publication report; it never receives raw source and cannot create findings.

The Integrations bounded context owns GitHub App profiles, the global installation lifecycle projection, private user links, App user-token refresh, and installation-token creation. A shared interactive credential port exposes only user-delegated GitHub authority to Core tools and Workspaces. It preserves the selected account, validates the App-installation/user repository intersection, and never falls back to installation authority. Workspaces verifies its own Run authority and consumes that port through an application use case; its HTTP controller does not select accounts or mint credentials. Code Review and webhook/reconciliation paths consume the separate installation-token authority explicitly.

Workspace commit identity is resolved through a second narrow shared port. Integrations verifies the
current GitHub human and configured App bot accounts; Workspaces combines those identities with the
persisted parent Run and Conversation. The executor creates staged commits with App author and
committer identity, human co-authorship, and Run provenance, then validates all outgoing commits
before requesting the separately reauthorized human push credential. Commit identity does not
grant repository authority, and user-token authority does not permit the model to choose commit
identity.

Workspaces also owns selection and validation of explicit sandbox artifacts. The executor streams a
chosen `artifacts/...` file through a scoped Run endpoint; the Workspaces application service
validates authority, path, format, and quotas, while Core's Media upload service owns durable object
registration. A shared attachment port lets the Run engine append canonical file references to the
final Assistant Message without making Core depend on the Workspaces bounded context. Workspace
outputs and `media_references` commit transactionally, and signed URLs are created only at delivery
boundaries.

Core owns a separate one-shot Runtime boundary for `execute_runtime`. A runtime backend creates one
bounded Docker or ACI environment, while a shared output publisher validates only `/mnt/data` and
registers safe files through the same durable Media upload authority. Tool state contains only
canonical `mediaId` references; URLs are resolved at delivery boundaries. Runtime cancellation,
timeout, resource limits, and stale-resource reconciliation remain infrastructure concerns behind
ports, and no database transaction is held during container or object-storage I/O.

Installation lifecycle projection is monotonic by provider occurrence time. Metadata reconciliation can update independently, while an older webhook cannot overwrite a newer active, suspended, or deleted state. Equal timestamps use deterministic terminal-state precedence (`active < suspended < deleted`). Code Review consumes the Integrations bounded context through its own installation port and consumes service-user status through the public User application service; it never imports either context's private domain representation or persistence tables.

~~~text
GitHub workflow -> code-review API/application -> code-review domain
                                           -> GitHub source/publication gateway
                                           -> shared agent invocation
                                           -> code-review repository

integrations module -> App profiles and installation projection
                    -> private user links and interactive user-token provider
                    -> explicit service installation-token provider
~~~

The domain has no Express, Knex, Octokit, or provider dependency. Application coordinates ports, infrastructure supplies adapters, and root infrastructure mounts routers and worker hosts.

## Planning and work continuity

The [processing diagram](../core-concepts/autonomous-planning.md#from-intent-to-evidence) shows how reviewed proposals reach the existing scheduler. Activity owns authorized aggregation and work matching. Core exposes scoped Run reads through a port. Insights owns evidence relationships, scope and goal revision data. Delegation owns the plan parser, routine resolution, approval, operation reservation, worker reconciliation and receipt verification. Its continuity repository serializes a destination revision with the corresponding proposal or routine snapshot in one transaction. API, chat and voice adapters call the same services. Voice providers never own the assignment lifecycle. [Evaluation](../core-concepts/planning-evaluation.md) uses authorized outcomes and isolated replay fixtures.
