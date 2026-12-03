import { FunctionToolSchema } from "./schemas/FunctionToolSchema.js";

export interface SupportedTool {
  id: string;
  description: string;
  provider: string;
  functions: FunctionToolSchema[];
}