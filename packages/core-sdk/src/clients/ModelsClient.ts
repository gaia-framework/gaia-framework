import { Transport } from '../transport';
import { RequestOptions } from '../types';
import type { GetModelsResponse } from '../models/llms/responses/ModelsResponses';
import type { BaseModelInfo, ModelType } from '../models/catalog';
import type { LLMInfo } from '../models/llms';
import type { SpeechToTextModelInfo, TextToSpeechModelInfo } from '../models/speech';
import type { ImageGenerationModelInfo } from '../models/images';
import type { MusicGenerationModelInfo } from '../models/music';
import type { VideoGenerationModelInfo } from '../models/videos';

export class ModelsClient {
  constructor(private readonly transport: Transport) {}

  async getModels(type?: 'llm', options?: RequestOptions): Promise<GetModelsResponse<LLMInfo>>;
  async getModels(
    type: 'speech_to_text',
    options?: RequestOptions,
  ): Promise<GetModelsResponse<SpeechToTextModelInfo>>;
  async getModels(
    type: 'text_to_speech',
    options?: RequestOptions,
  ): Promise<GetModelsResponse<TextToSpeechModelInfo>>;
  async getModels(
    type: 'image',
    options?: RequestOptions,
  ): Promise<GetModelsResponse<ImageGenerationModelInfo>>;
  async getModels(
    type: 'music',
    options?: RequestOptions,
  ): Promise<GetModelsResponse<MusicGenerationModelInfo>>;
  async getModels(
    type: 'video',
    options?: RequestOptions,
  ): Promise<GetModelsResponse<VideoGenerationModelInfo>>;
  async getModels(
    type: Exclude<ModelType, 'llm' | 'speech_to_text' | 'text_to_speech'>,
    options?: RequestOptions,
  ): Promise<GetModelsResponse<BaseModelInfo>>;
  async getModels(
    type?: ModelType,
    options?: RequestOptions,
  ): Promise<GetModelsResponse<BaseModelInfo>> {
    const modelType = type ? `?type=${type}` : '?type=llm';
    const headers = { ...options?.headers };
    if ((!type || type === 'llm') && !Object.keys(headers).some(key => key.toLowerCase() === 'accept')) {
      headers.Accept = 'application/vnd.gaia.model-catalog+json, application/json;q=0.9';
    }
    const response = await this.transport.request(
      `/models${modelType}`,
      {
        method: 'GET',
        signal: options?.signal,
        headers,
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to get models: ${response.status} ${response.statusText}`);
    }

    return response.json() as Promise<GetModelsResponse<BaseModelInfo>>;
  }
}
