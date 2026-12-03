import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { CreatePromptParams, Prompt, UpdatePromptParams } from "@gaia-framework/browser-sdk";

export class PromptsService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  async listPrompts(): Promise<Prompt[]> {
    return await this.client.prompts.getPrompts();
  }

  async getPrompt(id: string): Promise<Prompt> {
    return await this.client.prompts.getPrompt(id);
  }

  async createPrompt(prompt: CreatePromptParams): Promise<Prompt> {
    return await this.client.prompts.createPrompt(prompt);
  }

  async updatePrompt(id: string, updates: UpdatePromptParams): Promise<Prompt> {
    return await this.client.prompts.updatePrompt(id, updates);
  }

  async deletePrompt(id: string): Promise<void> {
    await this.client.prompts.deletePrompt(id);
  }
}
