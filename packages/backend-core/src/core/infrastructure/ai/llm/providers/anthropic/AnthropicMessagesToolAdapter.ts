import type Anthropic from "@anthropic-ai/sdk";
import type { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import type { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";

export function buildAnthropicMessagesTools(
  toolProcessor: ToolProcessor,
  tools?: readonly ToolReference[] | null,
): Anthropic.Messages.Tool[] {
  return toolProcessor.getSchemasForTools(tools).map((schema) => ({
    name: schema.name,
    description: schema.description,
    input_schema: toAnthropicInputSchema(schema.parameters),
  }));
}

function toAnthropicInputSchema(
  parameters: ReturnType<ToolProcessor["getSchemasForTools"]>[number]["parameters"],
): Anthropic.Messages.Tool.InputSchema {
  if (!parameters || !("type" in parameters) || parameters.type !== "object") {
    return {
      type: "object",
      properties: {},
    };
  }

  return {
    ...parameters,
    type: "object",
  };
}
