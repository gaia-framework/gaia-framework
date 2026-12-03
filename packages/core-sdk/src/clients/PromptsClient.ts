import { CreatePromptParams, Prompt, UpdatePromptParams } from "../models/prompts/Prompt";
import { Transport } from "../transport";
import { RequestOptions } from "../types";

export class PromptsClient {
  constructor(private readonly transport: Transport) { }

  async getPrompts(options?: RequestOptions): Promise<Prompt[]> {
    const response = await this.transport.request(`/prompts`, {
      method: 'GET'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get prompts: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return data.prompts || [];
  }

  async getPrompt(promptId: string, options?: RequestOptions): Promise<Prompt> {
    const response = await this.transport.request(`/prompts/${promptId}`, {
      method: 'GET'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to get prompt: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return data.prompt;
  }

  async createPrompt(prompt: CreatePromptParams, options?: RequestOptions): Promise<Prompt> {
    const response = await this.transport.request(`/prompts`, {
      method: 'POST',
      body: JSON.stringify(prompt),
      headers: {
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to create prompt: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return data.prompt;
  }

  async updatePrompt(
    promptId: string,
    updates: UpdatePromptParams,
    options?: RequestOptions
  ): Promise<Prompt> {
    const response = await this.transport.request(`/prompts/${promptId}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
      headers: {
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to update prompt: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return data.prompt;
  }

  async deletePrompt(promptId: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(`/prompts/${promptId}`, {
      method: 'DELETE'
    }, options?.token);

    if (!response.ok) {
      throw new Error(`Failed to delete prompt: ${response.status} ${response.statusText}`);
    }
  }
}
