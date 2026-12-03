import { GenerateContentResponse, GoogleGenAI } from "@google/genai";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { ImageGenerationModelInfo } from "../../../../domain/models/images/ImageGenerationModelInfo.js";
import {
  GenerateImageParams,
  ImageGenerationProvider,
} from "../../../../domain/ports/ai/images/ImageGenerationProvider.js";
import CoreTypes from "../../../di/types.js";

interface GoogleImageModel {
  readonly id: string;
  readonly providerModel: string;
  readonly displayName: string;
}

const GOOGLE_IMAGE_MODELS: readonly GoogleImageModel[] = [
  {
    id: "google/nano-banana-2-lite",
    providerModel: "gemini-3.1-flash-lite-image",
    displayName: "Nano Banana 2 Lite",
  },
  {
    id: "google/nano-banana-2",
    providerModel: "gemini-3.1-flash-image",
    displayName: "Nano Banana 2",
  },
  {
    id: "google/nano-banana-2.1",
    providerModel: "gemini-nano-banana-2.1",
    displayName: "Nano Banana 2.1",
  },
  {
    id: "google/nano-banana-pro",
    providerModel: "gemini-3-pro-image",
    displayName: "Nano Banana Pro",
  },
];

const DEFAULT_GOOGLE_IMAGE_MODEL = "google/nano-banana-2";

const IMAGE_SIZE_CONFIG = {
  "1024x1024": { aspectRatio: "1:1", imageSize: "1K" },
  "1536x1024": { aspectRatio: "3:2", imageSize: "1K" },
  "1024x1536": { aspectRatio: "2:3", imageSize: "1K" },
} as const;

@injectable()
export class GoogleAIImageGenerationProvider implements ImageGenerationProvider {
  readonly id = "google";

  private readonly ai: GoogleGenAI;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.ai = new GoogleGenAI({
      apiKey: this.configService.getString("ai.images.providers.google.apiKey"),
    });
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const model = resolveImageModel(params.model ?? DEFAULT_GOOGLE_IMAGE_MODEL);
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
        },
      })
    )));

    return responses.map(extractGeneratedImage);
  }

  getModels(): ImageGenerationModelInfo[] {
    return GOOGLE_IMAGE_MODELS.map(model => ({
      id: model.id,
      providerModel: model.providerModel,
      displayName: model.displayName,
      provider: "Google AI",
      type: "image",
    }));
  }
}

function resolveImageModel(model: string): GoogleImageModel {
  const resolved = GOOGLE_IMAGE_MODELS.find(candidate => (
    candidate.id === model || candidate.providerModel === model
  ));
  if (!resolved) {
    throw new Error("Unsupported Google image generation model.");
  }
  return resolved;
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
