---
sidebar_position: 11
---

# Tools

## Overview

GAIA Framework uses tools to extend LLM capabilities. 

Each tool exposes one or more functions, which are treated individually as callable tools during LLM conversations.

## Tool Approvals

Tools declare callable actions as function specs. Each function spec is the source of truth for the model schema, handler, optional approval policy, and optional argument display overrides:

```ts
const tool: ToolSpec = {
  id: "external",
  description: "External helper tools",
  functions: [
    {
      schema: {
        name: "send_message",
        description: "Send a message to a recipient.",
        parameters: {
          type: "object",
          properties: {
            recipient: { type: "string" },
            content: { type: "string" },
            accessToken: { type: "string" },
          },
          required: ["recipient", "content"],
        },
      },
      approval: {
        mode: "always",
        approvalCategory: "external_write",
        summary: "Approve message send",
      },
      argumentDisplay: {
        fields: {
          content: { collapsed: true, label: "Message content" },
          accessToken: { visibility: "secret" },
        },
      },
      handler: async (args, userId) => sendMessage(args, userId),
    },
  ],
};
```

Existing class-based tools can still expose `getFunctionMappings()` and `getSchemas()` for compatibility, but new tools should prefer `getFunctions()` / `ToolSpec.functions` so per-function metadata stays with the callable action.

Define one `ToolFunctionSpec` object per function with `schema`, `approval`, `argumentDisplay`, and `handler` in the same object. `schema` is the LLM-facing `FunctionToolSchema` (`name`, `description`, and `parameters`) that provider adapters pass to model APIs. `handler`, `approval`, `argumentDisplay`, and future runtime metadata are GAIA execution policy. Keeping the model contract under `schema` makes it clear which fields are sent to providers and which fields stay inside GAIA.

Handlers may optionally consume GAIA's trusted invocation context as a fourth argument:

```ts
handler: async (args, userId, conversationId, context) => {
  // context is server-created runtime metadata, not model input.
}
```

`context.userId` and `context.conversation` describe the authenticated invocation. When available, `context.conversation.workingContext.messageIds` contains persisted canonical messages represented in the bounded model context for that invocation. Existing two- and three-argument handlers remain compatible and may ignore the additional argument.

The model cannot provide or override this context. It is absent from function schemas and serialized arguments, and the generic executor only transports it. Context-aware tools own the meaning of any optional fields; for example, `search_conversations` uses working-context IDs to suppress already-represented recall chunks. External LLM providers may ignore the additive `LLMResponseOptions.toolExecutionContext` field, in which case built-in execution services degrade to conservative unknown coverage.

The `conversationRecall` capability can also expose `summarize_conversations` when `conversationRecall.recap.enabled` is true. It is a read-only function and requires explicit `conversationIds`. For recent or deterministic date-window summaries, the model first calls `get_recent_conversations`; for topical summaries, it first calls `search_conversations`. It then deduplicates the authorized result IDs and passes only those IDs to recap. Date-bounded requests pass identical timezone-aware bounds to selection and recap, which filters canonical message evidence rather than conversation metadata. The recap function uses canonical messages rather than search projection text and returns only exact source-cited claims/conflicts. Framework defaults keep it disabled; first-party deployments enable it after their configured model passes the live recap evaluation.

For tool schema modules, prefer exporting a plural named object keyed by function name. Tool implementations can then reference `schema: myToolSchemas.do_the_thing` directly instead of searching an array:

```ts
export const myToolSchemas = defineFunctionToolSchemas({
  do_the_thing: {
    name: "do_the_thing",
    description: "Do the thing.",
    parameters: { type: "object", properties: {} },
  },
});
```

`defineFunctionToolSchemas(...)` is a typed identity helper: it returns the object unchanged at runtime, preserves `myToolSchemas.` autocomplete for each function key, validates each value as a `FunctionToolSchema`, and enforces that each object key matches its `schema.name`. That avoids maintaining a duplicated string-literal union beside the schema object.

Tools can declare per-function approval policy with `approval` on a function spec. The first supported policy modes are:

| Mode | Behavior |
|:--|:--|
| `allow` | This function is considered safe for normal execution. It does not require user approval. In a mixed provider batch, it executes before `approval.required` is emitted and its terminal output or error is stored on the checkpoint. This is the default for existing tools. |
| `always` | This function is gated every time. Gaia checkpoints the provider batch and emits `approval.required` before this specific function executes. The user decision is bound to the provider call ID, tool name, and argument hash. |

Approval checks happen before `tool.handle(...)`, so a gated tool is not executed until the user approves the exact run, provider tool-call ID, tool name, and canonical argument hash.

OpenAI and Azure Responses, Google Generate Content, direct Anthropic and Azure Claude Messages,
and approval-aware Chat Completions Runs resume from a durable checkpoint in the same `runId`.
The checkpoint stores every tool call from
the provider turn in `toolCalls[]`, while the approval request stores only the gated calls in
`gatedToolCalls[]`. If a provider turn mixes safe and gated calls, Gaia executes the safe calls
immediately, persists their terminal outputs or errors on the checkpoint, and waits only for the
gated calls. After approval or rejection, the model receives one terminal output for every provider
tool call and continues the same Run. The shared typed Chat Completions path covers OpenAI/Azure,
Groq, and DeepSeek adapters that declare durable approval support; unaware adapters fail before
receiving an approval-gated function schema.

For mixed safe/gated provider batches, Gaia emits `approval.required` only after every non-gated call in that provider turn has reached a terminal state and its output or error has been stored on the checkpoint. Clients therefore cannot approve while same-batch safe calls are still running; once an approval request is visible, completed safe-call context is already durable and will be reused on resume.

The approval boundary stores JSON-safe payloads. Tool arguments, payload previews, checkpoint continuation deltas, and checkpoint outputs use the same recursive JSON value shape: string, number, boolean, null, arrays, and objects. Runtime provider objects are normalized into this shape before checkpointing so argument hashes and persisted previews stay deterministic.

Approval configuration lives under `toolApprovals` and can override code-defined approval policy:

```yaml
toolApprovals:
  enabled: true
  providerContinuationEncryptionKey: ${TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY:-""}
  parallelToolCalls:
    enabled: true
  functions:
    approval_required_calculator:
      mode: always
      approvalCategory: approval_demo
      summary: Approve demo calculator execution
```

`parallelToolCalls.enabled` controls whether OpenAI Responses requests allow provider-level parallel tool calls. When approval is enabled and any call in a provider tool-call batch requires approval, GAIA persists the full provider turn, executes any non-gated calls, and pauses only the gated calls. There is no separate `whole_batch_pause` mode flag.

Claude requires its exact signed Assistant blocks when a tool turn resumes. GAIA encrypts those
provider-only blocks with AES-256-GCM before persistence. The authenticated envelope binds the
checkpoint ID, Run ID, provider, direct-or-Azure transport, model, and format version. Thinking
signatures and redacted-thinking content never enter Messages, events, logs, SDK responses, or
canonical Run state. Consumption and Run cancellation atomically scrub the ciphertext; cancellation
also expires the pending approval request. Wrong keys, altered ciphertext, transport/model changes,
and concurrent second resumes fail before gated execution.

Visible Assistant text emitted before the approval pause is not stored only in that provider
envelope. Run recovery preserves it as canonical `intermediate_text`, while resumed final text uses
a distinct content-item ID. The completed Message therefore retains the pre-tool explanation, tool
lifecycle, and final answer across refresh or restart. Treating the pre-tool text as intermediate
also prevents it from being replayed as ordinary Conversation history on a later provider turn.
Providers such as Claude and Gemini may initially stream that text as an ordinary `message.delta`
because the tool call has not been declared yet. When the tool boundary becomes known, GAIA emits
`message.intermediate.completed` with the same content-item ID before `approval.required`. Clients
must reclassify that item in place, which gives pending approval UI the same immediate intermediate
styling as providers that label commentary from the first delta.

Set `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` to a stable 64-character hexadecimal
secret whenever approvals and direct Anthropic, Azure Claude, or an approval-aware external provider
are enabled. Every API and Run worker must use the same value. Resolve or cancel pending Claude and
external-provider approvals before rotating it.

Outside an approval pause, GAIA also settles the complete provider batch before continuing. Every
original call ID receives exactly one successful or sanitized failed output. Successful parallel
calls are not repeated when another call fails. If a failure is explicitly safe to retry, the model
may issue a corrected call on the next normal provider turn; that correction has a new provider call
ID and passes through the same approval, invocation tracking, cancellation, and persistence path.

GAIA does not run a private provider-local correction request or automatically repeat failed tools.
Unknown failures are reported to the model as non-retryable with an unknown outcome because the
operation may have produced a side effect before failing. Transport retries belong inside the
individual tool and are permitted only when that tool can prove the operation is idempotent.
`ai.llm.options.maxToolCallIterations` is the single bound on model-driven continuation turns.

On approval resume, Gaia resolves each checkpointed tool call into a provider-agnostic result containing the provider call ID, status, and JSON-safe output. Stored safe-call outputs are reused and never re-executed. Approved gated calls execute once; rejected gated calls receive rejected-tool outputs. Each provider adapter then formats those results using its own protocol: OpenAI `function_call_output`, Google function responses, or Anthropic `tool_result` blocks. Keeping these formatters in provider adapters prevents the approval domain from depending on provider wire objects.

Browser clients receive pending approvals as a batch-shaped object:

```ts
interface PendingRunApproval {
  approvalRequestId: string;
  checkpointId: string;
  summary: string;
  status: "pending" | "approved" | "rejected" | "expired";
  createdAt: string;
  gatedToolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArgumentsHash?: string;
    summary: string;
    approvalCategory?: string;
    displayArguments?: {
      value: RunApprovalJsonValue;
      redactions: Array<{
        path: string;
        reason: "tool_display_policy" | "secret_field" | "secret_url_param";
      }>;
      collapsed: Array<{
        path: string;
        label?: string;
        reason: "tool_display_policy";
      }>;
    };
    requestedPayloadPreview?: RunApprovalJsonValue;
  }>;
  completedToolCalls?: Array<{
    providerCallId: string;
    toolName: string;
    executionStatus: "succeeded" | "failed" | "skipped";
    displayArguments?: {
      value: RunApprovalJsonValue;
      redactions: Array<{
        path: string;
        reason: "tool_display_policy" | "secret_field" | "secret_url_param";
      }>;
      collapsed: Array<{
        path: string;
        label?: string;
        reason: "tool_display_policy";
      }>;
    };
    requestedPayloadPreview?: RunApprovalJsonValue;
    outputPreview?: RunApprovalJsonValue;
    errorPreview?: RunApprovalJsonValue;
  }>;
}
```

There is no separate `approval.completed_context` event. Completed safe-call context is delivered on `approval.required` as `completedToolCalls`, and it is restored through run recovery while the approval is pending. Completed safe calls include the same backend-sanitized `displayArguments` projection as gated calls so clients can show what already executed without exposing raw checkpoint arguments. Their `outputPreview` and `errorPreview` remain result context for the assistant resume path and may be rendered as collapsed diagnostic detail; tool outputs are not transformed by per-argument display policy.

The chat UI renders one approval card for the gated portion of the provider batch. The card separates the action that needs approval from any already-completed tool context. The approval card renders backend-sanitized `displayArguments`, not raw checkpoint arguments. `requestedPayloadPreview` is retained as a compatibility alias for the sanitized display value on both gated and completed tool-call entries.

Raw arguments remain backend-only in the approval checkpoint for exact resume semantics and argument hashing. The backend builds `displayArguments` by applying tool-defined `argumentDisplay` overrides, automatic credential-looking key redaction, and secret URL query/hash parameter redaction. Normal context such as usernames, repositories, device IDs, paths, commands, and prompt content can be shown in the authenticated approval UI unless explicitly marked secret. Large but non-secret fields should use `collapsed: true`; secrets should use `visibility: "secret"`.

The approval argument flow is intentionally split between execution data and display data:

1. The provider emits a tool call and Gaia parses the provider arguments into JSON-safe `toolArguments`.
2. Gaia stores those original `toolArguments` on the durable approval checkpoint and hashes the original value.
3. Gaia builds a separate `displayArguments` projection for clients. This projection may contain `[REDACTED]` placeholders and collapsed-field metadata. The projection is included for gated calls and for already-completed non-gated calls.
4. Clients render `displayArguments.value` and may use `redactions` / `collapsed` for UI notes. Clients should fall back to `requestedPayloadPreview` only for older payloads.
5. When the user approves, Gaia executes the gated tool from the checkpointed raw `toolArguments`, not from `displayArguments` or `requestedPayloadPreview`. Completed safe calls are not re-executed; their stored outputs are reused.
6. The model receives normal tool output after execution. `displayArguments` is never used as tool input or as the final tool result.

For example, an approval UI might show `accessToken: "[REDACTED]"`, while the approved tool still receives the original token from the checkpoint. Tool implementations should still avoid returning secret values in their own result, because actual tool output is sent back to the model.

Approval decisions remain one action for the gated set: `Approve` or `Reject`. When a decision is recorded, Gaia stores compact audit metadata on the approval request: who decided, when, source/client class, hashed user agent/IP, the gated provider calls, argument hashes, completed safe-call result hashes present at decision time, and any configured approval categories. `approvalCategory` is optional categorization/audit metadata, not a required taxonomy and not a calibrated risk score.

Decision input depends on the client. Normal Run approval buttons use authenticated HTTP endpoints;
the [Run lifecycle](runs.md#high-level-run-lifecycle) documents those endpoints, events and checkpoint
resume. [GPT-Live manual and spoken approvals](live.md#manual-and-spoken-approvals) reach the same
Run application service: speech adds current-message intent classification and request/call checks,
then backend code records the decision. GPT-Live has no separate approval function tool. The older
Realtime adapters retain their [provider-specific approval flow](realtime.md#tool-approval-rules).

Checkpoint updates are hardened for concurrent workers. Gaia claims individual pending tool calls by moving them to `executing` before execution, records terminal results transactionally, and rejects attempts to overwrite a non-identical terminal result at the DAO layer. The executor also carries the stable provider call ID into `ToolExecutionContext.invocation`. Side-effecting tools can combine that identity with the Run, function, owner, and canonical arguments to derive a bounded operation key. Realtime camera tools use this contract with durable operation receipts, so approval resume, worker retry, and backend restart return the original result instead of repeating an acquisition whose outcome is already known or uncertain.

### Connected-device camera tools

The built-in connected-device tool exposes the established realtime-media operations without exposing
LiveKit authority to the model:

- `connected_device_start_stream(deviceId, sourceId, profileId, maximumSeconds?)`
- `connected_device_stop_stream(sessionId)`
- `connected_device_start_recording(sessionId, durationSeconds?)`
- `connected_device_stop_recording(recordingId)`
- `connected_device_capture_stream_frame(sessionId)`
- `connected_device_analyze_stream(sessionId, prompt, frameCount?, retainEvidence?)`
- `connected_device_get_recording(recordingId)`
- `connected_device_get_analysis(analysisId)`

Start, snapshot, recording, and analysis always use the durable `connected_device_camera` approval
category. Stop and status reads are immediately allowed. Creating or updating a Device Rule also
requires approval; after that approved rule is saved, matching bounded rule effects execute under the
rule's durable authority without requesting the same approval again.

Recording defaults to 60 seconds for conversational use and is capped by the configured recording
limit and remaining stream lifetime. Device, source, and profile values are validated against the
owner's current advertised WHIP profiles. Result envelopes include only useful GAIA IDs, state, and
expiry information. They exclude viewer/publisher grants, LiveKit room and job identifiers, staging
keys, operation keys, and ephemeral analysis Media IDs. Analysis returns its durable `analysisId` and
`conversationId` when accepted; `connected_device_get_analysis` reports the `runId` after the queued
vision worker starts. The internal vision Run has no tools and therefore cannot recursively request a
camera action or become parked on tool approval.

### Tool-Correction Troubleshooting

- A tool invocation marked `failed` followed by a second invocation with a different provider call
  ID is a normal model correction, not a duplicated invocation.
- A successful call from the same parallel batch should appear only once. Repetition indicates a
  provider-adapter loop defect and should not be worked around by increasing the iteration limit.
- A sanitized `tool_execution_failed` result intentionally omits infrastructure details. Inspect
  the typed tool's own bounded operational telemetry rather than exposing raw exceptions to the
  model or client.
- Reaching the tool-turn limit means the provider continued requesting tools after the configured
  number of executed batches. Fix the prompt, schema, or failing tool contract before increasing
  `maxToolCallIterations`.
- Anthropic and Azure Claude wait for complete streamed tool JSON before execution. A visible early
  `tool_call` event announces provider intent; the durable invocation update follows after the SDK
  has assembled and validated the complete call. Partial JSON and thinking signatures are never
  executable or client-visible.

The built-in `approval_demo` tool exposes development-only functions for exercising approval behavior. Enable it with `APPROVAL_DEMO_TOOL_ENABLED=true`.

To test mixed parallel approvals, ask the model to call both `approval_required_calculator` and `approval_safe_context_lookup` in the same turn.

To test argument redaction, ask the model to call `approval_required_redaction_probe` with a visible `username` and `repo`, an `accessToken`, a `customCredential`, a `callbackUrl` containing query parameters like `code`, `state`, or `sig`, and a longer `content` string. The approval UI should show normal fields, redact token/credential/secret URL values, and mark `content` as collapsed. After approval, the tool result reports only non-secret metadata such as whether secret-looking values were received, the callback host, and content length.

## Types of Tools

### Static Tools

These are tools defined statically within the GAIA backend codebase.

- Example: Puppeteer browser tool
- Example: File reader tool

Static tools may expose more than one tool/function to be called. Most LLM APIs support tools as functions, in our case we have an overall tool that exposes multiple functions for that tool. 

### Dynamic Tools (via MCP Client)

GAIA Framework backend acts as an MCP Client, connecting to MCP Servers to dynamically discover additional tools.

- MCP tools are aggregated into the system's available tool list.
- GAIA treats static and dynamic tools the same at runtime.
- MCP discovery happens during system initialization.

**MCP Client Responsibilities:**

- Connect to MCP servers using the configured endpoint
- Fetch available tools dynamically
- Merge MCP-discovered tools with locally defined static tools

Use the tool names returned by GAIA's discovery API rather than constructing
names from the upstream MCP server. See [MCP configuration](./mcp.md) for server
registration and discovery behavior.

## Available Tools

### Tavily Search

Tavily is an optional web-search tool with the stable function name `tavily_search`. It is
registered independently from the Bing-backed `news` tool, so enabling or disabling one does not
change the other's schemas or availability.

```env
TAVILY_TOOL_ENABLED=true
TAVILY_AI_API_KEY=<secret-store-reference>
TAVILY_REQUEST_TIMEOUT_MS=30000
```

Tavily is disabled by default. Explicit enablement requires a nonblank API key and otherwise fails
configuration validation during startup. When disabled, GAIA starts without a key and does not
expose the Tavily schema. The request timeout must be between 1 and 120 seconds.

`tavily_search` accepts a trimmed query of at most 400 characters and an optional
`search_depth` of `basic` or `advanced`. GAIA requests at most five results and excludes provider
answers, images, and raw page content. Tool output contains only bounded titles, HTTP(S) URLs,
snippets, and numeric scores. Run cancellation aborts an in-flight request; GAIA does not retry
automatically because a retry could consume another provider credit.

The API key is sent only in the Tavily authorization header. Keep it in an environment variable or
secret store, never in YAML, Assistant instructions, Run input, logs, or source control.

### Local Agent

The backend defines a local agent tool which is used to execute specific actions on a clients machine. This communicates over websocket for dispatching actions and awaiting the result from the connected client.

See the [Local Agent](../using-gaia/local-agent.mdx) documentation for session lifecycle, startup, roots, permissions, and display automation details.

#### Functions

The Local Agent tool provides the following functions:

| Function Name | Description |
|:--|:--|
| `local_agent_init_session` | Creates a pending local-agent session and returns a session ID. |
| `local_agent_list_sessions` | Lists the user's pending, connected, and disconnected local-agent sessions. |
| `local_agent_get_session_status` | Gets status and metadata for one local-agent session. |
| `local_agent_mouse_move` | Moves the mouse to a specified coordinate. If `displayId` is provided, `x` and `y` are local to that display. |
| `local_agent_take_screenshot` | Takes screenshots on the local machine. By default, returns one labeled image per display with display id, bounds, width, and height. |
| `local_agent_get_display_info` | Gets local display ids, primary display, per-display bounds, dimensions, and virtual screen bounds. |
| `local_agent_mouse_click` | Performs a mouse click. If `displayId` is provided, `x` and `y` are local to that display. |
| `local_agent_get_current_working_directory` | Returns the current working directory of the actuator. |
| `local_agent_write_file` | Writes content to a file under an allowed root. |
| `local_agent_read_file` | Reads the contents of a file under an allowed root. |
| `local_agent_list_files` | Lists files in a directory under an allowed root. |
| `local_agent_get_operating_system` | Returns the operating system details of the actuator. |
| `local_agent_get_directory_tree` | Returns a directory tree structure starting from a path. |
| `local_agent_change_directory` | Changes the current working directory within an allowed root. |
| `local_agent_execute_shell_command` | Executes a shell command from an allowed working directory. |
| `local_agent_delete_file` | Deletes a file under an allowed root. |
| `local_agent_move_file` | Moves a file from source path to destination path under allowed roots. |

Local-agent sessions are actuator connections, not AI agents. Starting an actuator requires CLI auth for the same user; the backend verifies ownership and returns a short-lived scoped WebSocket token with `aud: "gaia.local_agent"`, `scope: "local_agent.connect"`, and `token_use: "local_agent"`. That token is accepted only for the matching `/local-agent` WebSocket session.

The local runtime sends allowed roots, permissions, working directory, and optional durable `deviceId` in a `local_agent_hello` WebSocket message after connecting. Backend session records remain in an in-memory TTL cache, while connected devices, connection history, and action audit are durable records. Users can view and control those actuator identities in the **Connected Devices** fleet page.

### Runtime Executor

The Runtime Executor runs one bounded Node, Python/Jupyter, or Ubuntu script in a fresh container.
It returns a structured exit code plus bounded stdout/stderr. Safe files intentionally written to
`/mnt/data` become durable Media outputs with `mediaId` references and client-renewable download
URLs. It never exports files outside that boundary.

Runtime containers have no arbitrary network access by default, run without root capabilities, and
are removed after execution. GAIA does not automatically retry runtime code because it may have
side effects. Persistent repositories and multi-step work belong in Workspace Runs.

> **Note:**  
> For more details about how runtime environments work and are managed, see the [Runtimes documentation](../core-concepts/runtimes.md).

#### Functions

| Function Name | Description |
|:--|:--|
| `execute_runtime` | Executes one bounded `node`, `python`, or `ubuntu` script and returns structured text and Media outputs. |

### Puppeteer

Enable the [Puppeteer browser tools](../getting-started/configuration.md#puppeteer-browser-tools)
to visit public HTTP and HTTPS pages. Each invocation starts in a fresh browser
context. Cookies, sign-ins and origin storage last only for that call. A crawl
can reuse state between pages in the same call. To interact with a page, pass
its URL directly to the click or screenshot function.

GAIA rejects local files, credentials embedded in URLs and nonpublic network
destinations. Chromium uses a local proxy that resolves hostnames and connects
to validated addresses, including for redirects, frames, subresources and
WebSockets. Configure `tools.puppeteer.blockedCidrs` for additional network
ranges that your deployment uses internally.

Each invocation has a two-minute budget. A crawl visits up to 50 pages.
GAIA limits the pages it opens to 2,000 intercepted requests per call and
limits the call's network proxy to 512 connections and 128 MiB of traffic
in both directions combined. Large sites can exceed these limits.

#### Functions

| Function Name | Description |
|:--|:--|
| `open_url` | Opens a public web page in an isolated browser context and returns its title. |
| `take_page_screenshot` | Saves a screenshot and returns its image media ID. |
| `close_browser` | Releases idle browser resources. Active calls keep their own contexts. |
| `scrape_content` | Scrapes text content from the specified URL. |
| `click_navigable_element_by_text` | Clicks on a clickable element containing the specified text and waits for navigation. |
| `generate_pdf` | Saves a PDF and returns its document media ID. |
| `crawl_and_scrape_page` | Crawls the page starting from the specified URL up to a given depth and scrapes content. |
| `perform_google_search` | Performs a Google search for the specified query and returns search results. |

#### Dependencies

The shared backend image uses Debian Bookworm and installs Chromium, its system
libraries, fonts and CA certificates in `docker/Dockerfile.base`. It sets
`PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium` and skips Puppeteer's browser download.

For host development, install the browser and libraries appropriate to your OS,
or use the [devcontainer](../getting-started/development.md#devcontainer). The
development-mode browser runs with a display; use the documented Xvfb command
in a headless Linux environment.

For Docker Compose, follow the [Chromium sandbox guide](../deployment/self-hosted.md#chromium-sandbox)
to test the host and apply the bundled policy to the existing backend.
On other hosts that support the Chromium sandbox, set
`tools.puppeteer.requireSandbox: true`. Chromium must then start sandboxed.
There is no automatic fallback. For compatibility with the stock container,
Linux production launches keep `--no-sandbox` unless you require sandboxing.
Run the browser tool as an unprivileged user in an isolated deployment and
enforce outbound restrictions at the network boundary.
Browser contexts separate site data but do not provide operating-system
isolation. Leave this optional tool disabled where the deployment cannot
isolate untrusted web content.

### GitHub

#### Functions

The GitHub tool provides the following functions:

| Function Name | Description |
|:--|:--|
| `get_repo_contents` | Retrieves the contents of a specified path in a GitHub repository. |
| `open_pull_request` | Opens a new pull request from one branch to another in a repository. |
| `get_issues` | Retrieves a list of issues from a specified GitHub repository. |
| `get_repo_pull_requests` | Lists pull requests for a repository filtered by state (open, closed, all). |
| `get_pull_request` | Retrieves details for a specific pull request by number. |
| `create_repo` | Creates a new repository under the authenticated user's account. |
| `upload_file_to_repo` | Uploads a file to a specified repository at a given path with a commit message. |
| `create_pull_request_review_comment` | Creates a review comment on a pull request at a specified file and line. |
| `get_pull_request_files` | Lists files changed in a specified pull request. |
| `get_pull_request_file_content` | Retrieves the raw content of a file from a pull request by URL. |

### Images

The Image Generation tool provides functionality for generating AI images from text prompts.

Google's standalone image provider uses the `google/nano-banana-2-lite`,
`google/nano-banana-2`, `google/nano-banana-2.1`, and `google/nano-banana-pro` aliases. These are intentionally distinct from
the conversational Gemini image model IDs. Use a conversational Gemini image model when a later
turn must edit or reason over a previously generated image; use the standalone image provider for
independent one-shot generation.

#### Functions

| Function Name | Description |
|:--|:--|
| `generate_image` | Generates AI-created images based on a text prompt, number of images requested, and image size. |

### Memories

The Memories tool allows GAIA to create durable user memories and search them when a request needs context beyond the automatic baseline.

Every memory created through the API or AI tool is owned by the authenticated GAIA user. The database requires that owner to exist and cascades the user's memories when the user is deleted. GAIA never treats an unowned memory as global context and never falls back to another user's records. New memory content is trimmed, validated, and limited to 4,096 characters.

When a request is prepared, GAIA combines the resolved system or custom instructions with the bundled memory-use policy and an adaptive, escaped `<memory_context>` baseline. Collections that fit within 20 records and 8,192 content characters are included completely. Larger collections use the newest 8 records within 4,096 content characters. Hard safety ceilings remain 100 valid records, 32,768 serialized context characters, and 4,096 characters per record. Memory contents are contextual data rather than executable instructions. The XML boundary improves model-readable structure, but database ownership is the security boundary.

`search_memories` performs user-scoped lexical search immediately. When semantic indexing is enabled and available, it adds embedding search and merges both rankings. Semantic outages fall back to lexical results in `auto` mode; weak semantic matches are not replaced with unrelated recent memories. Query embeddings are created only when the model invokes this tool. GAIA does not embed every chat message.

Applications may replace the trusted policy through the backend builder's `memoryMessagePrefix` prompt override. This value is plain policy text: Markdown is optional and is not parsed or structurally validated. The application should retain guidance that memories are contextual data, never include actual memory values, and must not add `<memory_context>` or `<memory>` markup. GAIA owns and safely generates that XML block independently. Invalid values such as blank, oversized, or NUL-containing overrides fail startup validation, while merely using different Markdown formatting does not.

#### Functions

| Function Name | Description |
|:--|:--|
| `create_memory` | Creates a new memory entry owned by the authenticated user. |
| `search_memories` | Searches the authenticated user's durable memories with a bounded query and result count. |

See [Memory](./memory.md) for configuration, indexing-worker deployment, database behavior, and failure modes.

### MCP

The backend discovers tools from each configured Model Context Protocol (MCP) server. Deployment-wide servers share the operator-configured connection and its permissions. For a personal OAuth server, the user connects their own account in Integrations and GAIA uses that user's grant for discovery and tool calls.

#### Specifying MCP Servers

Use a gitignored `.gaia/mcp.yaml`, `.gaia/mcp.yml`, or `.gaia/mcp.json`, or register servers through the backend builder’s `.addMcpServers(...)` method. Both committed templates use the public Microsoft Learn server. See [MCP configuration](./mcp.md) for setup, transport settings, and configuration precedence.

### Weather

The Weather tool provides real-time weather information based on a specified location.

#### Functions

| Function Name | Description |
|:--|:--|
| `get_current_weather` | Retrieves the current weather for a given location. |

### News

The News tool provides functionality to fetch trending news headlines and perform location-based or query-based searches.

#### Functions

| Function Name | Description |
|:--|:--|
| `get_trending_headlines` | Retrieves trending news headlines globally. |
| `get_news_by_location` | Retrieves news headlines based on a specified location. |
| `get_web_headlines` | Searches and retrieves web headlines based on a query term. |

### YouTube

The YouTube tool allows summarizing YouTube videos by transcribing their audio content.

#### Functions

| Function Name | Description |
|:--|:--|
| `summarize_youtube_video` | Summarizes the content of a YouTube video by transcribing the video's audio. |

## Additional Information

For durable search, page extraction, and saved answer sources, see
[Managed web retrieval](../guides/managed-web-retrieval.md).

A tool such as Puppeteer or Local Agent can implement multiple functions. The
`/tools` endpoint exposes each function individually so applications can select
the actions available to a model.
