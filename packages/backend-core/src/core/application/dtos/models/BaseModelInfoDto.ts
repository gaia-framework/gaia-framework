import { ModelType } from "../../../domain/models/models/BaseModelInfo.js";

export interface BaseModelInfoDto {
  id: string;
  providerModel: string;
  displayName: string;
  provider: string;
  type: ModelType;
}