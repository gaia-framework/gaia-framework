import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const integrationsToolSchemas = defineFunctionToolSchemas({
  set_primary_integration_account: {
    name: "set_primary_integration_account",
    description: "Set the primary integration account for a provider for the user. This action should only be performed when the user explicitly requests it or after confirming the user's intent.",
    parameters: {
      type: "object",
      properties: {
        provider: { type: "string", description: "The integration provider (e.g., 'github', 'spotify', 'x')." },
        accountId: { type: "string", description: "The account ID to set as primary." },
        service: {
          type: "string",
          enum: ["gmail", "drive", "calendar", "outlook", "onedrive"],
          description: "Required for Google or Microsoft: choose the service whose default changes. Other services remain unchanged."
        }
      },
      required: ["provider", "accountId"]
    }
  },
  list_integrations: {
    name: "list_integrations",
    description: "List all integration accounts for a provider for the user.",
    parameters: {
      type: "object",
      properties: {
        provider: { type: "string", description: "The integration provider (e.g., 'github', 'spotify', 'x')." }
      },
      required: ["provider"]
    }
  },
  remove_integration: {
    name: "remove_integration",
    description: "Remove an integration account for the user. Before disconnecting Google, explain that revocation may also disconnect other Google clients in the same project. Disabling Gmail or Drive locally in Integrations preserves the Google grant.",
    parameters: {
      type: "object",
      properties: {
        provider: { type: "string", description: "The integration provider (e.g., 'github', 'spotify', 'x')." },
        accountId: { type: "string", description: "The account ID to remove." }
      },
      required: ["provider", "accountId"]
    }
  },
});
