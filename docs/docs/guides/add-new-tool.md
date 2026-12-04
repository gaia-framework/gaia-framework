---
sidebar_position: 2
---

# How to Add a New Tool

Use `ToolSpec` for new application-owned tools. A function spec keeps the provider-facing JSON
schema, server handler, approval policy, and safe argument-display policy together:

```ts
import {
  createGaiaBackend,
  defineFunctionToolSchemas,
  type ToolSpec,
} from "@gaia-framework/backend-core";

const schemas = defineFunctionToolSchemas({
  send_email: {
    name: "send_email",
    description: "Send an email message.",
    parameters: {
      type: "object",
      properties: {
        recipient: { type: "string" },
        body: { type: "string" },
      },
      required: ["recipient", "body"],
    },
  },
});

export const acmeTool: ToolSpec = {
  id: "acme",
  description: "Acme operations",
  functions: [{
    schema: schemas.send_email,
    approval: {
      mode: "always",
      approvalCategory: "external_action",
      summary: "Send this email",
    },
    argumentDisplay: {
      fields: {
        body: { collapsed: true, label: "Message body" },
      },
    },
    handler: async (args, userId, conversationId, context) => {
      return sendEmail(args, { userId, conversationId, signal: context?.abortSignal });
    },
  }],
};
```

Register one tool or a list through the builder:

```ts
const backend = createGaiaBackend().addTool(acmeTool);
await backend.start();
```

## Tools from a package

A package can export a factory returning `ToolSpec[]`. The application installs the
package, creates its authenticated client and registers the returned tools explicitly:

```ts
import { startGaiaBackend } from "@gaia-framework/backend-core";
import { createTools } from "@acme/gaia-tools";

await startGaiaBackend({ tools: createTools({ client }) });
```

Here `client` is an application-owned service adapter. Keep credentials and resource
authorization in that adapter; model arguments supply only domain inputs. Factories
can also accept options such as endpoint configuration, but should not read global
credentials or open connections when the package is imported.

Export compiled JavaScript and declarations through the package's `exports`, declare
`backend-core` as a peer dependency, and use its public types. Tool packages use the
same schemas, handlers, approval policies and enablement configuration as local tools;
there is no additional manifest or automatic discovery. Unless a tool supplies an
`isEnabled` override, enable its ID under `tools.capabilities.<id>.enabled`.

See the packable
[`examples/tool-package`](https://github.com/gaia-framework/gaia-framework/tree/main/examples/tool-package)
and its consumer in `examples/backend-app-starter`. For packages that also compose
providers or routes, see [Framework plugins](../core-concepts/plugins.md).

## Contribute a built-in tool

If your tool would serve many installations, propose it for `@gaia-framework/backend-core`. For a substantial addition, discuss the use case in a feature request before implementing it. Submit the PR against `develop` with tests and a Changeset for the backend package. [Contributor guide](https://github.com/gaia-framework/gaia-framework/blob/main/CONTRIBUTING.md#before-you-start)

The built-in weather tool is one example. Its `WeatherTool` class defines the functions, the backend registers it under `CoreTypes.ToolSymbol`, and operators enable `tools.capabilities.weather.enabled` in their backend configuration. [Weather implementation](https://github.com/gaia-framework/gaia-framework/tree/main/packages/backend-core/src/core/infrastructure/ai/tools/implementations/weather) · [Tool registrations](https://github.com/gaia-framework/gaia-framework/blob/main/packages/backend-core/src/core/infrastructure/di/index.ts) · [Stock configuration](https://github.com/gaia-framework/gaia-framework/blob/main/apps/backend/config.yaml)

## Approval Policy

`approval.mode: "always"` gates the function every time. The model can propose the call, but GAIA
does not invoke the handler until the authenticated user approves the exact provider call ID, tool
name, and canonical argument hash. `mode: "allow"` is explicit safe execution and is also the
default for existing tools without a policy.

Configuration overrides code-defined policy and is useful when an operator needs a stricter local
rule without rebuilding an extension:

```yaml
toolApprovals:
  functions:
    send_email:
      mode: always
      approvalCategory: external_action
      summary: Send this email
```

A custom tool does not need provider-specific approval code. When selected with OpenAI or Azure,
Anthropic or Azure Claude, Google, or an approval-aware Chat Completions provider, the built-in
provider adapter pauses and resumes through the normal GAIA approval card and Run checkpoint.

If the selected provider cannot durably resume approvals, GAIA rejects the Run before sending the
gated function schema to that provider. It never silently executes the function or drops the
approval policy. An external provider that needs tool approvals must use the scoped factory in
[How to Add a New LLM Provider](./add-llm-provider.md#durable-tool-approvals-for-external-providers).

## Handler Authority

The handler receives trusted server context separately from model arguments. Do not put user IDs,
Run IDs, credentials, or authorization decisions in the function schema. Validate domain inputs in
the handler or application service and use the supplied cancellation signal for outbound work.

Tool-returned values such as `{ error: ... }` remain ordinary successful tool outputs. Throw a
typed `ToolExecutionFailure` only when GAIA should tell the model that execution itself failed.
Unknown thrown failures are sanitized, non-retryable, and treated as an unknown outcome because a
side effect may already have occurred.

Known application failures receive fixed public explanations for invalid input, missing resources,
permissions, service availability and usage limits. Device availability failures can explain a
recognized missing driver without forwarding free-form device diagnostics. An `AppError` with
`expose: false` remains masked. Raw exception messages, details, causes and stacks are never copied
into these model-visible failures; adding a new error code does not make its message public.

Provider retryability does not establish that an entire tool can be repeated safely. These mapped
failures retain an unknown outcome and do not authorize automatic replay. Use `ToolExecutionFailure`
only with a deliberately public message and an outcome/retry policy that the handler can prove.
Cancellation and voice suspension remain control flow rather than ordinary failed tool results.

Do not implement automatic provider retries around a side-effecting handler. A model may issue a
corrected call with a new provider call ID; that call passes through authorization and persistence
again. A tool may perform a bounded transport retry only when it can prove the operation is
idempotent.

## Approval Display

`argumentDisplay` controls only the authenticated UI projection. It never changes the raw arguments
used for hashing or execution. Mark credentials and secrets with `visibility: "secret"`; mark long
but non-secret values `collapsed: true`. GAIA also redacts common credential-shaped keys and secret
URL parameters.

Avoid returning credentials or private provider payloads from a handler. Actual tool output is sent
back to the model, while display policy applies only to input arguments.

## Validation Checklist

- test schema validation and disabled/unselected behavior
- test that configuration policy overrides the function policy
- test approval, rejection, cancellation, and restart resume
- test mixed safe and gated parallel calls without duplicate execution
- test secret argument display and sanitized thrown failures
- confirm logs and canonical Messages contain no credentials or provider continuation

The runnable custom-tool and external-provider flow is in
`examples/external-provider-approval`.
