import type { GenerateContentResponse, GoogleGenAI } from "@google/genai";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { ImageGenerationModelInfo } from "../../../../domain/models/images/ImageGenerationModelInfo.js";
import {
  GenerateImageParams,
  ImageGenerationProvider,
} from "../../../../domain/ports/ai/images/ImageGenerationProvider.js";
import { googleImageConnection } from "./GoogleImageConnection.js";
import { classifyAIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { nanoBanana3Input, nanoBanana3Capabilities, requestNanoBanana3Image, requestNanoBanana3Source } from "./NanoBanana3.js";
import CoreTypes from "../../../di/types.js";
import { createGoogleGenAiClient } from "../../google/GoogleGenAiConnection.js";

interface GoogleImageModel {
  readonly id: string;
  readonly providerModel: string;
  readonly displayName: string;
  readonly vertexLocations: readonly string[];
}

const GOOGLE_IMAGE_MODELS: readonly GoogleImageModel[] = [
  {
    id: "nano-banana-2-lite",
    providerModel: "gemini-3.1-flash-lite-image",
    displayName: "Nano Banana 2 Lite",
    vertexLocations: ["global"],
  },
  {
    id: "nano-banana-2",
    providerModel: "gemini-3.1-flash-image",
    displayName: "Nano Banana 2",
    vertexLocations: ["global", "us", "eu"],
  },
  {
    id: "nano-banana-2.1",
    providerModel: "gemini-nano-banana-2.1",
    displayName: "Nano Banana 2.1",
    vertexLocations: ["global"],
  },
  {
    id: "nano-banana-3",
    providerModel: "gemini-nano-banana-3",
    displayName: "Nano Banana 3",
    vertexLocations: ["global"],
  },
  {
    id: "nano-banana-pro",
    providerModel: "gemini-3-pro-image",
    displayName: "Nano Banana Pro",
    vertexLocations: ["global"],
  },
];

const DEFAULT_GOOGLE_IMAGE_MODEL = "nano-banana-2";

const IMAGE_SIZE_CONFIG = {
  "1024x1024": { aspectRatio: "1:1", imageSize: "1K" },
  "1536x1024": { aspectRatio: "3:2", imageSize: "1K" },
  "1024x1536": { aspectRatio: "2:3", imageSize: "1K" },
} as const;

@injectable()
export class GoogleAIImageGenerationProvider implements ImageGenerationProvider {
  private readonly ai: GoogleGenAI;
  private readonly sourceEditingEnabled: boolean;
  private readonly availableModels: readonly GoogleImageModel[];

  constructor(
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    readonly id: "google" | "vertex" = "google",
  ) {
    this.sourceEditingEnabled = configService.getOptionalBoolean?.('ai.images.editing.enabled') === true;
    const connection = googleImageConnection(configService, id);
    this.availableModels = connection.kind === 'vertex'
      ? GOOGLE_IMAGE_MODELS.filter(model => model.vertexLocations.includes(connection.location))
      : GOOGLE_IMAGE_MODELS;
    this.ai = createGoogleGenAiClient(connection);
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    params.abortSignal?.throwIfAborted();
    const selected = params.model ?? this.id + "/" + DEFAULT_GOOGLE_IMAGE_MODEL;
    const model = this.availableModels.find(candidate => this.id + "/" + candidate.id === selected || candidate.providerModel === selected);
    if (!model) throw new Error("Unsupported Google image generation model.");
    const imageCount = resolveImageCount(params.numberOfImages ?? 1);
    if (model.id === "nano-banana-3") {
      // Each Interactions request is a separately billed image on the same project quota.
      const images: string[] = [];
      for (let index = 0; index < imageCount; index++) {
        const image = await requestNanoBanana3Image(this.ai, params);
        images.push(`data:${image.mimeType};base64,${image.data}`);
      }
      return images;
    }
    const imageConfig = resolveImageSize(params.size ?? "1024x1024");

    const responses = await Promise.all(Array.from({ length: imageCount }, () => (
      this.ai.models.generateContent({
        model: model.providerModel,
        contents: [{ role: "user", parts: [{ text: params.prompt }] }],
        config: {
          automaticContinuation: false,
          responseModalities: ["IMAGE"],
          imageConfig,
          ...(params.abortSignal && { abortSignal: params.abortSignal }),
        },
      })
    )));

    return responses.map(extractGeneratedImage);
  }

  async generateFromSource(params: GenerateImageParams, source: import('../../../../domain/ports/ai/images/ImageEditingProvider.js').ImageEditBytes) {
    if (!this.availableModels.some(model => model.id === 'nano-banana-3' && params.model === this.id + '/' + model.id)) {
      throw new Error('The selected model does not support source operations.');
    }
    return requestNanoBanana3Source(this.ai, params, source);
  }

  async createLayerDocument(source: import('../../../../domain/ports/ai/images/ImageEditingProvider.js').ImageEditBytes, signal: AbortSignal) {
    const imageConfig: { task: 'svg_layering'; image_size?: string } = { task: 'svg_layering' };
    const response = await this.ai.interactions.create({
      model: 'gemini-nano-banana-3',
      store: false,
      input: [nanoBanana3Input(source), { type: 'text', text: 'Return one complete layered SVG of the supplied image. Preserve its layout, colors, objects and existing lettering. When a visible light source casts a glow, keep the glow independently movable in a named group, separate from the lamp and background. Use real SVG text for lettering and separately named groups for movable elements. Use inline presentation attributes, local fonts, embedded raster assets and no external resources.' }],
      generation_config: { image_config: imageConfig },
      response_format: { type: 'image' },
      response_modalities: ['text', 'image'],
    }, { signal, timeout: 300_000, maxRetries: 0 }).catch(error => { throw classifyAIExecutionFailure(error); });

    for (const step of response.steps) {
      if (response.status !== 'completed' || step.type !== 'model_output') continue;
      const part = step.content?.find(item => item.type === 'image' && item.mime_type === 'image/svg+xml');
      if (part?.type === 'image' && part.data && part.data.length <= 24 * 1024 ** 2) {
        return Buffer.from(part.data, 'base64').toString('utf8');
      }
    }
    throw new Error('Nano Banana 3 did not return a usable layered document.');
  }

  getModels(): ImageGenerationModelInfo[] {
    return this.availableModels.map(model => ({
      id: this.id + "/" + model.id,
      providerModel: model.providerModel,
      displayName: model.displayName,
      provider: this.id === "google" ? "Google AI" : "Vertex AI",
      type: "image",
      ...(model.id === "nano-banana-3" && {
        capabilities: {
          ...nanoBanana3Capabilities,
          supportsLayerEditor: this.sourceEditingEnabled || undefined,
          sourceOperations: this.sourceEditingEnabled ? nanoBanana3Capabilities.sourceOperations : undefined,
        },
      }),
    }));
  }
}

function resolveImageCount(numberOfImages: number): number {
  if (!Number.isInteger(numberOfImages) || numberOfImages < 1 || numberOfImages > 4) {
    throw new Error("Google image generation supports between one and four images.");
  }
  return numberOfImages;
}

function resolveImageSize(size: string): { aspectRatio: string; imageSize: string } {
  const resolved = IMAGE_SIZE_CONFIG[size as keyof typeof IMAGE_SIZE_CONFIG];
  if (!resolved) {
    throw new Error("Unsupported Google image generation size.");
  }
  return resolved;
}

function extractGeneratedImage(response: GenerateContentResponse): string {
  const image = response.candidates?.[0]?.content?.parts?.find(part => !part.thought && part.inlineData?.data && (!part.inlineData.mimeType || part.inlineData.mimeType.startsWith("image/")))?.inlineData;
  if (!image?.data) {
    throw new Error("Google image generation completed without an image.");
  }
  return `data:${image.mimeType ?? "image/png"};base64,${image.data}`;
}
