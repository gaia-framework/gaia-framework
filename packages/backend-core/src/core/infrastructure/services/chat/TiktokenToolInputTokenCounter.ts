import { inject, injectable } from "inversify";
import { encoding_for_model, type Tiktoken } from "tiktoken";
import type { ToolInputTokenCounter } from "../../../domain/ports/ai/llm/ToolInputTokenCounter.js";
import type { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import { ToolProcessor } from "../../ai/tools/processing/ToolProcessor.js";
import CoreTypes from "../../di/types.js";

const TOOL_PROTOCOL_OVERHEAD_TOKENS = 8;

@injectable()
export class TiktokenToolInputTokenCounter implements ToolInputTokenCounter {
  private readonly encoder: Tiktoken = encoding_for_model("gpt-4o");

  constructor(
    @inject(CoreTypes.ToolProcessor)
    private readonly toolProcessor: ToolProcessor,
  ) {}

  countInputTokens(tools?: ToolReference[] | null): number {
    const schemas = this.toolProcessor.getSchemasForTools(tools);
    if (schemas.length === 0) {
      return 0;
    }

    const providerNeutralTools = schemas.map((schema) => ({
      type: "function",
      name: schema.name,
      description: schema.description,
      parameters: schema.parameters,
      strict: false,
    }));

    return this.encoder.encode_ordinary(JSON.stringify(providerNeutralTools)).length
      + (schemas.length * TOOL_PROTOCOL_OVERHEAD_TOKENS);
  }
}
