import {
  defineFunctionToolSchemas,
  type ToolSpec,
} from "@gaia-framework/backend-core";

const schemas = defineFunctionToolSchemas({
  approval_safe_context_lookup: {
    name: "approval_safe_context_lookup",
    description: "Return deterministic, read-only context.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
      },
      required: ["query"],
    },
  },
  approval_required_send_message: {
    name: "approval_required_send_message",
    description: "Send a demonstration message after explicit user approval.",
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

export const tools: ToolSpec[] = [{
  id: "external-approval-example",
  description: "Deterministic safe and approval-gated example tools.",
  isEnabled: true,
  functions: [{
    schema: schemas.approval_safe_context_lookup,
    approval: { mode: "allow" },
    handler: async ({ query }: { query: string }) => ({ query, status: "available" }),
  }, {
    schema: schemas.approval_required_send_message,
    approval: {
      mode: "always",
      approvalCategory: "external_action",
      summary: "Send this demonstration message",
    },
    argumentDisplay: {
      fields: {
        body: { collapsed: true, label: "Message body" },
      },
    },
    handler: async ({ recipient }: { recipient: string; body: string }) => ({
      delivered: true,
      recipient,
    }),
  }],
}];
