import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type { Assistant, ToolReference, UpdateAssistantParams } from "@gaia-framework/browser-sdk";

export class AssistantService {
  constructor(private readonly client: GaiaFrameworkClient) { }

  async getAssistants() {
    return this.client.assistants.getAssistants();
  }

  async createAssistant(
    name: string,
    description: string,
    model: string,
    instructions: string,
    tools?: string[],
    delegation?: DelegationSettings,
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ): Promise<Assistant> {
    const toolRefs: ToolReference[] | undefined = tools?.map(t => ({ name: t }));
    return this.client.assistants.createAssistant({
      name,
      description,
      model,
      instructions,
      tools: toolRefs,
      ...(voiceDelegationMode && { voiceDelegationMode }),
      ...(delegation ? { delegation } : {}),
    });
  }

  async deleteAssistant(id: string) {
    return this.client.assistants.deleteAssistant(id);
  }

  async updateAssistant(id: string, updates: UpdateAssistantParams) {
    return this.client.assistants.updateAssistant(id, updates);
  }

  async getAssistant(id: string): Promise<Assistant> {
    return this.client.assistants.getAssistant(id);
  }

  async getAssistantById(id: string) {
    try {
      return await this.getAssistant(id);
    } catch {
      const assistants = await this.client.assistants.getAssistants();
      return assistants.assistants.find(a => a.id === id);
    }
  }
}
