import type { FunctionDeclaration, Tool } from "@google/genai";
import type { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import type { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import type { FunctionToolSchema } from '../../../../../../domain/models/tools/schemas/FunctionToolSchema.js';

export function toGoogleFunctionDeclaration(schema: FunctionToolSchema): FunctionDeclaration & { name: string } {
  return { name: schema.name, description: schema.description, parametersJsonSchema: schema.parameters ?? { type: 'object', properties: {} } };
}

export function buildGoogleFunctionTools(
  toolProcessor: ToolProcessor,
  tools?: readonly ToolReference[] | null,
): Tool[] | undefined {
  const declarations = toolProcessor.getSchemasForTools(tools).map(toGoogleFunctionDeclaration);

  return declarations.length > 0
    ? [{ functionDeclarations: declarations }]
    : undefined;
}
