import type { GenerateContentResponse, GoogleGenAI } from "@google/genai";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { ImageGenerationModelInfo } from "../../../../domain/models/images/ImageGenerationModelInfo.js";
import {
  GenerateImageParams,
  ImageGenerationProvider,
} from "../../../../domain/ports/ai/images/ImageGenerationProvider.js";
import CoreTypes from "../../../di/types.js";
import { createGoogleGenAiClient, googleGenAiConnection } from "../../google/GoogleGenAiConnection.js";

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
  private readonly availableModels: readonly GoogleImageModel[];

  constructor(
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    readonly id: "google" | "vertex" = "google",
  ) {
    const connection = id === "vertex"
      ? googleGenAiConnection(configService, id)
      : { kind: "developer" as const, apiKey: configService.getString("ai.images.providers.google.apiKey") };
    if (connection.kind === "vertex") {
      const location = configService.getOptionalString("ai.images.providers.vertex.location")?.trim() || connection.location;
      this.availableModels = GOOGLE_IMAGE_MODELS.filter(model => model.vertexLocations.includes(location));
      this.ai = createGoogleGenAiClient({ ...connection, location });
    } else {
      this.availableModels = GOOGLE_IMAGE_MODELS;
      this.ai = createGoogleGenAiClient(connection);
    }
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    params.abortSignal?.throwIfAborted();
    const selected = params.model ?? this.id + "/" + DEFAULT_GOOGLE_IMAGE_MODEL;
    const model = this.availableModels.find(candidate => this.id + "/" + candidate.id === selected || candidate.providerModel === selected);
    if (!model) throw new Error("Unsupported Google image generation model.");
    const imageCount = resolveImageCount(params.numberOfImages ?? 1);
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

  getModels(): ImageGenerationModelInfo[] {
    return this.availableModels.map(model => ({
      id: this.id + "/" + model.id,
      providerModel: model.providerModel,
      displayName: model.displayName,
      provider: this.id === "google" ? "Google AI" : "Vertex AI",
      type: "image",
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
  const image = response.candidates?.[0]?.content?.parts?.find(part => part.inlineData?.data)?.inlineData;
  if (!image?.data) {
    throw new Error("Google image generation completed without an image.");
  }
  return `data:${image.mimeType ?? "image/png"};base64,${image.data}`;
}
