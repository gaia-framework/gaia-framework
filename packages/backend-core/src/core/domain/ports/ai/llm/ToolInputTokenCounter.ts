import type { ToolReference } from "../../../models/tools/ToolReference.js";

export interface ToolInputTokenCounter {
  countInputTokens(tools?: ToolReference[] | null): number;
}
