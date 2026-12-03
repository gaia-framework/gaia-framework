import type { LLMInfo } from "../LLMInfo";
import type { BaseModelInfo } from "../../catalog";

export interface GetModelsResponse<TModel extends BaseModelInfo = LLMInfo> {
  models: TModel[];
  defaultModel: string;
}
