---
title: Tool approval status
---

# Tool approval status

## Live request clarification and approval

[Current request context](../core-concepts/live.md#conversational-intake-and-request-context) clarifies incomplete new requests without creating pending tasks.
Answering one records evidence for semantic review; it does not approve a tool. Existing Run context
holds also retain their separate authenticated answer route. An answer to either question cannot
clear a pending approval requirement. Changed arguments need a new approval request. UI and voice
decisions continue through the same authoritative approval service; acknowledgment before that
service confirms the decision must describe receipt only. The [qualification checklist](live/live-voice-operations.md#qualification-checklist)
includes changed-argument and simultaneous UI/voice execution checks.

Asking for the approval question to be repeated is not an ambiguous task change. Current semantic
review identifies an `approval_readback` clarification against the current approval request, repeats
the necessary detail, and creates no task-context hold. An actual ambiguous change uses `task_change`
and retains its hold until separately resolved. Neither readback nor approval clears another hold.

## Provider support

When a model offers GAIA tools, the backend applies the tool's configured approval policy. It stores the proposed arguments and the call ID before waiting for a decision. After a worker restart, approving the pending request executes the approved call; rejecting it skips execution. The adapter passes that outcome back to the model using the original call ID. Text-only routes can complete ordinary Runs and reject explicit tool selections.

Rejecting a card skips that specific call. The model receives the rejection. On the shared Chat Completions path, GAIA also withholds the declined function for the rest of that Run, including after a worker restart or a later approval. Other selected functions remain available, and a later user Run can select the declined function again. If it proposes another gated call, that proposal needs a fresh approval before the handler can run.

Cohere Command and tool-enabled Cloudflare routes use the same approval card as the other chat providers. See [LLM providers](../core-concepts/llms.md) for the Cloudflare model routes and [adding a provider](../guides/add-llm-provider.md#durable-tool-approvals-for-external-providers) for application extensions.

## Contract

The existing `message.tool_invocation.updated` event and status enum remain unchanged.
Approved gated executions display Needs approval, Approved, Running, then Completed
or Failed. Rejected decisions display Rejected. Ungated execution is unchanged.
Status replay never authorizes, claims, or executes a tool. Stable invocation IDs
preserve the original row, ordering, expanded details, arguments, and Media results.

An HTTP acknowledgment and reconnecting to a Run are separate operations. After an
acknowledgment, recovery failure offers recovery, not another decision. An uncertain
submission must recover authoritative state before an explicit retry is permitted.
Navigation, logout, later approvals, and unrelated Runs must not reuse stale callbacks.
An acknowledged decision removes the full approval form and its layout slot. The
original compact tool row carries progress; a failed recovery uses a small recovery
notice, not a disabled approval form. Resolving one request preserves the next request.
