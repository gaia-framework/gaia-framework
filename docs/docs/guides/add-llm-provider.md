---
sidebar_position: 0
---

# How to Add a New LLM Provider

LLM providers are infrastructure adapters. They translate GAIA's prepared chat request into the provider's wire format, call the provider, and translate the provider response back into GAIA messages or run events.

## Message Context Contract

Provider adapters receive messages that have already been selected for model context by the application/domain flow.

Do not fetch conversation history directly from a provider adapter, and do not duplicate GAIA transcript policy inside every provider. The standard flow is:

1. Run admission reads authorized history, projects prior tool activity as historical data and appends the current trigger once.
2. In both `auto` and `disabled` modes, `MessageContextService.trimToContextLimit(...)` removes the oldest messages as needed to fit the estimated budget.
3. The dispatch boundary filters display-only content. In `auto` mode (the default), the adapter prepares the provider's working request through the execution session.

Stored messages represent conversation turns. A `Message` is one turn or assistant response container, and `ContentItem` values are the ordered parts produced during that turn. Final and reasoning text use `TextContentItem` with only `type` and `text`. Optional assistant progress output emitted before a final reply uses `IntermediateTextContentItem` with `type: "intermediate_text"`, `text`, and an optional `contentItemId` when streaming needs to update that specific progress chunk. Clients may show that content when the user enables progress/intermediate messages, but it should not be sent back to the model in future turns by default.

When a provider supports long-running, tool-using, or approval-gated flows, preserve the observed order of content items within the single assistant response. The example below is illustrative; providers may emit any subset of these item types in any order, and GAIA should store them in the order they were produced:

```ts
Message.content = [
	{ type: "reasoning_text", text: "I should gather safe context before asking for approval." },
	{ type: "intermediate_text", contentItemId: "provider-output-item-1", text: "I am going to check the first source." },
	{
		type: "tool_invocation",
		toolInvocationId: "ti_...",
		toolId: "weather_lookup",
		functionName: "weather_lookup",
		status: "completed",
		displayArguments: { value: { location: "Seattle" } },
		displayResult: { value: { forecast: "rain" } },
	},
	{ type: "reasoning_text", text: "The first tool result changes which source I should check next." },
	{ type: "intermediate_text", contentItemId: "provider-output-item-2", text: "I am going to check the second source." },
	{
		type: "tool_invocation",
		toolInvocationId: "ti_...",
		toolId: "calendar_lookup",
		functionName: "calendar_lookup",
		status: "requires_approval",
		displayArguments: { value: { date: "today" } },
	},
	{ type: "text", text: "Done." },
];
```

Use `intermediate_text` for user-facing progress/commentary, `reasoning_text` for reasoning summaries, `tool_invocation` for backend-sanitized tool activity projections, and `text` for the final answer. Raw provider payloads, credentials, checkpoints, execution state, and unsanitized tool data must stay in run/tool-call/internal storage.

Reasoning summaries are ordered content, not a single message-level field. A provider may emit zero, one, or many `reasoning_text` items throughout a response, including before tool calls, between tool calls, after an approval resume, or immediately before the final `text` answer. Preserve each emitted reasoning summary as its own content item in the position where it was produced.

Emit a distinct `intermediate_text` content item for each distinct provider commentary/progress output, and preserve its order with adjacent `tool_invocation` items. When streaming, include a stable `contentItemId` for commentary deltas and the matching completed item so clients can update that chunk without replacing earlier commentary.

If the provider emits reasoning summaries before an approval pause or during continuation after approval, carry those summaries through resume and finalization as distinct `reasoning_text` content items. The transient streaming field or recovery projection is not enough; after the run reaches a terminal state the final persisted assistant `Message.content` should still contain every emitted reasoning summary in order.

Do not use provider call IDs as public content identifiers. Create or update a GAIA `ToolInvocation` record for each provider tool call, store provider IDs only as internal refs, and project the sanitized display state into a `tool_invocation` content item. Provider refs are retained only while run lifecycle operations may need them and are pruned by run retention after terminal runs pass the configured retention window.

Provider adapters must never send `tool_invocation` content items back to a model. They are internal/client-side rendering history. If a provider needs tool outputs for continuation or approval resume, use that provider's checkpoint/resume format rather than replaying `Message.content` display projections.

Provider adapters should map only the messages they are given. This keeps providers agnostic to GAIA storage policy and avoids adding the same intermediate-message filter to every provider implementation.

## Provider Responsibilities

For a new model in an existing provider, extend that provider's catalog instead of
registering another provider. For OpenAI, preserve each existing ID, upstream model,
and API route in `OpenAIConfig.ts`; declare `supportedReasoningEfforts` and the
sampling policy in `OpenAIModelCapabilities.ts`. Extend the OpenAI-owned Responses settings policy only
when required by the model contract, and exercise initial/streaming requests,
tool turns and approval resume. Shared DTO/SDK enum values describe possible values,
not permission to send every value to every provider. See the
[Astra compatibility matrix](../core-concepts/llms.md#openai-gpt-6-models-and-reasoning-settings).

When adding a provider, keep the adapter focused on provider-specific behavior:

- map GAIA message content into the provider's request format
- map provider responses back into GAIA `Message` objects
- normalize provider streaming events into GAIA run events when streaming is supported
- format provider-specific tool outputs or continuation payloads when approval/resume support requires it

When listing models is inexpensive but fetching execution limits requires a
separate request, implement the optional `getModelDetails(model)` hook.
GAIA checks catalog membership before calling it and uses the selected model's
limits when budgeting the first prompt. Ollama Cloud uses this pattern to list
chat models in one request and look up the selected model's context window.

Do not make provider adapters responsible for durable run orchestration, conversation-history selection, context trimming, or client display settings.

## Run execution and restart

Every model offered for task Runs must have a valid execution route. GAIA stores the Run snapshot before dispatch. The shared dispatcher verifies that the worker’s execution session and any pending approval belong to the same Run. Built-in adapters checkpoint their native request formats through that session. GAIA checkpoints the input of an application-registered provider before calling any of its streaming, event or buffered response methods.

Register a plain provider for text-only Runs. It receives the prepared messages and an empty tool selection. To offer GAIA tools, register a provider factory with a continuation codec and execute its calls through the supplied coordinator. A provider with a native multi-round protocol uses the session's prepared request on each round. Preserve its checkpoint format and codec version across releases. Register approval-aware tools through the factory below. Its coordinator counts new batches, checks the pending checkpoint on resume and reuses the stored tool decisions. A replacement worker resumes from the saved boundary; an interrupted vendor stream need not resume at the last displayed token.

### Testing a provider with automatic context management

When your adapter calls `session.prepareRequest(binding, input, adapter)`, supply a
`RunContextAdapter` for its native input. Report the model window and reserved
output tokens, count the full request including tools and instructions, and implement
compaction that preserves the current request and complete tool exchanges. Use the
returned items for inference. An explicit `mode: auto` and the default both apply the same local
`tiktoken` estimate at admission. If neither the catalog nor the operator provides
a window, an optional synchronous `estimateContextWindow(model)` on the provider
can return a positive safe integer for a reviewed, fully qualified model ID.
Return `undefined` for unknown routes. GAIA then budgets 32,768 tokens including
output. An estimate is only for local history selection. If the adapter cannot
supply a window and no override applies, the worker skips provider compaction.

Test an ordinary Run with no execution flags, a conversation longer than five messages,
an actual compaction and a worker restart with an approval pending. Include your
supported media formats. See [History and compaction](../core-concepts/long-running-runs.md#history-and-compaction).

## Typed Chat Completions Boundary

Chat Completions adapters must choose their provider message and stream-chunk types explicitly. The shared services never accept `any[]`, construct OpenAI messages for another provider, or interpret an SDK response directly:

```text
canonical GAIA messages
  -> provider mapper and ChatCompletionMessageCodec<TProviderMessage>
  -> ChatCompletionRequest<TProviderMessage>
  -> adapter validation
  -> canonical ChatCompletion

provider stream chunks
  -> ChatCompletionStreamDecoder<TProviderChunk>
  -> canonical GAIA deltas
```

The codec creates provider-native user correction messages, assistant tool-call messages, and tool-result messages. The stream decoder extracts only canonical text, reasoning, tool-call, and terminal deltas. Shared tool orchestration can therefore continue a turn without knowing or mixing provider wire formats.

Every non-streaming adapter must validate and normalize the provider result before returning it. Raw `fetch` adapters use the bounded response reader; SDK adapters pass SDK objects through the canonical validator. Empty choices, malformed tool calls, invalid usage values, oversized bodies, and malformed JSON fail with sanitized provider categories. Provider payloads and SDK objects never enter Runs, Messages, or logs.

Use the shared structural OpenAI-compatible codec only when the provider's message and chunk fixtures prove the same wire behavior. Providers with different roles, content parts, tool messages, or stream events require a thin provider-specific codec. A validation failure must never switch models, providers, codecs, or credentials.

Tool correction belongs to the provider's existing outer completion loop. Execute the complete
tool-call batch, return one provider-native result for every original call ID, append the shared
bounded correction instruction only when failures exist, and let the provider emit any corrected
call under a new ID. Do not add a nested completion request inside a tool handler. Such a request
bypasses normal approval, invocation tracking, cancellation, settings, and global turn limits, and
can accidentally repeat side effects or successful parallel calls.

Provider adapters must rethrow cancellation immediately and expose only model-safe failure codes.
Unknown failures have an unknown outcome and are not safe for automatic retry. A tool-specific
adapter may retry transport failures only when it owns and proves the operation's idempotency.

## Durable Tool Approvals For External Providers

`addLLMProvider(provider)` registers a text provider for task Runs. To expose GAIA tools, register a factory with a continuation codec and advertise tool support on the relevant models. The shared coordinator evaluates the policy for each call, binds the approval to its original arguments and records the result. On resume, pass the checkpoint to the coordinator before calling the model again. A rejected call returns a skipped result to the model.

Register a provider through `addLLMProviderFactory(...)` when it must handle function calls that can
pause for user approval:

```ts
interface AcmeContinuation {
  responseId: string;
  assistantItems: unknown[];
}

const acmeContinuationCodec: ApprovalContinuationCodec<AcmeContinuation> = {
  version: 1,
  encode: continuation => [normalizeAcmeContinuation(continuation)],
  decode: values => validateAcmeContinuation(values),
};

const backend = createGaiaBackend()
  .addTools(acmeTools)
  .addLLMProviderFactory<AcmeContinuation>({
    id: "acme",
    toolApprovals: { continuationCodec: acmeContinuationCodec },
    create: async runtime => new AcmeLLMProvider(runtime.toolCalls),
  });
```

Factories run after Core dependency injection is ready and may be asynchronous. The returned
provider ID must exactly match the lowercase registration ID. Duplicate IDs, malformed IDs, invalid
codec versions, and provider-ID mismatches fail startup. The factory receives only its scoped
`toolCalls` coordinator; it does not receive repositories, the encryption key, DI, or an unrestricted
tool executor.

The provider normalizes one native function-call turn and delegates it:

```ts
const events = checkpoint
  ? runtime.toolCalls.resume({
      checkpoint,
      model,
      selectedTools,
      context: toolExecutionContext,
      abortSignal,
    })
  : runtime.toolCalls.execute({
      runId,
      userId,
      model,
      baseMessageCount,
      selectedTools,
      calls: nativeCalls.map(call => ({
        providerCallId: call.id,
        toolName: call.name,
        arguments: validateJsonArguments(call.arguments),
      })),
      continuation: exactProviderContinuation,
      context: toolExecutionContext,
      abortSignal,
    });
```

The coordinator emits unsequenced provider-neutral lifecycle records:

- `tool_invocation`: project it to `message.tool_invocation.updated`
- `approval_required`: emit the existing event and stop the provider turn
- `completed`: format every ordered canonical outcome into the provider's native result messages

The provider remains responsible for sequence numbers, visible text/reasoning order, native result
formatting, and its outer model-turn limit. It must not execute a tool directly. Mixed batches are
checkpointed before any safe call runs; safe calls execute once, gated calls remain untouched, and
resume reuses stored results in provider order. Corrected calls require new provider call IDs.

Continuation codecs must be deterministic, JSON-safe, immutable, and strict when decoding. Increase
`version` whenever the persisted provider continuation format changes. Pending checkpoints retain
their stored codec version; removing support for it makes those Runs fail closed. Resolve or cancel
pending approvals before removing an old decoder.

External continuation is always encrypted with AES-256-GCM and authenticated against the checkpoint,
Run, scoped provider ID, model, codec version, and envelope version. Set the same stable
`TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` on every API and Run worker. Generate it from
32 cryptographically random bytes, keep it in a secret manager, and rotate it only after pending
external and Anthropic approvals have been resolved or cancelled.

Provider-visible external tool output is capped at 1 MiB. An oversized result becomes a sanitized,
non-retryable failure with an unknown outcome so a possibly completed side effect is not repeated.
Use GAIA Media references for large artifacts instead of returning large inline payloads.

The complete buildable fixture is in `examples/external-provider-approval`.

## Provider-Owned Transformation And Mapping

Message preparation and mapping are separate infrastructure concerns owned by the selected provider:

```text
GAIA Message[]
  -> provider-owned transformer through the pure batch pipeline
  -> provider-owned API mapper
  -> selected provider API adapter
  -> provider request

provider response/events
  -> same provider API mapper
  -> GAIA Message/events
```

A transformer prepares canonical messages for provider media requirements, such as converting remote images to base64. A mapper converts canonical messages to and from a vendor wire schema. The API adapter owns request, tool, approval, and streaming transport behavior. Keep these responsibilities separate.

The batch pipeline is a pure infrastructure helper: it applies the selected transformer concurrently while preserving message order, then maps each transformed message to the selected API input type. It is not a DI service and does not inspect model names.

Do not select transformers or mappers by testing model-name prefixes. Fixed-format providers inject both strategies directly. Providers that expose multiple implemented APIs must declare that API in model metadata and resolve it before mapping or making a request.

OpenAI model definitions declare `api: responses | chat_completions`. The rolling `openai/gpt-5.6` model and explicit GPT-5 variants use Responses; older GPT and specialized Chat Completions definitions use Chat Completions. Unknown model IDs fail before a provider request rather than falling back to another model.

OpenAI Responses and Chat Completions are separate typed branches. Responses uses `ResponseInputItem` values, top-level instructions, and typed function-call output items. Explicit instructions take precedence; otherwise GAIA combines canonical system text in order and removes those system messages from Responses input. Persisted approval continuation remains provider-neutral JSON in the domain and is validated by the OpenAI infrastructure codec before it becomes Responses input. Chat Completions retains its role-based message array and never receives Responses items.

Construct OpenAI Responses tools through the shared typed adapter rather than widening
discriminators or casting the request. Custom functions must explicitly use `strict: false`; Code
Interpreter requires its container definition; computer use requires the selected model's supported
preview contract. Reject unknown built-ins instead of forwarding `{ type: string }`. The OpenAI SDK
may mention tools GAIA does not support, such as `apply_patch`; union membership alone never enables
one.

The same separation applies to streaming. Responses events remain in `ResponsesApiStreamService`; Chat Completions chunks are decoded by the selected adapter before `ChatCompletionStreamService` assembles tool arguments or emits Run events. Event sequence numbers remain monotonic across provider continuations after tool execution.

GAIA's canonical `Message.content` remains an ordered `ContentItem[]` for every role. The OpenAI Responses wire representation is intentionally role-sensitive: user history uses typed `input_text` and `input_image` parts, while prior assistant text uses the `EasyInputMessage` text form. Do not send `input_text` parts with the `assistant` role; the Responses API treats that role as prior model output. Images attached to assistant messages remain GAIA display/history content and are not replayed as assistant image input. User-supplied images remain model context and are replayed as `input_image` parts.

Provider mappers should deliberately filter GAIA-only display projections such as `intermediate_text` and `tool_invocation`. Those values remain available to clients and persistence, but provider continuation uses the provider's typed tool/checkpoint protocol instead of replaying display metadata as conversational text.

Azure deployment aliases resolve their endpoint and credential through the configured [Foundry connection](../core-concepts/llms.md#azure-foundry-deployments). Resolve transport by the GAIA model ID even when two resources have identically named deployments.

Azure deployments may declare `api: responses | chat_completions | messages` alongside `supportedApis`. A deployment with one supported API is inferred. For a multi-API deployment, set `api` explicitly. Existing multi-API deployments without `api` retain Responses-first compatibility and emit a warning once, but explicit selection is recommended.

Azure OpenAI deployments using `responses` or `chat_completions` implement their native provider
streams. Azure `messages` deployments use the shared Anthropic stream projector through the
official Foundry SDK. Direct Anthropic and Foundry must preserve the SDK's accumulated thinking
signatures only inside the active tool continuation, while projecting only canonical text, visible
reasoning, tool lifecycle, and completion events. Streaming failures are surfaced through the Run
error path and are not automatically replayed as non-streaming requests, which prevents duplicate
tool side effects after an uncertain partial request.
