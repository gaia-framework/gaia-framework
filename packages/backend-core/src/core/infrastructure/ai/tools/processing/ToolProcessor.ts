import { inject, injectable } from "inversify";
import { LLMTool } from "../../../../domain/models/tools/LLMTool.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import CoreTypes from "../../../di/types.js";
import { ToolReference } from "../../../../domain/models/tools/ToolReference.js";

/**
 * The ToolProcessor class is responsible for converting tools into the internal LLMTool format
 * and retrieving schemas for the provided tools or all schemas if no tools are provided.
 */
@injectable()
export class ToolProcessor {
  constructor(@inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry) {}

  /**
   * Converts the passed tools into the internal ITool format using the schema.
   */
  public toTools(tools?: readonly ToolReference[] | null): LLMTool[] {
    return this.getSchemasForTools(tools).map((schema: FunctionToolSchema) => ({
      type: 'function',
      function: schema,
    }));
  }

  /**
   * Retrieves schemas for the provided tools or all schFChatCemas if no tools are provided.
   */
  public getSchemasForTools(tools?: readonly ToolReference[] | null): FunctionToolSchema[] {
    let schemas: FunctionToolSchema[];
    if (tools) {
      const toolNames: string[] = tools.map((t: ToolReference) => t.name);
      schemas = this.toolRegistry.getSchemasForReferences(toolNames);
    } else {
      schemas = this.toolRegistry.getAllSchemas();
    }

    return schemas.map(normalizeFunctionToolSchema);
  }
}

function normalizeFunctionToolSchema(
  schema: FunctionToolSchema,
): FunctionToolSchema {
  if (schema.parameters && Object.keys(schema.parameters).length > 0) {
    return schema;
  }

  return {
    ...schema,
    parameters: {
      type: "object",
      properties: {},
    },
  };
}
