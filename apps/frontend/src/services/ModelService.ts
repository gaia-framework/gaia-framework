import {
  GaiaFrameworkClient,
  type GetModelsResponse,
  type LLMInfo,
} from "@gaia-framework/browser-sdk";

export class ModelService {
  constructor(private readonly client: GaiaFrameworkClient) {
  }

  async fetchModelCatalog(): Promise<GetModelsResponse> {
    return this.client.models.getModels('llm');
  }

  async fetchModels(): Promise<LLMInfo[]> {
    return (await this.fetchModelCatalog()).models;
  }

  async fetchSpeechModels() {
    return (await this.client.models.getModels('text_to_speech')).models;
  }
}
